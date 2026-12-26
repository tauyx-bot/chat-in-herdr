// The session layer with a scripted agent instead of a real one: nothing here starts Codex, Pi or Cursor.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LineSocket } from "../line-socket.js";
import { PROTOCOL_VERSION } from "../../packages/protocol/src/index.js";
import type { AgentAdapter, AgentAttachment, AgentEvent } from "../../packages/providers/src/index.js";
import { stageRemoteAttachment } from "../../packages/runtime/src/attachments.js";
import { startRuntime, type RuntimeServer } from "../../packages/runtime/src/server.js";
import type { OpenAgentRequest } from "../../packages/runtime/src/sessions.js";
import { HistoryStore } from "../../packages/storage/src/history-store.js";
import { workspaceId } from '../../packages/runtime/src/workspace.js';
import { projectRequest } from '../../packages/runtime/src/workspace.js';

class FakeAgent implements AgentAdapter {
  readonly provider = "codex" as const;
  readonly calls: string[] = [];
  readonly sent: Array<{ text: string; attachments: AgentAttachment[] }> = [];
  failSend: string | null = null;
  closed = false;
  private readonly listeners = new Set<(event: AgentEvent) => void>();
  settings() {
    return { model: "m-default", thinking: "medium" };
  }
  capabilities() {
    return { models: true, thinking: true, plans: true, goals: true, asks: true, approvals: true, images: true, interrupt: true };
  }
  onEvent(listener: (event: AgentEvent) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(event: AgentEvent): void {
    for (const listener of this.listeners) listener(event);
  }
  async listSessions() {
    return [];
  }
  async openSession(id?: string) {
    return { sessionId: id ?? "new" };
  }
  async send(text: string, attachments: AgentAttachment[] = []) {
    if (this.failSend) throw new Error(this.failSend);
    this.calls.push(`send ${text}`);
    this.sent.push({ text, attachments });
    return { accepted: true as const };
  }
  async interrupt() {
    this.calls.push("interrupt");
  }
  async answer(id: string) {
    this.emit({ type: "ask-resolved", id });
  }
  async listModels() {
    return [{ id: "m1", name: "Model 1" }];
  }
  async setModel(id: string) {
    this.calls.push(`model ${id}`);
  }
  async setThinking(level: string) {
    this.calls.push(`thinking ${level}`);
  }
  async setPermissionMode(mode: string) {
    this.calls.push(`permission ${mode}`);
  }
  async close() {
    this.closed = true;
  }
}

class Client {
  readonly events: any[] = [];
  private readonly waiting = new Map<string, (message: any) => void>();
  private seq = 0;
  private constructor(private readonly socket: LineSocket) {}
  static async open(server: RuntimeServer): Promise<Client> {
    const socket = new LineSocket(server.record.tcpPort);
    const client = new Client(socket);
    await new Promise<void>((resolve, reject) => {
      socket.on("error", reject);
      socket.on("open", () => socket.send(JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, token: server.record.token, client: "test" })));
      socket.on("message", (line) => {
        const message = JSON.parse(String(line));
        if (message.t === "welcome") resolve();
        else if (message.t === "res") client.waiting.get(message.id)?.(message);
        else client.events.push(message);
      });
    });
    return client;
  }
  request(op: string, extra: Record<string, unknown> = {}): Promise<any> {
    const id = `c${++this.seq}`;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, (message) => (message.ok ? resolve(message.data) : reject(new Error(message.error.message))));
      this.socket.send(JSON.stringify({ ...extra, t: "req", id, op }));
    });
  }
  close(): void {
    this.socket.close();
  }
}

const wait = (ms = 60): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const machine = "box";
const provider = "codex";
const sessionId = "s1";
const key = `${machine}:${provider}:${sessionId}`;
const target = { machine, provider, sessionId };

interface World {
  client: Client;
  server: RuntimeServer;
  agents: FakeAgent[];
  launches: OpenAgentRequest[];
  /** Runs before an agent is handed over: delay or throw here. */
  beforeOpen: { run: () => Promise<void> };
  state(): Promise<any>;
}

