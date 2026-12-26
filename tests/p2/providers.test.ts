import assert from "node:assert/strict";
import test from "node:test";
import { CodexAdapter, CursorAdapter, PiAdapter, type AgentEvent, type LineTransport } from "../../packages/providers/src/index.js";

class FakeTransport implements LineTransport {
  readonly sent: any[] = [];
  private readonly lineListeners = new Set<(line: string) => void>();
  private readonly closeListeners = new Set<(info: unknown) => void>();
  onSent: ((message: any) => void) | null = null;
  closed = false;

  writeLine(value: unknown): void {
    const message = typeof value === "string" ? JSON.parse(value) : value;
    this.sent.push(message);
    this.onSent?.(message);
  }
  onLine(listener: (line: string) => void): () => void {
    this.lineListeners.add(listener);
    return () => this.lineListeners.delete(listener);
  }
  onClose(listener: (info: unknown) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }
  receive(message: unknown): void {
    const line = JSON.stringify(message);
    for (const listener of this.lineListeners) listener(line);
  }
  async close(): Promise<void> {
    this.closed = true;
    for (const listener of this.closeListeners) listener({ reason: "test-close" });
  }
  reply(id: number | string, result: unknown): void {
    queueMicrotask(() => this.receive({ id, result }));
  }
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("Codex adapter: initialize, list, resume, send, stream, interrupt", async () => {
  const tr = new FakeTransport();
  const events: AgentEvent[] = [];
  tr.onSent = (m) => {
    if (m.method === "initialize") tr.reply(m.id, { userAgent: "codex/0.180.0" });
    else if (m.method === "thread/list") tr.reply(m.id, { data: [{ id: "th1", name: "First", cwd: "/work", updatedAt: 1_700_000_000 }] });
    else if (m.method === "thread/resume") tr.reply(m.id, { thread: { id: "th1" } });
    else if (m.method === "turn/start") tr.reply(m.id, { turn: { id: "turn1" } });
    else if (m.method === "turn/interrupt") tr.reply(m.id, {});
  };
  const adapter = await CodexAdapter.start({ transport: tr, cwd: "/work" });
  adapter.onEvent((event) => events.push(event));
  assert.equal(adapter.version, "codex/0.180.0");
  assert.deepEqual(tr.sent.find((m) => m.method === "initialize")?.params.clientInfo.name, "chat-in-herdr");
  assert.equal(tr.sent.some((m) => m.method === "initialized"), true);

  const sessions = await adapter.listSessions();
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0]!.id, "th1");
  assert.equal(sessions[0]!.updatedAt, 1_700_000_000_000);

  assert.deepEqual(await adapter.openSession("th1"), { sessionId: "th1" });
  const send = await adapter.send("你好");
  assert.equal(send.turnId, "turn1");
  assert.equal((tr.sent.find((m) => m.method === "turn/start")?.params.input as any[])[0].text, "你好");
  await adapter.interrupt();
  assert.deepEqual(tr.sent.find((m) => m.method === "turn/interrupt")?.params, { threadId: "th1", turnId: "turn1" });

  tr.receive({ method: "turn/started", params: { threadId: "th1", turn: { id: "turn1" } } });
  tr.receive({ method: "item/agentMessage/delta", params: { threadId: "th1", itemId: "i1", delta: "你" } });
  tr.receive({ method: "item/agentMessage/delta", params: { threadId: "th1", itemId: "i1", delta: "好" } });
  tr.receive({ method: "turn/completed", params: { threadId: "th1", turn: { id: "turn1", status: "completed" } } });
  await tick();
  assert.deepEqual(events.filter((e) => e.type === "text-delta").map((e) => e.delta).join(""), "你好");
  assert.equal(events.some((e) => e.type === "turn-completed"), true);

  await adapter.close();
  assert.equal(tr.closed, true);
});

test("Pi adapter: state, new session, prompt stream, tool events and abort", async () => {
  const tr = new FakeTransport();
  const events: AgentEvent[] = [];
  let sessionFile = "/tmp/s.json";
  tr.onSent = (m) => {
    if (m.type === "get_state")
      queueMicrotask(() => tr.receive({ id: m.id, type: "response", command: "get_state", success: true, data: { sessionFile } }));
    else if (m.type === "new_session") {
      sessionFile = "/tmp/n.json";
      queueMicrotask(() => tr.receive({ id: m.id, type: "response", command: "new_session", success: true, data: { sessionFile: "/tmp/n.json" } }));
    }
    else if (m.type === "abort")
      queueMicrotask(() => tr.receive({ id: m.id, type: "response", command: "abort", success: true, data: {} }));
  };
  const adapter = await PiAdapter.start({ transport: tr, cwd: "/work" });
  adapter.onEvent((event) => events.push(event));
  assert.equal(tr.sent[0].type, "get_state");
  assert.deepEqual(await adapter.openSession(), { sessionId: "/tmp/n.json" });
  assert.equal(tr.sent.find((m) => m.type === "new_session")?.type, "new_session");

  assert.deepEqual(await adapter.send("hi"), { accepted: true });
  assert.deepEqual(tr.sent.find((m) => m.type === "prompt")?.message, "hi");
  tr.receive({ type: "agent_start" });
  tr.receive({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "hello" } });
  tr.receive({ type: "tool_execution_start", toolCallId: "c1", toolName: "bash", args: { command: "pwd" } });
  tr.receive({ type: "tool_execution_end", toolCallId: "c1", toolName: "bash", isError: false, result: {} });
  // A run that will be retried isn't the end of the turn; "settled" is.
  tr.receive({ type: "agent_end", willRetry: true, messages: [{ role: "assistant", stopReason: "error", errorMessage: "529" }] });
  tr.receive({ type: "agent_start" });
  tr.receive({ type: "agent_end", willRetry: false, messages: [{ role: "assistant", stopReason: "stop" }] });
  assert.equal(events.some((e) => e.type === "turn-completed"), false);
  assert.equal(events.filter((e) => e.type === "retrying").length, 1);
  tr.receive({ type: "agent_settled", aborted: false });
  await tick();
  assert.equal(events.find((e) => e.type === "text-delta")?.delta, "hello");
  assert.equal(events.some((e) => e.type === "tool-started" && e.name === "bash"), true);
  assert.deepEqual(events.filter((e) => e.type === "turn-completed").map((e) => e.outcome), ["completed"]);

  await adapter.interrupt();
  assert.equal(tr.sent.some((m) => m.type === "abort"), true);
  tr.receive({ type: "agent_end", messages: [{ role: "assistant", stopReason: "aborted" }] });
  tr.receive({ type: "agent_settled", aborted: true });
  assert.equal(events.filter((e) => e.type === "turn-completed").at(-1)?.outcome, "interrupted");
  await adapter.close();
});

