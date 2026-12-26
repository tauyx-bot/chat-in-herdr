import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { previewCursor } from "../../packages/history/src/preview.js";
import { readInlineImage } from '../../packages/history/src/inline-images.js';
import { parseCatalog } from "../../packages/runtime/src/catalog.js";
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

test('local image history uses references, preserves image-only rows and never follows links', async () => {
  const home = await mkdtemp(join(tmpdir(), 'cih-inline-'));
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  try {
    for (const provider of ['codex','pi'] as const) {
      const path = join(home, `${provider}.jsonl`);
      const session: HistorySession = { id:provider, provider, path, title:'mock', cwd:null, updatedAt:0, pinned:false, projectKey:'p',projectName:'p',projectRank:0,threadRank:null };
      const image = provider === 'pi' ? { type:'image', data:png, mimeType:'image/png' } : { type:'input_image', image_url:`data:image/png;base64,${png}` };
      const code = '```ts\n' + 'const value = "测试";\n'.repeat(1000) + '// end\n```';
      const messages = [
        {role:'user', content:[image]},
        {role:'user', content:[image,{type:'text',text:'比较'},image,{type:'input_image',image_url:'https://example.invalid/secret.png'}]},
        {role:'assistant',content:[{type:'text',text:code}]},
      ];
      await writeFile(path, messages.map(m => JSON.stringify(provider === 'pi' ? {type:'message',message:m} : {type:'response_item',payload:{type:'message', ...m}})).join('\n'));
      const rows = readSessionPreview(session, 120, home);
      assert.equal(rows.length,3); assert.equal(rows[0]?.images,1);
      assert.equal(rows[1]?.images,3); assert.equal(rows[1]?.text,'比较'); assert.equal(rows[1]?.imageRefs?.[2],null);
      assert.equal(readInlineImage(rows[0]!.imageRefs![0]!)?.bytes.toString('base64'),png);
      assert.doesNotMatch(JSON.stringify(rows),/iVBOR|secret\.png/);
      assert.equal(rows[2]?.text,code);
    }
  } finally { await removeDir(home); }
});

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

test("Cursor CLI pages the right database and only shows user queries", async () => {
  const home = await mkdtemp(join(tmpdir(), "cursor-chat-"));
  try {
    const dir = join(home, ".cursor", "chats", "workspace", "session");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "meta.json"), JSON.stringify({ cwd: home, title: "CLI" }));
    const db = new DatabaseSync(join(dir, "store.db"));
    db.exec("CREATE TABLE blobs (data BLOB)");
    const insert = db.prepare("INSERT INTO blobs VALUES (?)");
    for (const [role, content] of [["user", "<user_info>context"], ["user", "<timestamp>now</timestamp><user_query>hello</user_query>"], ["assistant", "world"]]) {
      insert.run(Buffer.from(JSON.stringify({ role, content })));
    }
    db.close();
    const session = readCursorHistory(home)[0]!;
    const last = previewCursor(session, 1, home);
    assert.equal(last[0]?.text, "world");
    assert.deepEqual(previewCursor(session, 10, home, last[0]!.id).map(x => x.text), ["hello"]);
  } finally { await removeDir(home); }
});

