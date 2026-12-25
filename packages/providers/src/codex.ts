import { randomUUID } from "node:crypto";
import { JsonRpcClient } from "./jsonrpc.js";
import type { AgentAdapter, AgentEvent, Capabilities, LineTransport, SessionSummary } from "./types.js";

export interface CodexOptions {
  transport: LineTransport;
  cwd: string;
  clientName?: string;
  clientVersion?: string;
}

export class CodexAdapter implements AgentAdapter {
  readonly provider = "codex" as const;
  readonly rpc: JsonRpcClient;
  readonly cwd: string;
  private readonly listeners = new Set<(event: AgentEvent) => void>();
  private threadId: string | null = null;
  private activeTurnId: string | null = null;
  version: string | null = null;
  private closed = false;

  private constructor(options: CodexOptions) {
    this.cwd = options.cwd;
    this.rpc = new JsonRpcClient(options.transport);
    this.rpc.onNotification((method, params) => this.onNotification(method, params ?? {}));
    this.rpc.onRequest((id, method, params) => {
      this.emit({ type: "server-request", id, method, params: params ?? {} });
    });
    this.rpc.onClose((info) => {
      this.closed = true;
      this.emit({ type: "closed", info });
    });
    this.clientName = options.clientName ?? "chat-in-herdr";
    this.clientVersion = options.clientVersion ?? "0.0.0";
  }
  private readonly clientName: string;
  private readonly clientVersion: string;

  static async start(options: CodexOptions): Promise<CodexAdapter> {
    const adapter = new CodexAdapter(options);
    await adapter.initialize();
    return adapter;
  }

  private async initialize(): Promise<void> {
    const init: any = await this.rpc.request(
      "initialize",
      {
        clientInfo: { name: this.clientName, title: "Chat in Herdr", version: this.clientVersion },
        capabilities: { experimentalApi: true },
      },
      30_000,
    );
    this.version = typeof init?.userAgent === "string" ? init.userAgent : null;
    this.rpc.notify("initialized");
  }

  capabilities(): Capabilities {
    return { models: true, thinking: true, plans: true, goals: true, asks: true, approvals: true, images: true, interrupt: true };
  }

  onEvent(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: AgentEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private onNotification(method: string, params: any): void {
    switch (method) {
      case "turn/started": {
        const id = params?.turn?.id ?? null;
        if (id) this.activeTurnId = String(id);
        this.emit({ type: "turn-started", turnId: id });
        return;
      }
      case "turn/completed":
        if (params?.turn?.id && String(params.turn.id) === this.activeTurnId) this.activeTurnId = null;
        this.emit({ type: "turn-completed", turn: params?.turn ?? null });
        return;
      case "item/agentMessage/delta":
        this.emit({ type: "text-delta", itemId: params?.itemId ?? null, delta: String(params?.delta ?? "") });
        return;
      case "item/plan/delta":
        this.emit({ type: "plan-delta", itemId: params?.itemId ?? null, delta: String(params?.delta ?? "") });
        return;
      case "item/reasoning/summaryTextDelta":
        this.emit({ type: "thinking-delta", itemId: params?.itemId ?? null, delta: String(params?.delta ?? "") });
        return;
      case "item/started":
        this.emit({ type: "item-started", item: params?.item ?? null });
        return;
      case "item/completed":
        this.emit({ type: "item-completed", item: params?.item ?? null });
        return;
      case "error":
        this.emit({ type: "error", message: String(params?.message ?? params?.error ?? "agent error"), raw: params });
        return;
      default:
        this.emit({ type: "notification", method, params });
    }
  }

  async listSessions(limit = 20): Promise<SessionSummary[]> {
    const result: any = await this.rpc.request("thread/list", { limit, sortKey: "updated_at" }, 30_000);
    const rows: any[] = Array.isArray(result?.data) ? result.data : [];
    return rows
      .filter((row) => typeof row?.id === "string")
      .map((row) => {
        const updated = typeof row.updatedAt === "number" ? (row.updatedAt < 1e12 ? row.updatedAt * 1000 : row.updatedAt) : null;
        return {
          id: row.id,
          title: typeof row.name === "string" ? row.name : typeof row.preview === "string" ? row.preview.slice(0, 120) : null,
          cwd: typeof row.cwd === "string" ? row.cwd : null,
          updatedAt: updated,
          raw: row,
        };
      });
  }

  async openSession(sessionId?: string, cwd?: string): Promise<{ sessionId: string }> {
    let result: any;
    if (sessionId) {
      result = await this.rpc.request(
        "thread/resume",
        { threadId: sessionId, ...(cwd ? { cwd } : {}) },
        60_000,
      );
    } else {
      result = await this.rpc.request("thread/start", { cwd: cwd ?? this.cwd }, 60_000);
    }
    const id = result?.thread?.id;
    if (typeof id !== "string") throw new Error("Codex did not return a thread id");
    this.threadId = id;
    return { sessionId: id };
  }

  async send(text: string): Promise<{ accepted: true; turnId?: string | null }> {
    if (!this.threadId) throw new Error("no Codex thread is open");
    const result: any = await this.rpc.request(
      "turn/start",
      {
        threadId: this.threadId,
        input: [{ type: "text", text }],
        clientUserMessageId: randomUUID(),
      },
      60_000,
    );
    const turnId = typeof result?.turn?.id === "string" ? result.turn.id : null;
    if (turnId) this.activeTurnId = turnId;
    return { accepted: true, turnId };
  }

  async interrupt(): Promise<void> {
    if (!this.threadId) return;
    await this.rpc.request(
      "turn/interrupt",
      { threadId: this.threadId, ...(this.activeTurnId ? { turnId: this.activeTurnId } : {}) },
      15_000,
    );
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.rpc.dispose();
  }
}
