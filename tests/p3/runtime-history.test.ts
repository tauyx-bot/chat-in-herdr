import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { LineSocket } from "../line-socket.js";
import { PROTOCOL_VERSION } from "../../packages/protocol/src/index.js";
import { startRuntime } from "../../packages/runtime/src/server.js";

async function removeDir(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function client(port: number, token: string) {
  const ws = new LineSocket(port);
  const queue: any[] = [];
  const waiters: Array<{ predicate: (m: any) => boolean; resolve: (m: any) => void }> = [];
  ws.on("message", (data) => {
    const msg = JSON.parse(String(data));
    const index = waiters.findIndex((waiter) => waiter.predicate(msg));
    if (index >= 0) waiters.splice(index, 1)[0]!.resolve(msg);
    else queue.push(msg);
  });
  const next = (predicate: (m: any) => boolean): Promise<any> => {
    const index = queue.findIndex(predicate);
    if (index >= 0) return Promise.resolve(queue.splice(index, 1)[0]);
    return new Promise((resolve) => waiters.push({ predicate, resolve }));
  };
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  ws.send(JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, token, client: "test" }));
  await next((m) => m.t === "welcome");
  let seq = 0;
  return {
    request: async (op: string, extra: Record<string, unknown> = {}) => {
      const id = `r${++seq}`;
      ws.send(JSON.stringify({ t: "req", id, op, ...extra }));
      const response = await next((m) => m.t === "res" && m.id === id);
      if (!response.ok) throw new Error(response.error.message);
      return response.data;
    },
    close: () =>
      new Promise<void>((resolve) => {
        ws.once("close", () => resolve());
        ws.close();
      }),
  };
}

test("runtime history API returns project metadata without paths and persists drafts", async () => {
  const home = await mkdtemp(join(tmpdir(), "cip-home-"));
  const stateDir = await mkdtemp(join(tmpdir(), "cip-state-"));
  let runtime: Awaited<ReturnType<typeof startRuntime>> | null = null;
  let connection: Awaited<ReturnType<typeof client>> | null = null;
  try {
    await mkdir(join(home, ".codex"), { recursive: true });
    const rollout = join(home, "rollout.jsonl");
    await writeFile(
      rollout,
      [
        JSON.stringify({ type: "response_item", payload: { type: "message", id: "u1", role: "user", content: [{ type: "input_text", text: "预览问题" }] } }),
        JSON.stringify({ type: "response_item", payload: { type: "message", id: "a1", role: "assistant", content: [{ type: "output_text", text: "预览回答" }] } }),
      ].join("\n") + "\n",
      "utf8",
    );
    const db = new DatabaseSync(join(home, ".codex", "state_5.sqlite"));
    db.exec(`
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, title TEXT, name TEXT, cwd TEXT, updated_at INTEGER,
        updated_at_ms INTEGER, rollout_path TEXT, archived INTEGER, is_pinned INTEGER,
        first_user_message TEXT, preview TEXT
      );
    `);
    const insert = db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    insert.run("t1", "One", null, "C:\\secret\\alpha", 1000, 1000_000, rollout, 0, 0, null, null);
    insert.run("t2", "Two", null, "C:\\secret\\beta", 2000, 2000_000, "C:\\secret\\roll2.jsonl", 0, 0, null, null);
    db.close();

    runtime = await startRuntime({ stateDir, home, idleMs: 60_000 });
    connection = await client(runtime.record.tcpPort, runtime.record.token);
    const listed = await connection.request("history.list");
    assert.equal(listed.available, true);
    assert.equal(listed.sessions.length, 2);
    assert.equal(listed.projects.length, 1);
    assert.equal(listed.projects[0].name, "最近");
    assert.equal(JSON.stringify(listed.projects).includes("secret"), false);
    for (const session of listed.sessions) {
      assert.equal("cwd" in session, false);
      assert.equal("path" in session, false);
      assert.equal(JSON.stringify(session).includes("C:\\\\secret"), false);
    }
    const preview = await connection.request("preview.get", { machine: "local", provider: "codex", sessionId: "t1" });
    assert.equal(preview.items.length, 2);
    assert.equal(preview.items[0].text, "预览问题");
    assert.equal("cwd" in preview.session, false);
    await connection.request("draft.set", { key: "local:codex:t1", text: "draft" });
    assert.equal((await connection.request("draft.get", { key: "local:codex:t1" })).text, "draft");
    await connection.request("pref.set", { key: "pins", value: { t1: true } });
    assert.deepEqual((await connection.request("pref.get", { key: "pins" })).value, { t1: true });
    const refreshed = await connection.request("history.refresh");
    assert.equal(refreshed.counts.codex, 2);
    await connection.close();
    connection = null;
    await runtime.close();
    runtime = null;
  } finally {
    await connection?.close();
    await runtime?.close();
    await removeDir(home);
    await removeDir(stateDir);
  }
});