/** A Runtime whose history knows one session on another machine, so nothing local is read. */
async function world(body: (w: World) => Promise<void>): Promise<void> {
  const stateDir = await mkdtemp(join(tmpdir(), "cih-sessions-"));
  const store = new HistoryStore(stateDir);
  store.setMeta(`synced:${machine}`, '1');
  store.replaceProfile(machine, provider, [
    { id: sessionId, provider, title: "One", cwd: "/work", updatedAt: 1, pinned: false, projectKey: "dir:/work", projectName: "p", projectRank: 0, threadRank: null },
  ]);
  store.close();
  const agents: FakeAgent[] = [];
  const launches: OpenAgentRequest[] = [];
  const beforeOpen = { run: async () => {} };
  const server = await startRuntime({
    stateDir,
    home: stateDir,
    openAgent: async (request) => {
      launches.push(request);
      await beforeOpen.run();
      const agent = new FakeAgent();
      agents.push(agent);
      return { adapter: agent, id: request.session?.id ?? "new" };
    },
  });
  const client = await Client.open(server);
  try {
    await body({ client, server, agents, launches, beforeOpen, state: async () => (await client.request("session.open", { key })).state });
  } finally {
    client.close();
    await server.close();
    await rm(stateDir, { recursive: true, force: true });
  }
}

test('manual projects persist independently of history and support empty directories and rebind', async () => {
  const root = await mkdtemp(join(tmpdir(),'cih-project-'));
  const cwd = await mkdtemp(join(root,'empty-'));
  let store = new HistoryStore(root);
  try {
    const add = await projectRequest(store,'project.add',{cwd});
    const projectId = add.projectId;
    assert.equal((await projectRequest(store,'project.add',{cwd:cwd+'/' })).projectId, projectId);
    await projectRequest(store,'project.update',{projectId, name:'项目甲',pinned:true,collapsed:true});
    store.close(); store = new HistoryStore(root);
    const result = await projectRequest(store,'project.list',{});
    assert.equal(result.projects.length,1); assert.equal(result.projects[0]!.collapsed,true);
    await rm(cwd,{recursive:true});
    assert.equal((await projectRequest(store,'project.list',{})).projects[0]!.available,false);
    const edited = await projectRequest(store,'project.update',{projectId,cwd:root});
    assert.equal(edited.projects[0]!.workspaceId,workspaceId('local',root));
    assert.equal(edited.projects[0]!.name,'项目甲'); assert.equal(edited.projects[0]!.pinned,true);
    assert.equal((await projectRequest(store,'project.remove',{projectId})).projects.length,0);
    await assert.rejects(projectRequest(store,'project.add',{machine:'remote',cwd:root}));
  } finally { store.close(); await rm(root,{recursive:true,force:true}); }
});

test('registered project with no history resolves at first send; removal never deletes history',()=>
  world(async ({client,launches}) => {
    const cwd = await mkdtemp(join(tmpdir(),'cih-empty-'));
    try {
      const {projectId,projects} = await client.request('project.add',{cwd});
      const args = {machine:'local', provider:'pi', projectId,workspaceId:projects[0].workspaceId};
      await client.request('session.new',args);
      assert.equal(launches[0]?.cwd,cwd);
      await client.request('project.remove',{projectId});
      await assert.rejects(client.request('session.new',args));
      assert.equal((await client.request('history.list',{machine,cached:true})).sessions.length,1);
    } finally { await rm(cwd,{recursive:true,force:true}); }
  }));

test('workspace identity follows local Windows and remote POSIX path semantics', () => {
  assert.equal(workspaceId('local', 'C:/Work/Server/.'), workspaceId('local', 'c:\\work\\server\\'));
  assert.notEqual(workspaceId('box', '/work/App'), workspaceId('box', '/work/app'));
  assert.notEqual(workspaceId('box', '/work/App'), workspaceId('box', '/other/App'));
  assert.notEqual(workspaceId('box', '/work/App'), workspaceId('other', '/work/App'));
  assert.equal(workspaceId('box', 'unknown'), undefined);
});

