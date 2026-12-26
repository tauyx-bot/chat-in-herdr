import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, extname } from "node:path";
import { CoreConnection } from "../../core-client/src/index.js";
import {
  CodexAdapter,
  CursorAdapter,
  PiAdapter,
  launchAgent,
  type AgentAdapter,
  type AgentAnswer,
  type AgentAttachment,
  type AgentEvent,
  type ProviderId,
} from "../../providers/src/index.js";
import type { HistoryStore, StoredSession } from "../../storage/src/index.js";
import type { SessionStateStore } from "./session-state.js";

type SessionStatus = "connecting" | "connected" | "working" | "error";

interface LiveSession {
  key: string;
  machine: string;
  provider: ProviderId;
  id: string;
  adapter: AgentAdapter;
  status: SessionStatus;
  activeAssistantId: string | null;
  activeThinkingId: string | null;
  seenItems: Set<string>;
  pendingAsks: number;
  toolsStarted: Map<string, number>;
  queue: Array<{ id: string; text: string; attachments: Array<{ path?: string; data?: string; mimeType?: string; name?: string }> }>;
  fullOutputs: Map<string, string>;
}

/** The timeline shows at most 12,000 characters of a tool's text; megabytes of output would only stall it. */
const MAX_TOOL_TEXT = 16_000;
const clipText = (value: string): string => (value.length > MAX_TOOL_TEXT ? value.slice(0, MAX_TOOL_TEXT) + "…" : value);

export function sessionKey(machine: string, provider: ProviderId, id: string): string {
  return `${machine}:${provider}:${id}`;
}

export class SessionManager {
  private readonly sessions = new Map<string, LiveSession>();
  private corePromise: Promise<CoreConnection> | null = null;
  private readonly store: HistoryStore;
  private readonly home: string | undefined;
  private readonly broadcast: (message: unknown) => void;
  private closing = false;
  private readonly connecting = new Map<string, Promise<{ key: string; status: SessionStatus }>>();

  private readonly sentClients = new Map<string, number>();
  private readonly releaseTimers = new Map<string, NodeJS.Timeout>();
  private readonly releaseMs = Number(process.env.CHAT_IN_HERDR_AGENT_IDLE_MS ?? 15 * 60_000) || 15 * 60_000;

  constructor(store: HistoryStore, home: string | undefined, broadcast: (message: unknown) => void, private readonly state: SessionStateStore) {
    this.store = store;
    this.home = home;
    // Every event goes through the state store first, so snapshots and patches
    // describe exactly what the clients were told.
    this.broadcast = (message: unknown) => {
      this.state.apply(message as Record<string, unknown>);
      broadcast(message);
    };
  }

  private async core(): Promise<CoreConnection> {
    if (this.corePromise) {
      const existing = await this.corePromise.catch(() => null);
      if (existing && !existing.isClosed) return existing;
      this.corePromise = null;
    }
    this.corePromise = CoreConnection.open();
    return this.corePromise;
  }

  coreConnection(): Promise<CoreConnection> {
    return this.core();
  }

  list(): Array<{ key: string; machine: string; provider: ProviderId; id: string; status: SessionStatus }> {
    return [...this.sessions.values()].map((session) => ({
      key: session.key,
      machine: session.machine,
      provider: session.provider,
      id: session.id,
      status: session.status,
    }));
  }

  private find(machine: string, provider: ProviderId, id: string): StoredSession | undefined {
    return this.store.getSession(machine, id, provider);
  }

  private cancelRelease(key: string): void {
    const timer = this.releaseTimers.get(key);
    if (timer) {
      clearTimeout(timer);
      this.releaseTimers.delete(key);
    }
  }

  private armRelease(key: string, ms: number): void {
    this.cancelRelease(key);
    if (!(ms > 0)) return;
    const timer = setTimeout(() => {
      this.releaseTimers.delete(key);
      void this.releaseIdle(key);
    }, ms);
    timer.unref?.();
    this.releaseTimers.set(key, timer);
  }