test("Cursor adapter: ACP initialize, session list/new/load, prompt chunks and cancel", async () => {
  const tr = new FakeTransport();
  const events: AgentEvent[] = [];
  let promptId: number | string | null = null;
  tr.onSent = (m) => {
    if (m.method === "initialize") tr.reply(m.id, { agentInfo: { name: "cursor", version: "2026" }, protocolVersion: 1 });
    else if (m.method === "session/list") tr.reply(m.id, { sessions: [{ sessionId: "s1", title: "Old", updatedAt: "2026-01-01T00:00:00Z" }] });
    else if (m.method === "session/new") tr.reply(m.id, { sessionId: "s2" });
    else if (m.method === "session/load") tr.reply(m.id, {});
    else if (m.method === "session/prompt") promptId = m.id;
  };
  const adapter = await CursorAdapter.start({ transport: tr, cwd: "/work" });
  adapter.onEvent((event) => events.push(event));
  assert.equal(tr.sent[0].jsonrpc, "2.0");
  assert.equal((await adapter.listSessions())[0]!.id, "s1");
  assert.deepEqual(await adapter.openSession("s1"), { sessionId: "s1" });
  assert.equal(tr.sent.find((m) => m.method === "session/load")?.params.sessionId, "s1");
  assert.deepEqual(await adapter.openSession(), { sessionId: "s2" });

  assert.deepEqual(await adapter.send("hi"), { accepted: true });
  assert.equal(promptId !== null, true);
  tr.receive({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s2", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "yo" } } } });
  tr.receive({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s2", update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "read", status: "pending" } } });
  tr.receive({ jsonrpc: "2.0", id: promptId, result: { stopReason: "end_turn" } });
  await tick();
  assert.equal(events.find((e) => e.type === "text-delta")?.delta, "yo");
  assert.equal(events.some((e) => e.type === "tool-started" && e.callId === "t1"), true);
  assert.equal(events.some((e) => e.type === "turn-completed"), true);

  await adapter.interrupt();
  assert.deepEqual(tr.sent.find((m) => m.method === "session/cancel")?.params, { sessionId: "s2" });
  await adapter.close();
});


test("provider capabilities match the adapter methods they expose", async () => {
  const mk = async () => {
    const tr = new FakeTransport();
    tr.onSent = (m) => {
      if (m.method === "initialize") tr.reply(m.id, { userAgent: "codex/test" });
      else if (m.jsonrpc === "2.0" && m.method === "initialize") tr.reply(m.id, { protocolVersion: 1 });
      else if (m.type === "get_state") queueMicrotask(() => tr.receive({ id: m.id, type: "response", command: "get_state", success: true, data: {} }));
    };
    return tr;
  };
  const cTr = await mk();
  const codex = await CodexAdapter.start({ transport: cTr, cwd: "/work" });
  const cc = codex.capabilities();
  assert.equal(cc.models, typeof codex.setModel === "function");
  assert.equal(cc.thinking, typeof codex.setThinking === "function");
  assert.equal(cc.goals, typeof codex.goal === "function");
  assert.equal(cc.approvals, typeof codex.answer === "function");
  await codex.close();
  const pTr = await mk();
  const pi = await PiAdapter.start({ transport: pTr, cwd: "/work" });
  const pc = pi.capabilities();
  assert.equal(pc.models, typeof pi.setModel === "function");
  assert.equal(pc.thinking, typeof pi.setThinking === "function");
  assert.equal(pc.plans, typeof (pi as any).goal === "function");
  assert.equal(pc.asks, true);
  assert.equal(pc.approvals, false);
  await pi.close();
  const uTr = await mk();
  const cursor = await CursorAdapter.start({ transport: uTr, cwd: "/work" });
  const uc = cursor.capabilities();
  assert.equal(uc.models, typeof (cursor as any).setModel === "function");
  assert.equal(uc.plans, typeof (cursor as any).goal === "function");
  assert.equal(uc.approvals, typeof cursor.answer === "function");
  await cursor.close();
});