test("Cursor history keeps thoughts and tools apart from answers, and pages without gaps", async () => {
  const home = await mkdtemp(join(tmpdir(), "cursor-steps-"));
  try {
    const dir = join(home, ".cursor", "chats", "workspace", "session");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "meta.json"), JSON.stringify({ cwd: home, title: "CLI" }));
    const db = new DatabaseSync(join(dir, "store.db"));
    db.exec("CREATE TABLE blobs (data BLOB)");
    const insert = db.prepare("INSERT INTO blobs VALUES (?)");
    const call = (toolCallId: string, toolName: string, args: object) => ({ type: "tool-call", toolCallId, toolName, args });
    const result = (toolCallId: string, toolName: string, text: string) => ({ role: "tool", content: [{ type: "tool-result", toolCallId, toolName, result: text }] });
    for (const row of [
      { role: "user", content: [{ type: "text", text: "<user_query>\nfix it\n</user_query>" }] },
      { role: "assistant", content: [{ type: "reasoning", text: "let me look" }, { type: "text", text: "先看看" }, call("toolu_1", "Shell", { command: "npm test" }), call("toolu_2", "Read", { path: "a.txt" })] },
      result("toolu_1", "Shell", "Exit code: 1\n\nboom"),
      result("toolu_2", "Read", "Exit code: 3 is only text here"),
      { role: "assistant", content: [{ type: "text", text: "好了" }] },
    ]) insert.run(Buffer.from(JSON.stringify(row)));
    db.close();
    const session = readCursorHistory(home)[0]!;
    const all = previewCursor(session, 50, home);
    assert.deepEqual(all.map((item) => item.kind), ["user", "thinking", "assistant", "tool", "tool", "assistant"]);
    assert.deepEqual([all[3]!.id, all[3]!.category, all[3]!.detail, all[3]!.text, all[3]!.status, all[3]!.exitCode], ["toolu_1", "command", "npm test", "npm test", "error", 1]);
    assert.deepEqual([all[4]!.status, all[4]!.output], ["completed", "Exit code: 3 is only text here"]);
    const paged: string[] = [];
    for (let before = ""; ; before = paged[0]!) {
      const page = previewCursor(session, 1, home, before);
      if (!page.length) break;
      paged.unshift(page[0]!.id);
    }
    assert.deepEqual(paged, all.map((item) => item.id));
  } finally { await removeDir(home); }
});

