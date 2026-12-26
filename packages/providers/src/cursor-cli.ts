import { LocalPipeProcess, type CoreConnection } from "../../core-client/src/index.js";
import type { AgentAdapter, AgentEvent, AgentAttachment } from "./types.js";

// CLI chats and ACP sessions have separate stores. Only --resume reads the former.
export class CursorCli implements AgentAdapter {
  readonly provider = "cursor" as const;
  private readonly listeners = new Set<(event: AgentEvent) => void>();
  private proc?: LocalPipeProcess;
  private model = "";
  private closed = false;
  constructor(private conn: CoreConnection, private cwd: string, private id: string) {
    if (!/^[\da-f-]{36}$/i.test(id)) throw new Error("无效的 Cursor CLI 会话 ID");
  }
  capabilities() { return { models: true, thinking: false, plans: false, goals: false, asks: false, approvals: false, images: false, interrupt: true }; }
  async listSessions() { return []; }
  async openSession() { return { sessionId: this.id }; }
  onEvent(listener: (event: AgentEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private emit(event: AgentEvent) { for (const listener of this.listeners) listener(event); }
  async setModel(id: string) {
    if (!/^[a-z0-9._:/-]+$/i.test(id)) throw new Error("不支持此 Cursor 模型标识");
    this.model = id;
  }
  async send(text: string, attachments: AgentAttachment[] = []) {
    if (attachments.length) throw new Error("Cursor CLI 旧对话暂不支持图片附件");
    if (this.closed || this.proc) throw new Error("Cursor CLI 正忙或已关闭");
    const proc = await LocalPipeProcess.start(this.conn, {
      cwd: this.cwd, labels: { "chat-in-herdr.role": "agent", "chat-in-herdr.provider": "cursor" },
      commandLine: `cursor-agent --print --output-format stream-json --resume ${this.id}${this.model ? ` --model ${this.model}` : ""}`,
    });
    if (this.closed) { await proc.close(); throw new Error("会话已关闭"); }
    this.proc = proc;
    let replied = false;
    const finish = (error?: string) => {
      if (this.proc !== proc) return;
      this.proc = undefined;
      this.emit(error ? { type: "error", message: error } : { type: "turn-completed", outcome: "completed" });
    };
    proc.onLine(line => {
      if (this.proc !== proc) return;
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (event.type === "assistant") {
        for (const block of event.message?.content ?? []) if (block.type === "text" && block.text) {
          replied = true;
          this.emit({ type: "text-delta", delta: block.text });
        }
      } else if (event.type === "error" || event.is_error) finish(String(event.result || event.message || "Cursor 请求失败"));
      else if (event.type === "result") {
        if (!replied && event.result) this.emit({ type: "text-delta", delta: String(event.result) });
        finish();
      }
    });
    proc.onExit(() => finish(proc.stderrTail.trim().slice(-400) || "Cursor CLI 未返回完成状态"));
    this.emit({ type: "turn-started" });
    proc.finishInput(text + "\n");
    return { accepted: true as const };
  }
  async interrupt() {
    const proc = this.proc;
    if (!proc) return;
    this.proc = undefined;
    await proc.close();
    if (!this.closed) this.emit({ type: "turn-completed", outcome: "interrupted" });
  }
  async close() { this.closed = true; await this.interrupt(); }
}
