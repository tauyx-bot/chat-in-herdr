import { RpcError } from "./jsonrpc.js";
import type {
  AgentAdapter,
  AgentAnswer,
  AgentAttachment,
  AgentEvent,
  AgentModel,
  Capabilities,
  LineTransport,
  SessionSummary,
} from "./types.js";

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
  private readonly modelProviders = new Map<string, string>();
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
    if (msg.id !== undefined && msg.type !== "extension_ui_request") return;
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
      case "extension_ui_request":
        this.emit({
          type: "ask",
          ask: {
            id: String(msg.id ?? ""),
            kind: String(msg.method ?? "confirm"),
            title: String(msg.title ?? "Pi 需要你的确认"),
            ...(typeof msg.message === "string" ? { message: msg.message } : {}),
            ...(Array.isArray(msg.options) ? { options: msg.options.map(String) } : {}),
            ...(typeof msg.placeholder === "string" ? { placeholder: msg.placeholder } : {}),
            ...(typeof msg.prefill === "string" ? { prefill: msg.prefill } : {}),
          },
        });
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
    if (result?.cancelled) throw new Error("Pi cancelled the session change");
    const state: any = await this.request("get_state", {}, 15_000);
    this.sessionFile =
      typeof state?.sessionFile === "string"
        ? state.sessionFile
        : typeof result?.sessionFile === "string"
          ? result.sessionFile
          : sessionId ?? this.sessionFile;
    return { sessionId: this.sessionFile ?? "current" };
  }

  async send(text: string, attachments: AgentAttachment[] = []): Promise<{ accepted: true }> {
    // Pi's prompt response may arrive only when the run is complete. Dispatch without
    // blocking; completion/failure is reported through the event stream.
    const images = attachments
      .filter((attachment) => attachment.kind === "image" && attachment.data && attachment.mimeType)
      .map((attachment) => ({ type: "image", data: attachment.data, mimeType: attachment.mimeType }));
    void this.request("prompt", { message: text, ...(images.length ? { images } : {}) }, 0)
      .then((data) => this.emit({ type: "prompt-accepted", data }))
      .catch((error) => this.emit({ type: "error", message: error instanceof Error ? error.message : String(error) }));
    return { accepted: true };
  }

  async interrupt(): Promise<void> {
    await this.request("abort", {}, 15_000);
  }

  async answer(requestId: string, answer: AgentAnswer): Promise<void> {
    const response: Record<string, unknown> = { type: "extension_ui_response", id: requestId };
    if (answer.cancelled === true) response.cancelled = true;
    else if (typeof answer.confirmed === "boolean") response.confirmed = answer.confirmed;
    else response.value = answer.choice ?? answer.value ?? "";
    this.transport.writeLine(response);
    this.emit({ type: "ask-resolved", id: requestId });
  }

  async listModels(): Promise<AgentModel[]> {
    const result: any = await this.request("get_available_models", {}, 30_000);
    const rows: any[] = Array.isArray(result) ? result : Array.isArray(result?.models) ? result.models : [];
    return rows
      .filter((row) => row && typeof row.id === "string")
      .map((row) => {
        const provider = typeof row.provider === "string" ? row.provider : typeof row.id === "string" && row.id.includes("/") ? row.id.split("/")[0]! : "";
        if (provider) this.modelProviders.set(row.id, provider);
        return {
          id: row.id,
          name: String(row.name ?? row.id),
          provider,
          reasoning: Array.isArray(row.thinkingLevels) ? row.thinkingLevels.map(String) : [],
        };
      });
  }

  async setModel(modelId: string): Promise<void> {
    const provider = this.modelProviders.get(modelId) ?? (modelId.includes("/") ? modelId.split("/")[0]! : "");
    await this.request("set_model", { provider, modelId }, 30_000);
  }

  async setThinking(level: string): Promise<void> {
    await this.request("set_thinking_level", { level }, 15_000);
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