test("offline catalogs expose model metadata only", () => {
  assert.deepEqual(parseCatalog("cursor", "Available models\nauto - Auto (default)\n"), [{id: "auto", name: "Auto (default)"}]);
  assert.deepEqual(parseCatalog("pi", {providers: {local: {apiKey: "secret", models: [{id: "ds"}]}}}), [{id: "ds", name: "ds", provider: "local"}]);
  assert.deepEqual(parseCatalog("codex", {models: [{slug: "c", supported_reasoning_levels: [{effort: "high"}]}]})[0]?.reasoning, ["high"]);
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


test("Codex preview merges tool output, exit code, duration and apply_patch changes", async () => {
  const home = await mkdtemp(join(tmpdir(), "cip-preview-"));
  try {
    const rollout = join(home, "rollout.jsonl");
    const records = [
      { timestamp: "2026-12-25T01:00:00.000Z", type: "response_item", payload: { type: "message", id: "u1", role: "user", content: [{ type: "input_text", text: "run" }] } },
      { timestamp: "2026-12-25T01:00:00.500Z", type: "event_msg", payload: { type: "task_started" } },
      { timestamp: "2026-12-25T01:00:01.000Z", type: "response_item", payload: { type: "function_call", call_id: "f1", name: "shell", arguments: '{"command":"false"}' } },
      { timestamp: "2026-12-25T01:00:03.500Z", type: "response_item", payload: { type: "function_call_output", call_id: "f1", output: "Process exited with code 2\nOutput:\nboom" } },
      { timestamp: "2026-12-25T01:00:04.000Z", type: "response_item", payload: { type: "custom_tool_call", call_id: "p1", name: "apply_patch", input: "*** Begin Patch\n*** Update File: src/a.ts\n@@\n-old\n+new\n*** End Patch" } },
      { timestamp: "2026-12-25T01:00:05.000Z", type: "response_item", payload: { type: "message", id: "a1", role: "assistant", content: [{ type: "output_text", text: "done" }] } },
      { timestamp: "2026-12-25T01:00:08.000Z", type: "event_msg", payload: { type: "task_complete", duration_ms: 7500 } },
    ];
    await writeFile(rollout, records.map((r) => JSON.stringify(r)).join("\n") + "\n", "utf8");
    const session = {
      id: "t1", provider: "codex", title: "Preview", cwd: null, updatedAt: 0, pinned: false,
      projectKey: "", projectName: "", projectRank: 0, threadRank: null, path: rollout,
    } as HistorySession;
    const all = previewCodexAll(session);
    const tool = all.find((item) => item.id === "f1")!;
    assert.equal(tool.status, "error");
    assert.equal(tool.exitCode, 2);
    assert.equal(tool.durationMs, 2500);
    assert.match(tool.output ?? "", /boom/);
    const patch = all.find((item) => item.id === "p1")!;
    assert.equal(patch.category, "edit");
    assert.equal(patch.changes?.[0]?.path, "src/a.ts");
    assert.match(patch.changes?.[0]?.diff ?? "", /-old/);
    assert.ok(all.every((item) => item.turnMs === 7500));
  } finally {
    await removeDir(home);
  }
});

test("Pi preview merges tool results and derives turn duration", async () => {
  const home = await mkdtemp(join(tmpdir(), "cip-preview-"));
  try {
    const root = join(home, ".pi", "agent", "sessions", "x");
    await mkdir(root, { recursive: true });
    const path = join(root, "s2.jsonl");
    const lines = [
      { type: "session", id: "s2", cwd: "/work/proj" },
      { timestamp: "2026-12-25T01:00:00.000Z", type: "message", message: { role: "user", content: [{ type: "text", text: "go" }] } },
      { timestamp: "2026-12-25T01:00:01.000Z", type: "message", message: { role: "assistant", content: [{ type: "toolCall", id: "tc1", name: "bash", arguments: { command: "ls" } }] } },
      { timestamp: "2026-12-25T01:00:03.000Z", type: "message", message: { role: "toolResult", toolCallId: "tc1", toolName: "bash", content: [{ type: "text", text: "a.txt" }], isError: false } },
      { timestamp: "2026-12-25T01:00:05.000Z", type: "message", message: { role: "assistant", content: [{ type: "text", text: "ok" }] } },
    ];
    await writeFile(path, lines.map((l) => JSON.stringify(l)).join("\n") + "\n", "utf8");
    const session = readPiHistory(home)[0]!;
    const items = readSessionPreview(session);
    const tool = items.find((item) => item.id === "tc1")!;
    assert.equal(tool.output, "a.txt");
    assert.equal(tool.durationMs, 2000);
    assert.equal(tool.category, "command");
    assert.ok(items.every((item) => item.turnMs === 5000));
  } finally {
    await removeDir(home);
  }
});


test("Codex preview windows page older items by file byte offset without gaps", async () => {
  const home = await mkdtemp(join(tmpdir(), "cip-preview-"));
  try {
    const rollout = join(home, "rollout.jsonl");
    const lines = [];
    for (let i = 1; i <= 120; i++) {
      lines.push(JSON.stringify({
        timestamp: new Date(1700000000000 + i * 1000).toISOString(),
        type: "response_item",
        payload: { type: "message", id: `w${i}`, role: i % 2 ? "user" : "assistant", content: [{ type: "output_text", text: `消息内容 ${i} ${"x".repeat(60)}` }] },
      }));
    }
    await writeFile(rollout, lines.join("\n") + "\n", "utf8");
    const session = {
      id: "t1", provider: "codex", title: "Window", cwd: null, updatedAt: 0, pinned: false,
      projectKey: "", projectName: "", projectRank: 0, threadRank: null, path: rollout,
    } as HistorySession;
    const mod = await import("../../packages/history/src/preview.js");
    const seen: string[] = [];
    let window = mod.previewCodexWindow(session, 700, Number.MAX_SAFE_INTEGER, "");
    seen.unshift(...window.items.map((item: any) => item.id));
    let guard = 0;
    while (window.start > 0 && guard++ < 200) {
      const previousStart = window.start;
      window = mod.previewCodexWindow(session, 700, previousStart, `${previousStart}:`);
      seen.unshift(...window.items.map((item: any) => item.id));
      assert.ok(window.start < previousStart, "cursor moves toward the file start");
    }
    assert.equal(window.start, 0);
    assert.equal(seen.length, 120);
    assert.equal(new Set(seen).size, 120);
    assert.equal(seen[0], "w1");
    assert.equal(seen[seen.length - 1], "w120");
  } finally {
    await removeDir(home);
  }
});

