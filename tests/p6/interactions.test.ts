import assert from "node:assert/strict";
import test from "node:test";
import {
  CodexAdapter,
  CursorAdapter,
  PiAdapter,
  type AgentEvent,
  type LineTransport,
} from "../../packages/providers/src/index.js";

class FakeTransport implements LineTransport {
  readonly sent: any[] = [];
  private readonly lines = new Set<(line: string) => void>();
  private readonly closes = new Set<(info: unknown) => void>();
  onSent: ((message: any) => void) | null = null;
  writeLine(value: unknown): void {
    const message = typeof value === "string" ? JSON.parse(value) : value;
    this.sent.push(message);
    this.onSent?.(message);
  }
  onLine(listener: (line: string) => void): () => void {
    this.lines.add(listener);
    return () => this.lines.delete(listener);
  }
  onClose(listener: (info: unknown) => void): () => void {
    this.closes.add(listener);
    return () => this.closes.delete(listener);
  }
  receive(message: unknown): void {
    const line = JSON.stringify(message);
    for (const listener of this.lines) listener(line);
  }
  async close(): Promise<void> {
    for (const listener of this.closes) listener({ reason: "test" });
  }
  reply(id: number | string, result: unknown): void {
    queueMicrotask(() => this.receive({ id, result }));
  }
}

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

test("Codex approval and requestUserInput answers map to native responses", async () => {
  const tr = new FakeTransport();
  tr.onSent = (m) => {
    if (m.method === "initialize") tr.reply(m.id, { userAgent: "codex/0.180.0" });
    else if (m.method === "thread/start") tr.reply(m.id, { thread: { id: "th1" } });
  };
  const adapter = await CodexAdapter.start({ transport: tr, cwd: "/work" });
  await adapter.openSession();
  const events: AgentEvent[] = [];
  adapter.onEvent((event) => events.push(event));

  tr.receive({
    id: 42,
    method: "item/commandExecution/requestApproval",
    params: { availableDecisions: ["accept", "decline", "cancel"], reason: "run tests" },
  });
  tr.receive({
    id: 43,
    method: "item/tool/requestUserInput",
    params: { questions: [{ id: "q1", question: "Which mode?", options: [{ label: "Fast" }, { label: "Safe" }] }] },
  });
  await tick();
  const asks = events.filter((event) => event.type === "ask").map((event) => (event as any).ask);
  assert.equal(asks.length, 2);
  assert.equal(asks[0].kind, "permission");
  assert.deepEqual(asks[0].choices.map((choice: any) => choice.id), ["accept", "decline", "cancel"]);
  assert.equal(asks[1].kind, "questions");
  assert.equal(asks[1].questions[0].question, "Which mode?");

  await adapter.answer("42", { choice: "accept" });
  assert.deepEqual(tr.sent.find((message) => message.id === 42), { id: 42, result: { decision: "accept" } });
  await adapter.answer("43", { answers: { q1: ["Safe"] } });
  assert.deepEqual(tr.sent.find((message) => message.id === 43), {
    id: 43,
    result: { answers: { q1: { answers: ["Safe"] } } },
  });
  await assert.rejects(() => adapter.answer("42", { choice: "accept" }), /no longer pending/);
  await adapter.close();
});

