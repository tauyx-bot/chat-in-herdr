import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  readCodexHistory,
  readCursorHistory,
  readPiHistory,
  readSessionPreview,
  previewCodexAll,
  type HistorySession,
} from "../../packages/history/src/index.js";

async function removeDir(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

test("Codex rollout preview maps user, assistant, thinking and tool records", async () => {
  const home = await mkdtemp(join(tmpdir(), "cip-preview-"));
  try {
    const rollout = join(home, "rollout.jsonl");
    const records = [
      { type: "response_item", payload: { type: "message", id: "u1", role: "user", content: [{ type: "input_text", text: "请检查项目" }] } },
      { type: "response_item", payload: { type: "reasoning", id: "r1", summary: [{ type: "text", text: "先看结构" }] } },
      { type: "response_item", payload: { type: "message", id: "a1", role: "assistant", content: [{ type: "output_text", text: "有三个模块" }] } },
      { type: "response_item", payload: { type: "function_call", call_id: "f1", name: "shell", arguments: '{"cmd":"dir"}' } },
    ];
    await writeFile(rollout, records.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
    await mkdir(join(home, ".codex"), { recursive: true });
    const db = new DatabaseSync(join(home, ".codex", "state_5.sqlite"));
    db.exec(`CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT, name TEXT, cwd TEXT, updated_at INTEGER, updated_at_ms INTEGER, rollout_path TEXT, archived INTEGER, is_pinned INTEGER, first_user_message TEXT, preview TEXT);`);
    db.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run("t1", "Preview", null, "/work/app", 1, 1000, rollout, 0, 0, null, null);
    db.close();
    const session = readCodexHistory(home)[0]!;
    const items = readSessionPreview(session);
    assert.deepEqual(items.map((item) => item.kind), ["user", "thinking", "assistant", "tool"]);
    assert.equal(items[0]!.text, "请检查项目");
    assert.equal(items[3]!.name, "shell");
  } finally {
    await removeDir(home);
  }
});

test("Pi JSONL preview maps text, thinking and tool blocks", async () => {
  const home = await mkdtemp(join(tmpdir(), "cip-preview-"));
  try {
    const root = join(home, ".pi", "agent", "sessions", "x");
    await mkdir(root, { recursive: true });
    const path = join(root, "s1.jsonl");
    const lines = [
      { type: "session", id: "s1", cwd: "/work/proj" },
      { type: "message", message: { role: "user", content: [{ type: "text", text: "hello" }] } },
      { type: "message", message: { role: "assistant", content: [{ type: "thinking", thinking: "plan" }, { type: "text", text: "world" }, { type: "toolCall", name: "read", arguments: { path: "a" } }] } },
    ];
    await writeFile(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
    const session = readPiHistory(home)[0]!;
    assert.equal(session.id, "s1");
    const items = readSessionPreview(session);
    assert.deepEqual(items.map((item) => item.kind), ["user", "thinking", "assistant", "tool"]);
    assert.equal(items[1]!.text, "plan");
    assert.equal(items[2]!.text, "world");
  } finally {
    await removeDir(home);
  }
});

test("Cursor store.db preview reads JSON message blobs and skips opaque records", async () => {
  const home = await mkdtemp(join(tmpdir(), "cip-preview-"));
  try {
    const dir = join(home, ".cursor", "acp-sessions", "c1");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "meta.json"), JSON.stringify({ cwd: "/work/cur", title: "Cursor" }), "utf8");
    const db = new DatabaseSync(join(dir, "store.db"));
    db.exec("CREATE TABLE blobs (id TEXT PRIMARY KEY, data BLOB); CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);");
    const insert = db.prepare("INSERT INTO blobs (id, data) VALUES (?, ?)");
    insert.run("m1", Buffer.from(JSON.stringify({ role: "user", content: "hi" })));
    insert.run("m2", Buffer.from([0x0a, 0x02, 0x68, 0x69]));
    insert.run("m3", Buffer.from(JSON.stringify({ role: "assistant", content: [{ type: "text", text: "hello" }] })));
    db.close();
    const session: HistorySession = readCursorHistory(home)[0]!;
    const items = readSessionPreview(session, 120, home);
    assert.deepEqual(items.map((item) => item.kind), ["user", "assistant"]);
    assert.equal(items[1]!.text, "hello");
  } finally {
    await removeDir(home);
  }
});

test("Codex preview keeps every item for paging and tags tool categories", async () => {
  const home = await mkdtemp(join(tmpdir(), "cip-preview-"));
  try {
    const rollout = join(home, "rollout.jsonl");
    const records = [
      { timestamp: "2026-12-25T01:00:00Z", type: "response_item", payload: { type: "message", id: "u1", role: "user", content: [{ type: "input_text", text: "one" }] } },
      { timestamp: "2026-12-25T01:00:01Z", type: "response_item", payload: { type: "function_call", call_id: "f1", name: "shell", arguments: '{"command":"ls"}' } },
      { timestamp: "2026-12-25T01:00:02Z", type: "response_item", payload: { type: "message", id: "a1", role: "assistant", content: [{ type: "output_text", text: "two" }] } },
      { timestamp: "2026-12-25T01:00:03Z", type: "response_item", payload: { type: "message", id: "u2", role: "user", content: [{ type: "input_text", text: "three" }] } },
      { timestamp: "2026-12-25T01:00:04Z", type: "response_item", payload: { type: "message", id: "a2", role: "assistant", content: [{ type: "output_text", text: "four" }] } },
    ];
    await writeFile(rollout, records.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
    const session = {
      id: "t1",
      provider: "codex",
      title: "Preview",
      cwd: null,
      updatedAt: 0,
      pinned: false,
      projectKey: "",
      projectName: "",
      projectRank: 0,
      threadRank: null,
      path: rollout,
    } as HistorySession;
    const all = previewCodexAll(session);
    assert.equal(all.length, 5);
    assert.equal(readSessionPreview(session, 2).length, 2);
    assert.equal(all[1]!.category, "command");
    assert.equal(all[1]!.detail, "ls");
    assert.equal(typeof all[0]!.time, "number");
  } finally {
    await removeDir(home);
  }
});