  /** An idle agent process is let go; history stays, the next send connects again. */
  private async releaseIdle(key: string): Promise<void> {
    const live = this.sessions.get(key);
    if (!live) return;
    if (live.status !== "connected" || live.pendingAsks > 0 || live.queue.length > 0) return;
    this.sessions.delete(key);
    await live.adapter.close().catch(() => {});
    this.broadcast({ t: "event", event: "session.status", key, status: "idle" });
  }

  /** Wakes the state store's patch delivery for a change made outside the event switch. */
  private stateChanged(key: string): void {
    this.broadcast({ t: "event", event: "session.state", key });
  }

  private setStatus(live: LiveSession, status: SessionStatus, error?: string): void {
    live.status = status;
    this.broadcast({
      t: "event",
      event: "session.status",
      key: live.key,
      machine: live.machine,
      provider: live.provider,
      id: live.id,
      status,
      ...(error ? { error } : {}),
    });
    if (status === "connected") this.armRelease(live.key, this.releaseMs);
    else this.cancelRelease(live.key);
  }

  /** Callers that overlap (sending while the model menu loads) share one agent launch. */
  connect(machine: string, provider: ProviderId, id: string): Promise<{ key: string; status: SessionStatus }> {
    const key = sessionKey(machine, provider, id);
    let running = this.connecting.get(key);
    if (!running) {
      running = this.launch(key, machine, provider, id).finally(() => this.connecting.delete(key));
      this.connecting.set(key, running);
    }
    return running;
  }