test("Cursor permission request answers with ACP selected outcome", async () => {
  const tr = new FakeTransport();
  tr.onSent = (m) => {
    if (m.method === "initialize") tr.reply(m.id, { protocolVersion: 1 });
    else if (m.method === "session/new") tr.reply(m.id, { sessionId: "s1" });
  };
  const adapter = await CursorAdapter.start({ transport: tr, cwd: "/work" });
  await adapter.openSession();
  const events: AgentEvent[] = [];
  adapter.onEvent((event) => events.push(event));
  tr.receive({
    jsonrpc: "2.0",
    id: 7,
    method: "session/request_permission",
    params: {
      toolCall: { title: "Run command" },
      options: [
        { optionId: "allow", name: "Allow once", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    },
  });
  await tick();
  const ask = events.find((event) => event.type === "ask") as any;
  assert.equal(ask.ask.kind, "permission");
  assert.equal(ask.ask.title, "Run command");
  await adapter.answer("7", { choice: "allow" });
  assert.deepEqual(tr.sent.find((message) => message.id === 7), {
    jsonrpc: "2.0",
    id: 7,
    result: { outcome: { outcome: "selected", optionId: "allow" } },
  });
  await adapter.close();
});

test("Cursor choices can't be mixed up: a rejection is never read as an approval", async () => {
  const tr = new FakeTransport();
  tr.onSent = (m) => {
    if (m.method === "initialize") tr.reply(m.id, { protocolVersion: 1 });
    else if (m.method === "session/new") tr.reply(m.id, { sessionId: "s1" });
    else if (m.method === "session/prompt") tr.reply(m.id, { stopReason: "cancelled" });
  };
  const adapter = await CursorAdapter.start({ transport: tr, cwd: "/work" });
  await adapter.openSession();
  const events: AgentEvent[] = [];
  adapter.onEvent((event) => events.push(event));
  tr.receive({
    jsonrpc: "2.0",
    id: 8,
    method: "session/request_permission",
    params: {
      toolCall: {
        title: "Edit a.ts",
        rawInput: { command: "rm -rf build", cwd: "/work" },
        content: [{ type: "diff", path: "/work/a.ts", oldText: "a\n", newText: "b\n" }],
      },
      options: ["allow_once", "allow_always", "reject_once", "reject_always"].map((kind) => ({ optionId: kind, name: kind, kind })),
    },
  });
  await adapter.send("go");
  await tick();
  const ask = (events.find((event) => event.type === "ask") as any).ask;
  assert.deepEqual(ask.choices.map((choice: any) => choice.kind), ["allow", "allow_always", "deny", "deny"]);
  assert.equal(ask.command, "rm -rf build");
  assert.equal(ask.cwd, "/work");
  assert.deepEqual(ask.changes, [{ path: "/work/a.ts", kind: "update", diff: "-a\n+b" }]);
  assert.equal(events.find((event) => event.type === "turn-completed")?.outcome, "interrupted");
  await adapter.close();
});

test("Codex approvals show exactly what is asked for", async () => {
  const tr = new FakeTransport();
  tr.onSent = (m) => {
    if (m.method === "initialize") tr.reply(m.id, { userAgent: "codex/0.180.0" });
    else if (m.method === "thread/start")
      tr.reply(m.id, { thread: { id: "th1" }, model: "gpt-6.3", reasoningEffort: "high", approvalPolicy: "on-request", sandbox: { type: "workspaceWrite" } });
    else tr.reply(m.id, {});
  };
  const adapter = await CodexAdapter.start({ transport: tr, cwd: "/work" });
  await adapter.openSession();
  assert.deepEqual(adapter.settings(), { model: "gpt-6.3", thinking: "high", permission: "auto" });
  await adapter.setPermissionMode("plan");
  assert.deepEqual(tr.sent.at(-1).params.collaborationMode, {
    mode: "plan",
    settings: { model: "gpt-6.3", reasoning_effort: "high", developer_instructions: null },
  });

  const events: AgentEvent[] = [];
  adapter.onEvent((event) => events.push(event));
  const change = { path: "new.ts", kind: { type: "add" }, diff: "one\ntwo\n" };
  tr.receive({ method: "item/started", params: { item: { type: "fileChange", id: "f1", changes: [change], status: "inProgress" } } });
  tr.receive({ id: 50, method: "item/fileChange/requestApproval", params: { itemId: "f1", grantRoot: "/data" } });
  tr.receive({ id: 51, method: "item/fileChange/requestApproval", params: { itemId: "unknown" } });
  tr.receive({
    id: 52,
    method: "item/permissions/requestApproval",
    params: { itemId: "x", cwd: "/work", reason: "deploy", permissions: { network: { enabled: true }, fileSystem: { read: null, write: ["/etc"] } } },
  });
  await tick();
  const asks = events.filter((event) => event.type === "ask").map((event) => (event as any).ask);
  assert.deepEqual(asks[0].changes, [{ path: "new.ts", kind: "add", diff: "+one\n+two" }]);
  assert.deepEqual(asks[0].permissions, ["本会话内写入 /data"]);
  assert.equal(asks[1].changes, undefined, "another item's diff is never shown instead");
  assert.deepEqual(asks[2].permissions, ["访问网络", "写入 /etc"]);
  assert.equal(asks[2].cwd, "/work");

  tr.receive({ method: "serverRequest/resolved", params: { threadId: "th1", requestId: 50 } });
  assert.equal(events.at(-1)?.type, "ask-resolved");
  await assert.rejects(() => adapter.answer("50", { choice: "accept" }), /no longer pending/);
  await adapter.close();
});

test("Codex reports context use of the last request, retries and failures as such", async () => {
  const tr = new FakeTransport();
  tr.onSent = (m) => {
    if (m.method === "initialize") tr.reply(m.id, { userAgent: "codex/0.180.0" });
    else tr.reply(m.id, { thread: { id: "th1" } });
  };
  const adapter = await CodexAdapter.start({ transport: tr, cwd: "/work" });
  await adapter.openSession();
  const events: AgentEvent[] = [];
  adapter.onEvent((event) => events.push(event));
  tr.receive({ method: "thread/tokenUsage/updated", params: { tokenUsage: { total: { totalTokens: 900_000 }, last: { totalTokens: 20_000 }, modelContextWindow: 200_000 } } });
  tr.receive({ method: "error", params: { error: { message: "stream lost" }, willRetry: true, turnId: "t1" } });
  tr.receive({ method: "error", params: { error: { message: "usage limit", additionalDetails: "resets at 5" }, willRetry: false } });
  tr.receive({ method: "turn/completed", params: { turn: { id: "t1", status: "failed", error: { message: "usage limit" } } } });
  tr.receive({ method: "turn/completed", params: { turn: { id: "t2", status: "interrupted" } } });
  assert.deepEqual(events.map(({ type, used, limit, message, outcome, error }: any) => JSON.parse(JSON.stringify({ type, used, limit, message, outcome, error }))), [
    { type: "usage", used: 20_000, limit: 200_000 },
    { type: "retrying", message: "stream lost" },
    { type: "error", message: "usage limit\nresets at 5" },
    { type: "turn-completed", outcome: "failed", error: "usage limit" },
    { type: "turn-completed", outcome: "interrupted" },
  ]);
  await adapter.close();
});

test("Pi extension_ui_request emits ask and answers with extension_ui_response", async () => {
  const tr = new FakeTransport();
  tr.onSent = (m) => {
    if (m.type === "get_state")
      queueMicrotask(() => tr.receive({ id: m.id, type: "response", command: "get_state", success: true, data: {} }));
  };
  const adapter = await PiAdapter.start({ transport: tr, cwd: "/work" });
  const events: AgentEvent[] = [];
  adapter.onEvent((event) => events.push(event));
  tr.receive({ type: "extension_ui_request", id: "e1", method: "select", title: "Pick one", options: ["A", "B"] });
  await tick();
  const ask = events.find((event) => event.type === "ask") as any;
  assert.equal(ask.ask.kind, "select");
  assert.deepEqual(ask.ask.options, ["A", "B"]);
  await adapter.answer("e1", { choice: "B" });
  assert.deepEqual(tr.sent.find((message) => message.type === "extension_ui_response"), {
    type: "extension_ui_response",
    id: "e1",
    value: "B",
  });
  await adapter.close();
});

test("Codex lists models and updates model, thinking and plan permission", async () => {
  const tr = new FakeTransport();
  tr.onSent = (m) => {
    if (m.method === "initialize") tr.reply(m.id, { userAgent: "codex/0.180.0" });
    else if (m.method === "thread/start") tr.reply(m.id, { thread: { id: "th1" } });
    else if (m.method === "model/list") tr.reply(m.id, { data: [{ id: "gpt-6.3", displayName: "GPT-6.3", supportedReasoningEfforts: [{ reasoningEffort: "low" }, { reasoningEffort: "high" }] }] });
    else tr.reply(m.id, {});
  };
  const adapter = await CodexAdapter.start({ transport: tr, cwd: "/work" });
  await adapter.openSession();
  const models = await adapter.listModels();
  assert.equal(models[0]!.id, "gpt-6.3");
  assert.deepEqual(models[0]!.reasoning, ["low", "high"]);
  await adapter.setModel("gpt-6.3");
  await adapter.setThinking("high");
  await adapter.setPermissionMode("plan");
  const updates = tr.sent.filter((message) => message.method === "thread/settings/update");
  assert.deepEqual(updates[0].params, { threadId: "th1", model: "gpt-6.3" });
  assert.deepEqual(updates[1].params, { threadId: "th1", effort: "high" });
  assert.equal(updates[2].params.collaborationMode.mode, "plan");
  await adapter.close();
});

test("Codex goal calls and turn/plan/updated map to native protocol and plan event", async () => {
  const tr = new FakeTransport();
  tr.onSent = (m) => {
    if (m.method === "initialize") tr.reply(m.id, { userAgent: "codex/0.180.0" });
    else if (m.method === "thread/start") tr.reply(m.id, { thread: { id: "th1" } });
    else if (m.method === "thread/goal/set") tr.reply(m.id, { goal: { objective: "finish p6", status: "active" } });
    else tr.reply(m.id, {});
  };
  const adapter = await CodexAdapter.start({ transport: tr, cwd: "/work" });
  await adapter.openSession();
  const events: AgentEvent[] = [];
  adapter.onEvent((event) => events.push(event));

  const created: any = await adapter.goal!("create", "finish p6");
  assert.equal(created.goal.objective, "finish p6");
  assert.deepEqual(tr.sent.find((m) => m.method === "thread/goal/set")?.params, {
    threadId: "th1",
    origin: "user",
    objective: "finish p6",
    status: "active",
  });
  await adapter.goal!("paused", "");
  assert.equal(tr.sent.filter((m) => m.method === "thread/goal/set")[1].params.status, "paused");

  tr.receive({
    method: "turn/plan/updated",
    params: { explanation: "plan", plan: [{ step: "read code", status: "completed" }, { step: "write tests", status: "inProgress" }] },
  });
  await tick();
  const plan = events.find((event) => event.type === "plan") as any;
  assert.equal(plan.explanation, "plan");
  assert.equal(plan.steps.length, 2);
  assert.equal(plan.steps[1].status, "inProgress");
  await adapter.close();
});

test("image attachments map to each provider's native prompt block", async () => {
  const codexTransport = new FakeTransport();
  codexTransport.onSent = (m) => {
    if (m.method === "initialize") codexTransport.reply(m.id, { userAgent: "codex/0.180.0" });
    else if (m.method === "thread/start") codexTransport.reply(m.id, { thread: { id: "th1" } });
    else codexTransport.reply(m.id, { turn: { id: "turn1" } });
  };
  const codex = await CodexAdapter.start({ transport: codexTransport, cwd: "/work" });
  await codex.openSession();
  await codex.send("look", [{ kind: "image", path: "C:/tmp/a.png" }]);
  assert.deepEqual(codexTransport.sent.find((m) => m.method === "turn/start")?.params.input, [
    { type: "text", text: "look" },
    { type: "localImage", path: "C:/tmp/a.png" },
  ]);
  await codex.close();

  const piTransport = new FakeTransport();
  piTransport.onSent = (m) => {
    if (m.type === "get_state")
      queueMicrotask(() => piTransport.receive({ id: m.id, type: "response", command: "get_state", success: true, data: {} }));
  };
  const pi = await PiAdapter.start({ transport: piTransport, cwd: "/work" });
  await pi.send("look", [{ kind: "image", data: "AAAA", mimeType: "image/png" }]);
  assert.deepEqual(piTransport.sent.find((m) => m.type === "prompt")?.images, [
    { type: "image", data: "AAAA", mimeType: "image/png" },
  ]);
  await pi.close();

  const cursorTransport = new FakeTransport();
  cursorTransport.onSent = (m) => {
    if (m.method === "initialize") cursorTransport.reply(m.id, { protocolVersion: 1 });
    else if (m.method === "session/new") cursorTransport.reply(m.id, { sessionId: "s1" });
  };
  const cursor = await CursorAdapter.start({ transport: cursorTransport, cwd: "/work" });
  await cursor.openSession();
  await cursor.send("look", [{ kind: "image", data: "AAAA", mimeType: "image/png" }]);
  assert.deepEqual(cursorTransport.sent.find((m) => m.method === "session/prompt")?.params.prompt, [
    { type: "text", text: "look" },
    { type: "image", data: "AAAA", mimeType: "image/png" },
  ]);
  await cursor.close();
});
