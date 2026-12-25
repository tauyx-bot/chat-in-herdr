import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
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

type SessionStatus = "connecting" | "connected" | "working" | "error";

interface LiveSession {
  key: string;
  machine: string;
  provider: ProviderId;
  id: string;
  adapter: AgentAdapter;
  status: SessionStatus;
  activeAssistantId: string | null;
  queue: Array<{ text: string; attachments: Array<{ path?: string; data?: string; mimeType?: string; name?: string }> }>;
}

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

  constructor(store: HistoryStore, home: string | undefined, broadcast: (message: unknown) => void) {
    this.store = store;
    this.home = home;
    this.broadcast = broadcast;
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
    return this.store.listSessions(machine, provider).find((session) => session.id === id);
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
  }

  async connect(machine: string, provider: ProviderId, id: string): Promise<{ key: string; status: SessionStatus }> {
    const key = sessionKey(machine, provider, id);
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
    const requestedCwd = stored.cwd ?? (targetMachine ? "/" : process.cwd());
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
      queue: [],
    };
    this.sessions.set(key, live);
    adapter.onEvent((event) => this.onEvent(live, event));
    this.setStatus(live, "connected");
    return { key, status: "connected" };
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
  ): Promise<{ key: string; id: string; status: SessionStatus }> {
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
      queue: [],
    };
    this.sessions.set(key, live);
    adapter.onEvent((event) => this.onEvent(live, event));
    this.setStatus(live, "connected");
    this.broadcast({ t: "event", event: "session.created", key, machine, provider, id });
    return { key, id, status: "connected" };
  }

  private onEvent(live: LiveSession, event: AgentEvent): void {
    switch (event.type) {
      case "turn-started":
        live.activeAssistantId = null;
        this.setStatus(live, "working");
        return;
      case "prompt-accepted":
        return;
      case "turn-completed":
        live.activeAssistantId = null;
        this.setStatus(live, "connected");
        if (live.queue.length) {
          const next = live.queue.shift()!;
          this.broadcast({ t: "event", event: "session.queue", key: live.key, count: live.queue.length });
          void this.send(live.machine, live.provider, live.id, next.text, next.attachments).catch((error) => {
            this.setStatus(live, "error", error instanceof Error ? error.message : String(error));
          });
        }
        return;
      case "text-delta": {
        if (!live.activeAssistantId) {
          live.activeAssistantId = `a-${randomUUID()}`;
          this.broadcast({
            t: "event",
            event: "session.item",
            key: live.key,
            item: { id: live.activeAssistantId, kind: "assistant", text: "" },
          });
        }
        this.broadcast({
          t: "event",
          event: "session.delta",
          key: live.key,
          itemId: live.activeAssistantId,
          delta: String(event.delta ?? ""),
        });
        return;
      }
      case "thinking-delta":
        this.broadcast({
          t: "event",
          event: "session.delta",
          key: live.key,
          itemId: `t-${randomUUID()}`,
          delta: String(event.delta ?? ""),
          kind: "thinking",
        });
        return;
      case "tool-started":
        this.broadcast({
          t: "event",
          event: "session.item",
          key: live.key,
          item: {
            id: String(event.callId ?? `tool-${randomUUID()}`),
            kind: "tool",
            name: String(event.name ?? "tool"),
            text: JSON.stringify(event.args ?? {}),
            status: "running",
          },
        });
        return;
      case "ask":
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

  async send(
    machine: string,
    provider: ProviderId,
    id: string,
    text: string,
    attachments: Array<{ path?: string; data?: string; mimeType?: string; name?: string }> = [],
  ): Promise<{ accepted: true }> {
    const key = sessionKey(machine, provider, id);
    if (!this.sessions.has(key) || this.sessions.get(key)!.status === "error") {
      await this.connect(machine, provider, id);
    }
    const live = this.sessions.get(key)!;
    if (attachments.length && machine !== "local") throw new Error("Remote attachments are not supported yet");
    if (live.status === "working") {
      live.queue.push({ text, attachments });
      this.broadcast({ t: "event", event: "session.queue", key, count: live.queue.length });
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
    this.broadcast({
      t: "event",
      event: "session.item",
      key,
      item: { id: `u-${randomUUID()}`, kind: "user", text, images: resolved.length },
    });
    live.activeAssistantId = null;
    await live.adapter.send(text, resolved);
    return { accepted: true };
  }

  async answer(machine: string, provider: ProviderId, id: string, requestId: string, answer: AgentAnswer): Promise<{ ok: true }> {
    const key = sessionKey(machine, provider, id);
    const live = this.sessions.get(key);
    if (!live) throw new Error("Session is not connected");
    if (!live.adapter.answer) throw new Error(`${provider} does not support interactive answers`);
    await live.adapter.answer(requestId, answer);
    return { ok: true };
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
        return { ok: true };
      case "set_thinking":
        if (!live.adapter.setThinking) throw new Error(`${provider} does not support reasoning levels`);
        await live.adapter.setThinking(String(payload.level ?? ""));
        return { ok: true };
      case "set_permission_mode":
        if (!live.adapter.setPermissionMode) throw new Error(`${provider} does not support permission modes`);
        await live.adapter.setPermissionMode(String(payload.mode ?? ""));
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
    for (const live of this.sessions.values()) {
      await live.adapter.close().catch(() => {});
    }
    this.sessions.clear();
    const core = await this.corePromise?.catch(() => null);
    core?.close();
  }
}
