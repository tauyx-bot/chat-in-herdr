import assert from "node:assert/strict";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { PROTOCOL_VERSION } from "../../packages/protocol/src/index.js";
import { EventBatcher } from "../../packages/runtime/src/event-batcher.js";
import { startRuntime } from "../../packages/runtime/src/server.js";

const message = (id: string, text: string): string =>
  JSON.stringify({ type: "response_item", payload: { type: "message", id, role: "user", content: [{ type: "input_text", text }] } }) + "\n";

async function tcpClient(port: number, token: string) {
  const socket = connect(port, "127.0.0.1");
  socket.setEncoding("utf8");
  const received: any[] = [];
  let waiting: Array<() => void> = [];
  let ended = false;
  let buffer = "";
  const wake = (): void => waiting.splice(0).forEach((resolve) => resolve());
  socket.on("data", (chunk) => {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop()!;
    for (const line of lines) received.push(JSON.parse(line));
    wake();
  });
  socket.on("close", () => {
    ended = true;
    wake();
  });
  socket.on("error", () => {});
  const next = async (match: (m: any) => boolean): Promise<any> => {
    for (;;) {
      const found = received.find(match);
      if (found) return found;
      if (ended) return null;
      await new Promise<void>((resolve) => waiting.push(resolve));
    }
  };
  socket.write(JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, token }) + "\n");
  const welcome = await next((m) => m.t === "welcome");
  let seq = 0;
  return {
    welcome,
    socket,
    request: async (op: string, extra: Record<string, unknown> = {}) => {
      const id = `r${++seq}`;
      socket.write(JSON.stringify({ t: "req", id, op, ...extra }) + "\n");
      const res = await next((m) => m.t === "res" && m.id === id);
      assert.ok(res?.ok, res?.error?.message);
      return res.data;
    },
  };
}

test("the TCP link authenticates, answers a burst, and revalidates previews by revision", async () => {
  const home = await mkdtemp(join(tmpdir(), "cip-home-"));
  const stateDir = await mkdtemp(join(tmpdir(), "cip-state-"));
  const rollout = join(home, "rollout.jsonl");
  await writeFile(rollout, message("u1", "第一条"));
  await mkdir(join(home, ".codex"), { recursive: true });
  const db = new DatabaseSync(join(home, ".codex", "state_5.sqlite"));
  db.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, updated_at INTEGER, rollout_path TEXT)");
  db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?)").run("t1", "One", 1, rollout);
  db.close();
  const runtime = await startRuntime({ stateDir, home, idleMs: 60_000 });
  try {
    const port = runtime.record.tcpPort;
    assert.ok(port > 0);
    assert.equal((await tcpClient(port, "wrong")).welcome, null);

    const client = await tcpClient(port, runtime.record.token);
    assert.equal(client.welcome.t, "welcome");
    const pings = await Promise.all(Array.from({ length: 200 }, () => client.request("ping")));
    assert.equal(pings.length, 200);

    await client.request("history.list");
    const open = { machine: "local", provider: "codex", sessionId: "t1" };
    const first = await client.request("preview.get", open);
    assert.equal(first.items[0].text, "第一条");
    const again = await client.request("preview.get", { ...open, rev: first.rev });
    assert.equal(again.unchanged, true);
    assert.equal("items" in again, false);

    await appendFile(rollout, message("u2", "第二条"));
    const changed = await client.request("preview.get", { ...open, rev: first.rev });
    assert.notEqual(changed.rev, first.rev);
    assert.deepEqual(changed.items.map((item: any) => item.text), ["第一条", "第二条"]);

    client.socket.destroy();
    for (let i = 0; i < 50 && runtime.clientCount() > 0; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(runtime.clientCount(), 0);
  } finally {
    await runtime.close();
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await rm(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("streamed deltas are merged per item without reordering other events", async () => {
  const sent: any[] = [];
  const batcher = new EventBatcher((m) => sent.push(m), 10);
  const delta = (itemId: string, text: string) => batcher.push({ event: "session.delta", key: "k", itemId, delta: text });
  delta("a", "1");
  delta("a", "2");
  delta("b", "3");
  assert.equal(sent.length, 0);
  batcher.push({ event: "session.item", key: "k" });
  delta("b", "4");
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(sent.map((m) => m.delta ?? m.event), ["12", "3", "session.item", "4"]);
});