  private async launch(key: string, machine: string, provider: ProviderId, id: string): Promise<{ key: string; status: SessionStatus }> {
    const existing = this.sessions.get(key);
    if (existing && existing.status !== "error") return { key, status: existing.status };
    if (existing) {
      this.sessions.delete(key);
      await existing.adapter.close().catch(() => {});
    }
    const stored = this.find(machine, provider, id);
    if (!stored) throw new Error(`Session not found: ${provider}/${id}`);
    this.broadcast({ t: "event", event: "session.status", key, machine, provider, id, status: "connecting" });
    const conn = await this.core();
    const targetMachine = machine === "local" ? null : machine;
    const requestedCwd = stored.cwd || await this.workspaceHome(machine);
    let launchCwd = requestedCwd;
    if (!targetMachine) {
      try {
        launchCwd = existsSync(requestedCwd) && statSync(requestedCwd).isDirectory() ? requestedCwd : process.cwd();
      } catch {
        launchCwd = process.cwd();
      }
    }
    const launched = await launchAgent(conn, {
      provider,
      machine: targetMachine,
      cwd: launchCwd,
      name: `cip-${provider}-${randomUUID().slice(0, 8)}`,
    });
    let adapter: AgentAdapter;
    try {
      if (provider === "codex") {
        adapter = await CodexAdapter.start({ transport: launched.transport, cwd: launchCwd });
        await adapter.openSession(id, launchCwd);
      } else if (provider === "pi") {
        adapter = await PiAdapter.start({ transport: launched.transport, cwd: launchCwd });
        await adapter.openSession(stored.path ?? id, requestedCwd);
      } else {
        adapter = await CursorAdapter.start({ transport: launched.transport, cwd: launchCwd });
        // Cursor's ACP load checks the cwd it is given; a stale/nonexistent local
        // path is rejected, so fall back to the existing launch directory.
        await adapter.openSession(id, launchCwd);
      }
    } catch (error) {
      await launched.transport.close().catch(() => {});
      this.broadcast({
        t: "event",
        event: "session.status",
        key,
        machine,
        provider,
        id,
        status: "error",
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    const live: LiveSession = {
      key,
      machine,
      provider,
      id,
      adapter,
      status: "connected",
      activeAssistantId: null,
      activeThinkingId: null,
      seenItems: new Set(),
      pendingAsks: 0,
      toolsStarted: new Map(),
      queue: [],
      fullOutputs: new Map(),
    };
    this.sessions.set(key, live);
    adapter.onEvent((event) => this.onEvent(live, event));
    this.setStatus(live, "connected");
    return { key, status: "connected" };
  }

  async workspaceHome(machine: string): Promise<string> {
    return machine === "local" ? homedir() : this.remoteHome(await this.core(), machine);
  }

  private async remoteHome(conn: CoreConnection, machine: string): Promise<string> {
    try {
      const result = await conn.request<any>("machine.exec", {
        on: machine,
        argv: ["sh", "-c", 'printf %s "$HOME"'],
        timeout: 10,
      });
      const home = Buffer.from(result?.stdout ?? "", "base64").toString("utf8").trim();
      return home.startsWith("/") ? home : "/";
    } catch {
      return "/";
    }
  }

  async create(
    machine: string,
    provider: ProviderId,
    projectKey?: string,
    cwd?: string,
  ): Promise<{ key: string; id: string; status: SessionStatus; cwd: string }> {
    const conn = await this.core();
    const targetMachine = machine === "local" ? null : machine;
    let requestedCwd = typeof cwd === "string" && cwd ? cwd : undefined;
    if (!requestedCwd && projectKey) {
      const found = this.store.listSessions(machine, provider).find((session) => session.projectKey === projectKey && session.cwd);
      requestedCwd = found?.cwd ?? undefined;
    }
    if (!requestedCwd) requestedCwd = targetMachine ? await this.remoteHome(conn, targetMachine) : process.cwd();
    let launchCwd = requestedCwd;
    if (!targetMachine) {
      try {
        launchCwd = existsSync(requestedCwd) && statSync(requestedCwd).isDirectory() ? requestedCwd : process.cwd();
      } catch {
        launchCwd = process.cwd();
      }
    }
    const launched = await launchAgent(conn, {
      provider,
      machine: targetMachine,
      cwd: launchCwd,
      name: `cip-${provider}-${randomUUID().slice(0, 8)}`,
    });
    let adapter: AgentAdapter;
    let opened: { sessionId: string };
    try {
      if (provider === "codex") {
        adapter = await CodexAdapter.start({ transport: launched.transport, cwd: launchCwd });
        opened = await adapter.openSession(undefined, launchCwd);
      } else if (provider === "pi") {
        adapter = await PiAdapter.start({ transport: launched.transport, cwd: launchCwd });
        opened = await adapter.openSession(undefined, launchCwd);
      } else {
        adapter = await CursorAdapter.start({ transport: launched.transport, cwd: launchCwd });
        opened = await adapter.openSession(undefined, launchCwd);
      }
    } catch (error) {
      await launched.transport.close().catch(() => {});
      throw error;
    }
    const id = opened.sessionId;
    const key = sessionKey(machine, provider, id);
    const old = this.sessions.get(key);
    if (old) await old.adapter.close().catch(() => {});
    const live: LiveSession = {
      key,
      machine,
      provider,
      id,
      adapter,
      status: "connected",
      activeAssistantId: null,
      activeThinkingId: null,
      seenItems: new Set(),
      pendingAsks: 0,
      toolsStarted: new Map(),
      queue: [],
      fullOutputs: new Map(),
    };
    this.sessions.set(key, live);
    adapter.onEvent((event) => this.onEvent(live, event));
    this.setStatus(live, "connected");
    this.broadcast({ t: "event", event: "session.created", key, machine, provider, id });
    return { key, id, status: "connected", cwd: launchCwd };
  }

  private onEvent(live: LiveSession, event: AgentEvent): void {
    switch (event.type) {
      case "turn-started":
        live.activeAssistantId = null;
        live.activeThinkingId = null;
        this.setStatus(live, "working");
        return;
      case "prompt-accepted":
        return;
      case "turn-completed":
        live.activeAssistantId = null;
        live.activeThinkingId = null;
        this.setStatus(live, "connected");
        if (live.queue.length) {
          const next = live.queue.shift()!;
          this.broadcast({ t: "event", event: "session.queue", key: live.key, list: live.queue.map((q) => ({ id: q.id, text: q.text })) });
          void this.send(live.machine, live.provider, live.id, next.text, next.attachments).catch((error) => {
            this.setStatus(live, "error", error instanceof Error ? error.message : String(error));
          });
        }
        return;
      case "text-delta": {
        const explicit = typeof event.itemId === "string" && event.itemId ? event.itemId : null;
        let id = explicit;
        if (explicit) {
          if (!live.seenItems.has(explicit)) {
            live.seenItems.add(explicit);
            this.broadcast({
              t: "event",
              event: "session.item",
              key: live.key,
              item: { id: explicit, kind: "assistant", text: "" },
            });
          }
        } else {
          if (!live.activeAssistantId) {
            live.activeAssistantId = `a-${randomUUID()}`;
            live.seenItems.add(live.activeAssistantId);
            this.broadcast({
              t: "event",
              event: "session.item",
              key: live.key,
              item: { id: live.activeAssistantId, kind: "assistant", text: "" },
            });
          }
          id = live.activeAssistantId;
        }
        this.broadcast({
          t: "event",
          event: "session.delta",
          key: live.key,
          itemId: id,
          delta: String(event.delta ?? ""),
        });
        return;
      }
      case "thinking-delta": {
        if (!live.activeThinkingId) {
          live.activeThinkingId = `t-${randomUUID()}`;
          live.seenItems.add(live.activeThinkingId);
          this.broadcast({
            t: "event",
            event: "session.item",
            key: live.key,
            item: { id: live.activeThinkingId, kind: "thinking", text: "" },
          });
        }
        this.broadcast({
          t: "event",
          event: "session.delta",
          key: live.key,
          itemId: live.activeThinkingId,
          delta: String(event.delta ?? ""),
          kind: "thinking",
        });
        return;
      }
      case "tool-started": {
        const id = String(event.callId ?? `tool-${randomUUID()}`);
        live.toolsStarted.set(id, Date.now());
        live.activeAssistantId = null;
        live.activeThinkingId = null;
        const toolName = String(event.name ?? "tool");
        this.broadcast({
          t: "event",
          event: "session.item",
          key: live.key,
          item: {
            id,
            kind: "tool",
            name: toolName,
            category: this.categorize(toolName),
            detail: this.toolDetail(toolName, event.args),
            text: typeof event.args === "string" ? event.args : JSON.stringify(event.args ?? {}),
            status: "running",
          },
        });
        return;
      }
      case "tool-ended": {
        const id = String(event.callId ?? `tool-${randomUUID()}`);
        const started = live.toolsStarted.get(id);
        live.toolsStarted.delete(id);
        const rawOutput = this.toolResultText(event.result);
        if (rawOutput) live.fullOutputs.set(id, rawOutput.slice(0, 2_000_000));
        const output = clipText(rawOutput);
        this.broadcast({
          t: "event",
          event: "session.item",
          key: live.key,
          item: {
            id,
            kind: "tool",
            name: String(event.name ?? "tool"),
            status: event.isError === true ? "error" : "done",
            ...(started ? { durationMs: Date.now() - started } : {}),
            ...(output ? { output } : {}),
            ...(rawOutput.length > MAX_TOOL_TEXT ? { outputTruncated: true } : {}),
          },
        });
        return;
      }
      case "tool-updated": {
        const id = String(event.callId ?? "");
        if (!id) return;
        const raw = (event.raw ?? {}) as any;
        const statusText = String(event.status ?? raw.status ?? "");
        const status =
          statusText === "failed" || statusText === "error" ? "error" : statusText === "completed" ? "done" : "running";
        const started = live.toolsStarted.get(id);
        if (status !== "running") live.toolsStarted.delete(id);
        this.broadcast({
          t: "event",
          event: "session.item",
          key: live.key,
          item: {
            id,
            kind: "tool",
            name: String(event.name ?? "tool"),
            category: this.categorize(String(event.name ?? "tool")),
            status,
            ...(status !== "running" && started ? { durationMs: Date.now() - started } : {}),
          },
        });
        return;
      }
      case "item-started": {
        const item = this.codexToolItem(event.item, true);
        if (item) {
          live.toolsStarted.set(String(item.id), Date.now());
          live.activeAssistantId = null;
          live.activeThinkingId = null;
          this.broadcast({ t: "event", event: "session.item", key: live.key, item });
        }
        return;
      }
      case "item-completed": {
        const rawItem = (event.item ?? {}) as any;
        const item = this.codexToolItem(event.item, false);
        if (item) {
          const started = live.toolsStarted.get(String(item.id));
          live.toolsStarted.delete(String(item.id));
          if (started && item.durationMs === undefined) item.durationMs = Date.now() - started;
          let rawOut = "";
          if (typeof rawItem?.aggregatedOutput === "string") rawOut = rawItem.aggregatedOutput;
          else if (rawItem?.error) rawOut = JSON.stringify(rawItem.error);
          else if (rawItem?.result !== undefined) rawOut = this.toolResultText(rawItem.result);
          if (rawOut) {
            live.fullOutputs.set(String(item.id), rawOut.slice(0, 2_000_000));
            if (rawOut.length > MAX_TOOL_TEXT) {
              item.output = clipText(rawOut);
              item.outputTruncated = true;
            }
          }
          this.broadcast({ t: "event", event: "session.item", key: live.key, item });
        }
        return;
      }
      case "ask":
        live.pendingAsks += 1;
        this.cancelRelease(live.key);
        this.broadcast({
          t: "event",
          event: "session.ask",
          key: live.key,
          machine: live.machine,
          provider: live.provider,
          id: live.id,
          ask: event.ask,
        });
        return;
      case "ask-resolved":
        live.pendingAsks = Math.max(0, live.pendingAsks - 1);
        if (live.pendingAsks === 0 && live.status === "connected") this.armRelease(live.key, this.releaseMs);
        this.broadcast({
          t: "event",
          event: "session.ask-resolved",
          key: live.key,
          requestId: event.id,
        });
        return;
      case "plan":
        this.broadcast({
          t: "event",
          event: "session.plan",
          key: live.key,
          ...(typeof event.explanation === "string" ? { explanation: event.explanation } : {}),
          steps: Array.isArray(event.steps) ? event.steps : [],
        });
        return;
      case "usage": {
        const used = Number(event.used);
        const limit = Number(event.limit);
        if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return;
        this.state.patch(live.key, (state, ops) => {
          state.usage = { used, limit };
          ops.push({ op: "set", field: "usage", value: state.usage });
        });
        this.stateChanged(live.key);
        return;
      }
      case "error":
        this.setStatus(live, "error", String(event.message ?? "Agent error"));
        return;
      case "closed":
        this.setStatus(live, "error", "Agent exited");
        return;
      default:
        return;
    }
  }

  /** One of command / edit / read / search / web / unknown, from the tool's name or kind. */
  private categorize(name: string): string {
    const n = name.toLowerCase();
    if (/bash|shell|exec|command|terminal|powershell|cmd\b/.test(n)) return "command";
    if (/edit|write|patch|apply|create_file|replace|insert|delete_file/.test(n)) return "edit";
    if (/read|view|open_file|cat\b|get_file/.test(n)) return "read";
    if (/grep|search|find|glob|list_dir/.test(n)) return "search";
    if (/web|fetch|http|browse/.test(n)) return "web";
    return "unknown";
  }

  /** Short one-line detail for a tool row: the command, the file, the query… */
  private toolDetail(name: string, args: unknown): string {
    let value: any = args;
    if (typeof args === "string") {
      try {
        value = JSON.parse(args);
      } catch {
        return String(args).replace(/\s+/g, " ").trim().slice(0, 160);
      }
    }
    if (!value || typeof value !== "object") return "";
    const pick = value.command ?? value.cmd ?? value.path ?? value.file_path ?? value.file ?? value.query ?? value.pattern ?? value.url ?? value.prompt;
    if (typeof pick === "string") return pick.replace(/\s+/g, " ").trim().slice(0, 160);
    if (Array.isArray(pick)) return pick.map(String).join(" ").replace(/\s+/g, " ").trim().slice(0, 160);
    return "";
  }

  /** Codex app-server item → our tool item, or null for items rendered elsewhere. */
  private codexToolItem(raw: unknown, started: boolean): Record<string, unknown> | null {
    if (!raw || typeof raw !== "object") return null;
    const item = raw as any;
    const type = String(item.type ?? "");
    if (!type || type === "reasoning" || type === "agentMessage" || type === "plan" || type === "todoList" || type === "userMessage") return null;
    const id = typeof item.id === "string" && item.id ? item.id : null;
    if (!id) return null;
    const failed = item.status === "failed" || item.status === "declined" || (typeof item.exitCode === "number" && item.exitCode !== 0);
    const status = started ? "running" : failed ? "error" : "done";
    const out: Record<string, unknown> = { id, kind: "tool", status };
    if (typeof item.durationMs === "number") out.durationMs = item.durationMs;
    if (typeof item.exitCode === "number") out.exitCode = item.exitCode;
    if (type === "commandExecution") {
      out.name = "命令";
      out.category = "command";
      out.text = clipText(String(item.command ?? ""));
      out.detail = String(item.command ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
      if (typeof item.cwd === "string" && item.cwd) out.cwd = item.cwd;
      if (typeof item.aggregatedOutput === "string" && item.aggregatedOutput) out.output = clipText(item.aggregatedOutput);
      return out;
    }
    if (type === "fileChange") {
      out.name = "文件修改";
      out.category = "edit";
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const paths = changes.map((c: any) => String(c?.path ?? c?.file ?? "")).filter(Boolean);
      out.text = paths.length ? paths.join("\n") : JSON.stringify(changes).slice(0, 2000);
      out.changes = changes
        .filter((c: any) => c && typeof c === "object")
        .slice(0, 30)
        .map((c: any) => ({
          path: String(c.path ?? c.file ?? ""),
          ...(typeof c.kind === "string" ? { kind: c.kind } : {}),
          ...(typeof c.diff === "string" ? { diff: c.diff.slice(0, 8000) } : {}),
        }));
      out.detail = paths.length > 1 ? `${paths.length} 个文件` : paths[0] ?? "";
      return out;
    }
    if (type === "mcpToolCall") {
      out.category = "unknown";
      out.name = String(item.tool ?? item.name ?? "MCP 工具");
      out.text = clipText(JSON.stringify(item.arguments ?? {}));
      if (item.error) {
        out.status = "error";
        out.output = JSON.stringify(item.error).slice(0, 4000);
      } else if (item.result !== undefined) {
        out.output = this.toolResultText(item.result).slice(0, 4000);
      }
      return out;
    }
    if (type === "webSearch") {
      out.name = "网络搜索";
      out.category = "web";
      out.text = String(item.query ?? "");
      out.detail = String(item.query ?? "").slice(0, 160);
      return out;
    }
    out.name = type || "工具";
    out.text = JSON.stringify(item).slice(0, 1000);
    return out;
  }

  private toolResultText(result: unknown): string {
    if (result === undefined || result === null) return "";
    if (typeof result === "string") return result;
    if (Array.isArray(result)) {
      return result
        .map((entry) => this.toolResultText(entry))
        .filter(Boolean)
        .join("\n");
    }
    if (typeof result === "object") {
      const value = result as any;
      if (typeof value.text === "string") return value.text;
      if (Array.isArray(value.content)) return this.toolResultText(value.content);
      try {
        return JSON.stringify(result).slice(0, 4000);
      } catch {
        return "";
      }
    }
    return String(result);
  }

  private setSettings(key: string, patch: Record<string, string>): void {
    this.state.patch(key, (state, ops) => {
      state.settings = { ...state.settings, ...patch };
      ops.push({ op: "set", field: "settings", value: state.settings });
    });
    this.stateChanged(key);
  }

  /** Anything that would be hurt by the Runtime exiting (or an agent being released) right now. */
  hasWork(): boolean {
    for (const live of this.sessions.values()) {
      if (live.status === "working" || live.status === "connecting") return true;
      if (live.pendingAsks > 0 || live.queue.length > 0) return true;
    }
    return false;
  }

  async send(
    machine: string,
    provider: ProviderId,
    id: string,
    text: string,
    attachments: Array<{ path?: string; data?: string; mimeType?: string; name?: string }> = [],
    clientId?: string,
    fromQueue = false,
  ): Promise<{ accepted: true }> {
    const key = sessionKey(machine, provider, id);
    if (clientId) {
      const seen = `${key}:${clientId}`;
      if (this.sentClients.has(seen)) return { accepted: true };
      this.sentClients.set(seen, Date.now());
      if (this.sentClients.size > 500) this.sentClients.delete(this.sentClients.keys().next().value as string);
    }
    if (!this.sessions.has(key) || this.sessions.get(key)!.status === "error") {
      await this.connect(machine, provider, id);
    }
    const live = this.sessions.get(key)!;
    if (attachments.length && machine !== "local") throw new Error("Remote attachments are not supported yet");
    if (live.status === "working" && !fromQueue) {
      live.queue.push({ id: randomUUID(), text, attachments });
      this.broadcast({
        t: "event",
        event: "session.queue",
        key,
        list: live.queue.map((q) => ({ id: q.id, text: q.text })),
      });
      return { accepted: true };
    }
    const resolved: AgentAttachment[] = attachments.map((attachment) => {
      const path = typeof attachment.path === "string" && attachment.path ? attachment.path : undefined;
      const name = attachment.name ?? (path ? basename(path) : "image");
      let mimeType = attachment.mimeType;
      if (!mimeType && path) {
        const ext = extname(path).toLowerCase();
        mimeType = ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : ext === ".gif" ? "image/gif" : "image/png";
      }
      let data = attachment.data;
      if (!data && path && provider !== "codex") data = readFileSync(path).toString("base64");
      return { kind: "image" as const, ...(path && provider === "codex" ? { path } : {}), ...(data ? { data } : {}), ...(mimeType ? { mimeType } : {}), name };
    });
    const echoId = clientId || `u-${randomUUID()}`;
    this.broadcast({
      t: "event",
      event: "session.item",
      key,
      item: { id: echoId, kind: "user", text, images: resolved.length, time: Date.now(), ...(clientId ? { clientId, pending: true } : {}) },
    });
    live.activeAssistantId = null;
    try {
      await live.adapter.send(text, resolved);
      if (clientId) this.broadcast({ t: "event", event: "session.item", key, item: { id: echoId, pending: false } });
    } catch (error) {
      if (clientId) this.broadcast({ t: "event", event: "session.item", key, item: { id: echoId, pending: false, failed: true } });
      throw error;
    }
    return { accepted: true };
  }

  async queueOp(key: string, action: string, id: string, text?: string): Promise<{ ok: true }> {
    const live = this.sessions.get(key);
    if (!live) throw new Error("Session is not connected");
    if (action === "resume") {
      if (live.status !== "working" && live.queue.length) {
        if (live.status === "error") this.setStatus(live, "connected");
        const next = live.queue.shift()!;
        this.broadcast({ t: "event", event: "session.queue", key: live.key, list: live.queue.map((q) => ({ id: q.id, text: q.text })) });
        void this.send(live.machine, live.provider, live.id, next.text, next.attachments, undefined, true).catch((error) => {
          this.setStatus(live, "error", error instanceof Error ? error.message : String(error));
        });
      }
    } else if (action === "remove") live.queue = live.queue.filter((q) => q.id !== id);
    else if (action === "update") live.queue = live.queue.map((q) => (q.id === id ? { ...q, text: text ?? q.text } : q));
    else if (action === "promote") {
      const index = live.queue.findIndex((q) => q.id === id);
      if (index >= 0 && live.status !== "working") {
        if (live.status === "error") this.setStatus(live, "connected");
        const entry = live.queue.splice(index, 1)[0];
        this.broadcast({ t: "event", event: "session.queue", key: live.key, list: live.queue.map((q) => ({ id: q.id, text: q.text })) });
        if (entry) {
          void this.send(live.machine, live.provider, live.id, entry.text, entry.attachments, undefined, true).catch((error) => {
            this.setStatus(live, "error", error instanceof Error ? error.message : String(error));
          });
        }
      } else if (index > 0) {
        const entry = live.queue.splice(index, 1)[0];
        if (entry) live.queue.unshift(entry);
      }
    }
    this.broadcast({ t: "event", event: "session.queue", key, list: live.queue.map((q) => ({ id: q.id, text: q.text })) });
    return { ok: true };
  }

  async answer(machine: string, provider: ProviderId, id: string, requestId: string, answer: AgentAnswer): Promise<{ ok: true }> {
    const key = sessionKey(machine, provider, id);
    const live = this.sessions.get(key);
    if (!live) throw new Error("Session is not connected");
    if (!live.adapter.answer) throw new Error(`${provider} does not support interactive answers`);
    await live.adapter.answer(requestId, answer);
    return { ok: true };
  }

  async toolOutput(machine: string, provider: ProviderId, id: string, itemId: string): Promise<{ output: string; truncated: boolean }> {
    const live = this.sessions.get(sessionKey(machine, provider, id));
    const full = live?.fullOutputs.get(itemId);
    if (full !== undefined) return { output: full, truncated: false };
    const state = this.state.snapshot(sessionKey(machine, provider, id));
    const item = state.items.find((entry) => entry.id === itemId) as any;
    return { output: String(item?.output ?? ""), truncated: Boolean(item?.outputTruncated) };
  }

  async interrupt(machine: string, provider: ProviderId, id: string): Promise<{ ok: true }> {
    const live = this.sessions.get(sessionKey(machine, provider, id));
    if (!live) throw new Error("Session is not connected");
    await live.adapter.interrupt();
    return { ok: true };
  }

  async control(machine: string, provider: ProviderId, id: string, op: string, payload: Record<string, unknown>): Promise<unknown> {
    const key = sessionKey(machine, provider, id);
    if (!this.sessions.has(key) || this.sessions.get(key)!.status === "error") {
      await this.connect(machine, provider, id);
    }
    const live = this.sessions.get(key)!;
    switch (op) {
      case "models":
        return { models: live.adapter.listModels ? await live.adapter.listModels() : [] };
      case "set_model":
        if (!live.adapter.setModel) throw new Error(`${provider} does not support model switching`);
        await live.adapter.setModel(String(payload.modelId ?? ""));
        this.setSettings(key, { model: String(payload.modelId ?? "") });
        return { ok: true };
      case "set_thinking":
        if (!live.adapter.setThinking) throw new Error(`${provider} does not support reasoning levels`);
        await live.adapter.setThinking(String(payload.level ?? ""));
        this.setSettings(key, { thinking: String(payload.level ?? "") });
        return { ok: true };
      case "set_permission_mode":
        if (!live.adapter.setPermissionMode) throw new Error(`${provider} does not support permission modes`);
        await live.adapter.setPermissionMode(String(payload.mode ?? ""));
        this.setSettings(key, { permission: String(payload.mode ?? "") });
        return { ok: true };
      case "goal":
        if (!live.adapter.goal) throw new Error(`${provider} does not support goals`);
        return { goal: await live.adapter.goal(String(payload.action ?? "get"), String(payload.objective ?? "")) };
      default:
        throw new Error(`Unknown session control: ${op}`);
    }
  }

  async close(): Promise<void> {
    if (this.closing) return;
    this.closing = true;
    for (const timer of this.releaseTimers.values()) clearTimeout(timer);
    this.releaseTimers.clear();
    for (const live of this.sessions.values()) {
      await live.adapter.close().catch(() => {});
    }
    this.sessions.clear();
    const core = await this.corePromise?.catch(() => null);
    core?.close();
  }
}