test('workspace selection is passive, scoped, and resolved across providers at first send', () =>
  world(async ({ client, launches }) => {
    const id = workspaceId(machine, '/work');
    const listed = await client.request('history.list', { machine, cached: true });
    assert.equal(listed.sessions[0].workspaceId, id);
    assert.equal(listed.sessions[0].projectKey, listed.projects[0].key);
    assert.equal(JSON.stringify(listed).includes('/work'), false);
    const choice = { workspaceId: id };
    assert.equal((await client.request('workspace.agent', choice)).provider, 'codex');
    await client.request('workspace.agent', { ...choice, provider: 'pi' });
    assert.equal((await client.request('workspace.agent', choice)).provider, 'pi');
    assert.equal((await client.request('workspace.agent', { workspaceId: workspaceId('box', '/Work') })).provider, 'codex');
    await assert.rejects(client.request('session.new', { machine, provider: 'pi', workspaceId: id, cwd: '/other' }));
    await assert.rejects(client.request('session.new', { machine, provider: 'pi', workspaceId: workspaceId('box', '/gone') }));
    assert.equal(launches.length, 0);
    const result = await client.request('session.new', { machine, provider: 'pi', workspaceId: id });
    assert.equal(result.workspaceId, id);
    assert.equal(launches[0]?.cwd, '/work'); assert.equal(launches[0]?.provider, 'pi');
  }));

test("separate clients merge title and pin changes without replacing other rows", () =>
  world(async ({ client, server }) => {
    const second = await Client.open(server);
    try {
      await Promise.all([
        client.request("session.label", { machine, key, pinned: true }),
        second.request("session.label", { machine, key, title: "设计复审" }),
        second.request("session.label", { machine, key: `${key}-other`, title: "待办" }),
      ]);
      const { value } = await client.request("pref.get", { key: `sessionLabels:${machine}` });
      assert.deepEqual(value[key], { pinned: true, title: "设计复审" });
      assert.equal(value[`${key}-other`].title, "待办");
      await assert.rejects(client.request("session.label", { machine: "local", key, title: "错误机器" }));
    } finally { second.close(); }
  }));

test("opening a session in the middle of an answer never shows text twice", () =>
  world(async ({ client, server, agents }) => {
    await client.request("session.send", { ...target, text: "hi", clientId: "u1" });
    const agent = agents[0]!;
    agent.emit({ type: "turn-started" });
    const late = await Client.open(server);
    agent.emit({ type: "text-delta", itemId: "a1", delta: "one " });
    agent.emit({ type: "text-delta", itemId: "a1", delta: "two " });
    const { state } = await late.request("session.open", { key }); // before the batcher's 32 ms are over
    agent.emit({ type: "text-delta", itemId: "a1", delta: "three" });
    await wait();
    let text = state.items.find((item: any) => item.id === "a1").text;
    let rev = state.rev;
    for (const event of late.events.filter((entry) => entry.event === "session.patch" && entry.to > state.rev)) {
      assert.equal(event.from, rev, "patches follow the snapshot without a gap");
      rev = event.to;
      for (const op of event.ops) if (op.op === "append" && op.id === "a1") text += op.text;
    }
    assert.equal(text, "one two three");
    late.close();
  }));

test("a message is shown before its agent has started, and marked when that fails", () =>
  world(async ({ client, beforeOpen, agents, state }) => {
    let release!: () => void;
    beforeOpen.run = () => new Promise((resolve) => (release = resolve));
    const sending = client.request("session.send", { ...target, text: "first", clientId: "u1" });
    await wait();
    let now = await state();
    assert.equal(now.phase, "starting");
    assert.deepEqual(now.items.map((item: any) => [item.id, item.pending]), [["u1", true]]);
    release();
    await sending;
    now = await state();
    assert.equal(now.items[0].pending, false);
    agents[0]!.emit({ type: "closed" });

    beforeOpen.run = async () => {
      throw new Error("no such binary");
    };
    await assert.rejects(client.request("session.send", { ...target, text: "second", clientId: "u2" }), /no such binary/);
    now = await state();
    assert.equal(now.phase, "error");
    assert.equal(now.items.find((item: any) => item.id === "u2").failed, true);

    beforeOpen.run = async () => {};
    await client.request("session.send", { ...target, text: "second", clientId: "u2" }); // a retry with the same id is not a duplicate
    now = await state();
    assert.deepEqual(now.items.filter((item: any) => item.id === "u2").map((item: any) => [item.failed ?? false, item.pending]), [[false, false]]);
  }));

