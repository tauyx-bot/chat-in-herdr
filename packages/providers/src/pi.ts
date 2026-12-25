import { RpcError } from "./jsonrpc.js";
import type { AgentAdapter, AgentEvent, Capabilities, LineTransport, SessionSummary } from "./types.js";

interface Pending {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout | null;
  type: string;
}

export interface PiOptions {
  transport: LineTransport;
  cwd: string;
}

export class PiAdapter implements AgentAdapter {
  readonly provider = "pi" as const;
  readonly cwd: string;
  private readonly transport: LineTransport;
  private readonly listeners = new Set<(event: AgentEvent) => void>();
  private readonly pending = new Map<string, Pending>();
  private nextId = 1;
  private sessionFile: string | null = null;
  private closed = false;

  private constructor(options: PiOptions) {
    this.transport = options.transport;
    this.cwd = options.cwd;
    options.transport.onLine((line) => this.onLine(line));
    options.transport.onClose((info) => {
      this.closed = true;
      this.failAll(new RpcError("Pi closed"));
      this.emit({ type: "closed", info });
    });
  }

  static async start(options: PiOptions): Promise<PiAdapter> {
    const adapter = new PiAdapter(options);
    const state: any = await adapter.request("get_state", {}, 30_000);
    adapter.sessionFile = typeof state?.sessionFile === "string" ? state.sessionFile : null;
    return adapter;
  }

  capabilities(): Capabilities {
    return { models: true, thinking: true, plans: false, goals: false, asks: false, approvals: false, images: true, interrupt: true };
  }

  onEvent(listener: (event: AgentEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event: AgentEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  private onLine(line: string): void {
    let msg: any;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.id !== undefined && this.pending.has(String(msg.id))) {
      const id = String(msg.id);
      const pending = this.pending.get(id)!;
      if (msg.type === "response" && msg.command !== undefined) {
        this.pending.delete(id);
        if (pending.timer) clearTimeout(pending.timer);
        if (msg.success === false) pending.reject(new RpcError(String(msg.error ?? `${pending.type} failed`)));
        else pending.resolve(msg.data);
      }
      return;
    }
    this.onEventRecord(msg);
  }

  private onEventRecord(msg: any): void {
    if (msg.id !== undefined) return;
    switch (msg.type) {
      case "agent_start":
        this.emit({ type: "turn-started", turnId: null });
        return;
      case "agent_end":
        this.emit({ type: "turn-completed", aborted: msg.aborted === true });
        return;
      case "message_update": {
        const update = msg.assistantMessageEvent ?? {};
        if (update.type === "text_delta") {
          this.emit({ type: "text-delta", delta: String(update.delta ?? update.content ?? "") });
        } else if (update.type === "thinking_delta") {
          this.emit({ type: "thinking-delta", delta: String(update.delta ?? update.content ?? "") });
        }
        return;
      }
      case "tool_execution_start":
        this.emit({ type: "tool-started", callId: msg.toolCallId ?? null, name: msg.toolName ?? "tool", args: msg.args });
        return;
      case "tool_execution_end":
        this.emit({
          type: "tool-ended",
          callId: msg.toolCallId ?? null,
          name: msg.toolName ?? "tool",
          isError: msg.isError === true,
          result: msg.result,
        });
        return;
      case "session_info_changed":
        this.emit({ type: "session-updated", name: msg.name ?? null });
        return;
      case "extension_error":
        this.emit({ type: "error", message: String(msg.error ?? "Pi extension error") });
        return;
      default:
        this.emit({ type: "notification", method: msg.type ?? "unknown", params: msg });
    }
  }

  private request(type: string, args: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
    if (this.closed) return Promise.reject(new RpcError("Pi is closed"));
    const id = `p${this.nextId++}`;
    return new Promise((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new RpcError(`${type} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }
      this.pending.set(id, { resolve, reject: (error) => reject(error), timer, type });
      this.transport.writeLine({ id, type, ...args });
    });
  }

  async listSessions(_limit = 20): Promise<SessionSummary[]> {
    // Pi RPC has no session list; the history index reads Pi's native session files.
    return [];
  }

  async openSession(sessionId?: string, _cwd?: string): Promise<{ sessionId: string }> {
    const result: any = sessionId
      ? await this.request("switch_session", { sessionPath: sessionId }, 30_000)
      : await this.request("new_session", {}, 30_000);
    this.sessionFile = typeof result?.sessionFile === "string" ? result.sessionFile : sessionId ?? null;
    return { sessionId: this.sessionFile ?? "current" };
  }

  async send(text: string): Promise<{ accepted: true }> {
    // Pi's prompt response may arrive only when the run is complete. Dispatch without
    // blocking; completion/failure is reported through the event stream.
    void this.request("prompt", { message: text }, 0)
      .then((data) => this.emit({ type: "prompt-accepted", data }))
      .catch((error) => this.emit({ type: "error", message: error instanceof Error ? error.message : String(error) }));
    return { accepted: true };
  }

  async interrupt(): Promise<void> {
    await this.request("abort", {}, 15_000);
  }

  private failAll(error: Error): void {
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      if (pending.timer) clearTimeout(pending.timer);
      pending.reject(error);
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new RpcError("Pi closed"));
    await this.transport.close();
  }
}
