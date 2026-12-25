import { randomUUID } from "node:crypto";
import { CoreConnection } from "../../core-client/src/index.js";
import {
  CodexAdapter,
  CursorAdapter,
  PiAdapter,
  launchAgent,
  type AgentAdapter,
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

  private core(): Promise<CoreConnection> {
    this.corePromise ??= CoreConnection.open();
    return this.corePromise;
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
    const stored = this.find(machine, provider, id);
    if (!stored) throw new Error(`Session not found: ${provider}/${id}`);
    this.broadcast({ t: "event", event: "session.status", key, machine, provider, id, status: "connecting" });
    const conn = await this.core();
    const targetMachine = machine === "local" ? null : machine;
    const cwd = stored.cwd ?? (targetMachine ? "/" : process.cwd());
    const launched = await launchAgent(conn, {
      provider,
      machine: targetMachine,
      cwd,
      name: `cip-${provider}-${randomUUID().slice(0, 8)}`,
    });
    let adapter: AgentAdapter;
    try {
      if (provider === "codex") {
        adapter = await CodexAdapter.start({ transport: launched.transport, cwd });
        await adapter.openSession(id, cwd);
      } else if (provider === "pi") {
        adapter = await PiAdapter.start({ transport: launched.transport, cwd });
        await adapter.openSession(stored.path ?? id, cwd);
      } else {
        adapter = await CursorAdapter.start({ transport: launched.transport, cwd });
        await adapter.openSession(id, cwd);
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
    };
    this.sessions.set(key, live);
    adapter.onEvent((event) => this.onEvent(live, event));
    this.setStatus(live, "connected");
    return { key, status: "connected" };
  }

  private onEvent(live: LiveSession, event: AgentEvent): void {
    switch (event.type) {
      case "turn-started":
        live.activeAssistantId = null;
        this.setStatus(live, "working");
        return;
      case "turn-completed":
      case "prompt-accepted":
        live.activeAssistantId = null;
        this.setStatus(live, "connected");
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

  async send(machine: string, provider: ProviderId, id: string, text: string): Promise<{ accepted: true }> {
    const key = sessionKey(machine, provider, id);
    if (!this.sessions.has(key) || this.sessions.get(key)!.status === "error") {
      await this.connect(machine, provider, id);
    }
    const live = this.sessions.get(key)!;
    this.broadcast({
      t: "event",
      event: "session.item",
      key,
      item: { id: `u-${randomUUID()}`, kind: "user", text },
    });
    live.activeAssistantId = null;
    await live.adapter.send(text);
    return { accepted: true };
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