test("messages sent while a turn runs are queued, in order, and survive a crash of the agent", () =>
  world(async ({ client, agents, state }) => {
    await client.request("session.send", { ...target, text: "one" });
    agents[0]!.emit({ type: "turn-started" });
    assert.equal((await client.request("session.send", { ...target, text: "two", clientId: "q2" })).queued, true);
    await client.request("session.send", { ...target, text: "three", clientId: "q3" });
    agents[0]!.emit({ type: "closed" });
    let now = await state();
    assert.equal(now.phase, "error");
    assert.deepEqual(now.queue.map((entry: any) => entry.text), ["two", "three"]);

    await client.request("session.queue", { key, action: "resume" });
    await wait();
    assert.deepEqual(agents[1]!.calls.filter((call) => call.startsWith("send")), ["send two"]);
    agents[1]!.emit({ type: "turn-started" });
    agents[1]!.emit({ type: "turn-completed", outcome: "completed" });
    await wait();
    assert.deepEqual(agents[1]!.calls.filter((call) => call.startsWith("send")), ["send two", "send three"]);
    now = await state();
    assert.deepEqual(now.queue, []);
    assert.deepEqual(now.items.filter((item: any) => item.kind === "user").map((item: any) => item.text), ["one", "two", "three"]);
  }));

test("concurrent queue resumes reserve just one slot during reconnect", () =>
  world(async ({ client, agents, state, beforeOpen }) => {
    for (const text of ["one", "two", "three"]) await client.request("session.send", { ...target, text });
    agents[0]!.emit({ type: "closed" });
    let allow!: () => void;
    const gate = new Promise<void>(resolve => { allow = resolve; });
    beforeOpen.run = () => gate;
    try {
      await Promise.all([1, 2].map(() => client.request("session.queue", { key, action: "resume" })));
      assert.deepEqual((await state()).queue.map((e: any) => e.text), ["three"]);
    } finally { allow(); }
    await wait();
    assert.deepEqual(agents[1]!.sent.map(e => e.text), ["two"]);
  }));

test("expired and concurrent approvals never reach the adapter twice", () =>
  world(async ({ client, agents, state }) => {
    await client.request("session.send", { ...target, text: "one" });
    const agent = agents[0]!;
    const answer = () => client.request("session.answer", { ...target, requestId: "k1", answer: { choice: "accept" } });
    agent.emit({ type: "ask", ask: { id: "k1", kind: "approval" } });
    let count = 0;
    agent.answer = async () => { count++; await wait(); agent.emit({ type: "ask-resolved", id: "k1" }); };
    const results = await Promise.allSettled([answer(), answer()]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    agent.emit({ type: "ask", ask: { id: "k1", kind: "approval" } });
    agent.emit({ type: "turn-completed", outcome: "interrupted" });
    assert.deepEqual((await state()).asks, []);
    await assert.rejects(answer(), /失效/);
    assert.equal(count, 1);
  }));

test("a second message sent right after the first is queued, before the turn has even started", () =>
  world(async ({ client, agents }) => {
    await client.request("session.send", { ...target, text: "one" });
    assert.equal((await client.request("session.send", { ...target, text: "two" })).queued, true);
    assert.deepEqual(agents[0]!.calls.filter((call) => call.startsWith("send")), ["send one"]);
  }));

test("a queued message that can't be sent goes back to the front", () =>
  world(async ({ client, agents, state }) => {
    await client.request("session.send", { ...target, text: "one" });
    agents[0]!.emit({ type: "turn-started" });
    await client.request("session.send", { ...target, text: "two", clientId: "q2" });
    await client.request("session.send", { ...target, text: "three", clientId: "q3" });
    agents[0]!.failSend = "rejected";
    agents[0]!.emit({ type: "turn-completed", outcome: "completed" });
    await wait();
    const now = await state();
    assert.deepEqual(now.queue.map((entry: any) => entry.text), ["two", "three"]);
    assert.equal(now.items.some((item: any) => item.id === "q2"), false, "its row is withdrawn");
    assert.equal(now.phase, "error");
  }));

test('archiving active or queued sessions is rejected; late stops cannot cancel a later turn', () =>
  world(async ({ client, agents, state }) => {
    await client.request('session.send', { ...target, text:'first' });
    const agent = agents[0]!;
    agent.emit({ type:'turn-started' });
    const turnId = (await state()).turn.id;
    await assert.rejects(client.request('session.label', { machine, key, archived:true }));
    for (const id of ['a','b','c']) await client.request('session.send', { ...target, text:id, clientId:id });
    agent.emit({ type:'turn-completed', outcome:'interrupted' });
    await assert.rejects(client.request('session.label', { machine, key, archived:true }));
    for (const [action, queueId] of [['up','c'],['down','a'],['up','c'],['down','b'],['up','missing']]) {
      await client.request('session.queue',{key, action, queueId});
    }
    assert.deepEqual((await state()).queue.map((e:any) => e.id), ['c','a','b']);
    assert.equal(agent.sent.length, 1);
    await client.request('session.queue',{key,action:'resume'});
    agent.emit({ type:'turn-started' });
    await client.request('session.interrupt',{...target,turnId});
    assert.equal(agent.calls.includes('interrupt'),false);
    await client.request('session.interrupt',{...target,turnId:(await state()).turn.id});
    assert.equal(agent.calls.filter(c => c === 'interrupt').length,1);
  }));

test("stopping a turn doesn't start the queue, and nothing keeps spinning", () =>
  world(async ({ client, agents, state }) => {
    await client.request("session.send", { ...target, text: "one" });
    const agent = agents[0]!;
    agent.emit({ type: "turn-started" });
    agent.emit({ type: "tool-started", callId: "t1", name: "bash", args: { command: "sleep 9" } });
    agent.emit({ type: "ask", ask: { id: "k1", kind: "confirm", title: "ok?" } });
    await client.request("session.send", { ...target, text: "two" });
    agent.emit({ type: "turn-completed", outcome: "interrupted" });
    await wait();
    const now = await state();
    assert.equal(now.phase, "idle");
    assert.equal(now.items.find((item: any) => item.id === "t1").status, "cancelled");
    assert.deepEqual(now.asks, []);
    assert.equal(now.queue.length, 1);
    assert.equal(agent.sent.length, 1);
  }));

test("a failed turn keeps the agent; the next message uses it again", () =>
  world(async ({ client, agents, state }) => {
    await client.request("session.send", { ...target, text: "one" });
    agents[0]!.emit({ type: "turn-started" });
    agents[0]!.emit({ type: "turn-completed", outcome: "failed", error: "usage limit" });
    let now = await state();
    assert.equal(now.phase, "error");
    assert.equal(now.error.message, "usage limit");
    await client.request("session.send", { ...target, text: "two" });
    assert.equal(agents.length, 1);
    agents[0]!.emit({ type: "turn-started" });
    now = await state();
    assert.equal(now.phase, "working");
    assert.equal(now.error, null);
  }));

test("an automatic retry is a note in the timeline, not an error", () =>
  world(async ({ client, agents, state }) => {
    await client.request("session.send", { ...target, text: "one" });
    agents[0]!.emit({ type: "turn-started" });
    for (let i = 1; i <= 3; i++) agents[0]!.emit({ type: "retrying", turnId: "t", message: `try ${i}` });
    const now = await state();
    assert.equal(now.phase, "working");
    const notes = now.items.filter((item: any) => item.kind === "notice");
    assert.equal(notes.length, 1);
    assert.match(notes[0].text, /try 3/);
  }));

test("settings picked before or after the start are applied to every new agent", () =>
  world(async ({ client, agents, launches, state }) => {
    assert.equal((await client.request("session.control", { ...target, control: "set_permission_mode", payload: { mode: "read-only" } })).deferred, true);
    assert.equal(launches.length, 0, "picking a setting starts nothing");
    await client.request("session.send", { ...target, text: "one" });
    assert.deepEqual(agents[0]!.calls, ["permission read-only", "send one"]);
    await client.request("session.control", { ...target, control: "set_model", payload: { modelId: "m1" } });
    agents[0]!.emit({ type: "closed" });
    await client.request("session.send", { ...target, text: "two" });
    assert.deepEqual(agents[1]!.calls, ["model m1", "permission read-only", "send two"]);
    assert.deepEqual((await state()).settings, { model: "m1", thinking: "medium", permission: "read-only" });
  }));

test("a client with the session open gets its summary too, and it only becomes unread when nobody looks", () =>
  world(async ({ client, server, agents }) => {
    const other = await Client.open(server);
    await client.request("session.open", { key });
    await client.request("session.send", { ...target, text: "one" });
    agents[0]!.emit({ type: "turn-started" });
    for (let i = 0; i < 5; i++) agents[0]!.emit({ type: "tool-started", callId: `t${i}`, name: "bash", args: {} });
    agents[0]!.emit({ type: "turn-completed", outcome: "completed" });
    await wait();
    for (const side of [client, other]) {
      const summaries = side.events.filter((event) => event.event === "session.summary").map((event) => event.summary);
      assert.deepEqual(summaries.map((summary) => summary.phase), ["idle", "starting", "idle", "working", "idle"], "one per change, none for the tools");
      assert.equal(summaries.at(-1).unread, false);
    }
    await client.request("client.presence", { visible: false });
    await client.request("session.send", { ...target, text: "two" });
    agents[0]!.emit({ type: "turn-started" });
    agents[0]!.emit({ type: "turn-completed", outcome: "completed" });
    await wait();
    assert.equal(other.events.filter((event) => event.event === "session.summary").at(-1).summary.unread, true);
    await client.request("client.presence", { visible: true });
    await wait();
    assert.equal(other.events.filter((event) => event.event === "session.summary").at(-1).summary.unread, false);
    other.close();
  }));

test("a finished plan is offered until work goes on", () =>
  world(async ({ client, agents, state }) => {
    await client.request("session.send", { ...target, text: "plan it" });
    const agent = agents[0]!;
    agent.emit({ type: "turn-started" });
    agent.emit({ type: "plan-delta", itemId: "p1", delta: "# Pl" });
    agent.emit({ type: "item-completed", item: { type: "plan", id: "p1", text: "# Plan\n1. a" } });
    agent.emit({ type: "turn-completed", outcome: "completed" });
    let now = await state();
    assert.deepEqual(now.plan, { id: "p1" });
    assert.equal(now.items.find((item: any) => item.id === "p1").text, "# Plan\n1. a");
    await client.request("session.send", { ...target, text: "go" });
    agent.emit({ type: "turn-started" });
    now = await state();
    assert.equal(now.plan, null);
  }));

test("editing in place preserves queue order and reports a lost edit race", () =>
  world(async ({ client, state }) => {
    for (const text of ["one", "two", "three"]) await client.request("session.send", { ...target, text, clientId: text });
    const update = { key, action: "update", queueId: "two", text: "revised" };
    assert.equal((await client.request("session.queue", update)).updated, true);
    assert.deepEqual((await state()).queue.map((q: any) => q.text), ["revised", "three"]);
    await client.request("session.queue", { key, action: "remove", queueId: "two" });
    assert.equal((await client.request("session.queue", update)).updated, false);
  }));

test("deleting a queued message returns exactly what left the queue", () =>
  world(async ({ client, agents }) => {
    await client.request("session.send", { ...target, text: "one" });
    agents[0]!.emit({ type: "turn-started" });
    await client.request("session.send", { ...target, text: "two", clientId: "q2" });
    assert.equal((await client.request("session.queue", { key, action: "remove", queueId: "q2" })).removed.text, "two");
    assert.equal((await client.request("session.queue", { key, action: "remove", queueId: "q2" })).removed, null);
  }));

test("reading an untouched session leaves no trace, and models are remembered per machine", () =>
  world(async ({ client, state }) => {
    await state();
    assert.deepEqual((await client.request("state.list")).summaries, []);
    await client.request("session.connect", target);
    await wait();
    assert.deepEqual((await client.request("models.list", { machine, provider })).models, [{ id: "m1", name: "Model 1" }]);
    assert.deepEqual((await client.request("models.list", { provider })).models, []);
  }));

test("a remote attachment is copied in chunks every machine accepts, and arrives unchanged", async () => {
  const dir = await mkdtemp(join(tmpdir(), "cih-attach-"));
  try {
    const bytes = Buffer.from(Array.from({ length: 300_001 }, (_, i) => (i * 31) % 251));
    const path = join(dir, "shot.PNG");
    await writeFile(path, bytes);
    const remote = Buffer.alloc(bytes.length);
    let running = 0;
    let most = 0;
    const conn = {
      request: async (_op: string, params: any): Promise<any> => {
        most = Math.max(most, ++running);
        const [, , , name, offset, data] = params.argv;
        assert.ok(data.length <= 96_000);
        await wait(5);
        Buffer.from(data, "base64").copy(remote, Number(offset));
        running--;
        return { code: 0, stdout: Buffer.from(`/home/me/${name}\n`).toString("base64") };
      },
    } as any;
    assert.match((await stageRemoteAttachment(conn, machine, { path }))!, /^\/home\/me\/[\w-]+\.png$/);
    assert.ok(remote.equals(bytes));
    assert.ok(most > 1 && most <= 4);
    const failing = { request: async () => ({ code: 1, stderr: Buffer.from("OSError: disk full").toString("base64") }) } as any;
    await assert.rejects(stageRemoteAttachment(failing, machine, { path }), /disk full/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
