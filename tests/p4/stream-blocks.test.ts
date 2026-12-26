import assert from "node:assert/strict";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

type Block = { type: "prose"; text: string } | { type: "code"; lang: string; code: string; index: number };

async function loadSplit(): Promise<(text: string) => Block[]> {
  const url = pathToFileURL(resolve("mods/chat-in-herdr/render/stream-blocks.js")).href;
  const mod = (await import(url)) as { splitBlocks: (text: string) => Block[] };
  return mod.splitBlocks;
}

async function loadMod(file: string): Promise<any> {
  return import(pathToFileURL(resolve("mods/chat-in-herdr", file)).href);
}

test("a streamed text split step by step equals the text split at once", async () => {
  const { splitBlocks, growBlocks } = await loadMod("render/stream-blocks.js");
  const items = Array.from({ length: 95 }, (_, i) => `${i + 1}. item ${i}`).join("\n");
  const sample = [
    "Intro\nsecond line", "- a\n\n  more of a\n\n- b\n- c", "> quote\n\nafter", "$$\nx = 1\n\ny = 2\n$$", "\\[\na\n\nb\n\\]",
    "| a | b |\n| --- | --- |\n| 1 | 2 |", "```ts\nconst a = 1;\n\nconst b = 2;\n```", items, "~~~\nopen\n~~~\n\n    indented", "end",
  ].join("\n\n");
  let known: any = null;
  for (let i = 0; i <= sample.length; i += 1 + (i % 3)) {
    const text = sample.slice(0, i);
    known = { text, blocks: growBlocks(known, text) };
    assert.deepEqual(known.blocks, splitBlocks(text), `at ${i}`);
  }
  const blocks = splitBlocks(sample);
  const texts = blocks.map((block: any) => block.text ?? block.code);
  assert.ok(texts.includes("- a\n\n  more of a"), "an item keeps its indented paragraph");
  assert.ok(texts.includes("$$\nx = 1\n\ny = 2\n$$"), "a formula keeps its blank line");
  assert.ok(texts.includes("\\[\na\n\nb\n\\]"));
  assert.ok(texts.includes("const a = 1;\n\nconst b = 2;"));
  assert.equal(blocks.filter((block: any) => block.tight).length, 2, "a long list is cut between items");
  assert.ok(blocks.every((block: any) => (block.text ?? "").split("\n").length <= 41));
  // The blocks that are finished are the same objects, so nothing about them is worked out again.
  const grown = growBlocks({ text: sample, blocks }, sample + " more");
  assert.equal(grown[0], blocks[0]);
  assert.equal(grown.at(-1).text, "end more");
});

test("history and live items merge into one timeline without doubles", async () => {
  const { mergeTimeline, joinPages } = await loadMod("store.js");
  const T0 = Date.parse("2026-12-26T10:00:00Z");
  const at = (minutes: number) => T0 + minutes * 60_000;
  const ids = (list: any[]) => list.map((item) => item.id);
  const base = [
    { id: "h1", kind: "user", text: "continue", time: at(0) },
    { id: "h2", kind: "assistant", text: "Done.", time: at(1) },
    { id: "h3", kind: "user", text: "<env>info</env>", time: at(10) },
    { id: "h4", kind: "user", text: "continue", time: at(10) },
    { id: "call1", kind: "tool", text: "{}", time: at(11) },
    { id: "h5", kind: "assistant", text: "All good.\n\nBye", time: at(14) },
  ];
  const live = [
    { id: "u1", kind: "user", text: "continue", time: at(10) },
    { id: "n1", kind: "notice", text: "retrying", time: at(10.5) },
    { id: "call1", kind: "tool", text: "ls", status: "done", time: at(11) },
    { id: "a1", kind: "assistant", text: "All good.\nBye", time: at(12) },
    { id: "u2", kind: "user", text: "next", time: at(20), pending: true },
  ];
  const merged = mergeTimeline(base, live);
  assert.deepEqual(ids(merged), ["h1", "h2", "h3", "u1", "n1", "call1", "a1", "u2"]);
  assert.equal(merged[5].status, "done", "the live copy wins");
  assert.deepEqual(ids(mergeTimeline(base, [])), ids(base));
  assert.deepEqual(ids(mergeTimeline([], live)), ids(live));

  // The session went on in a terminal: what was live before stays before.
  const later = [...base, { id: "h6", kind: "user", text: "from the terminal", time: at(60) }];
  assert.deepEqual(ids(mergeTimeline(later, live)).slice(-2), ["u2", "h6"]);
  // Live items older than the page that was read stay in front of it.
  assert.deepEqual(ids(mergeTimeline(base.slice(5), live)), ["u1", "n1", "call1", "a1", "u2"]);

  const long = "word ".repeat(4000);
  const cut = [{ id: "h", kind: "assistant", text: long.slice(0, 16_000) + "…", time: at(1) }];
  assert.deepEqual(ids(mergeTimeline(cut, [{ id: "a", kind: "assistant", text: long, time: at(1) }])), ["a"]);
  const picture = [{ id: "h", kind: "user", text: "<image name=x>\nlook at this", time: at(1) }];
  assert.deepEqual(ids(mergeTimeline(picture, [{ id: "u", kind: "user", text: "look at this", images: 1, time: at(1) }])), ["u"]);

  const older = [{ id: "p1" }, { id: "p2" }, ...base];
  assert.deepEqual(ids(joinPages(older, base)), ids(older));
  assert.deepEqual(ids(joinPages(older, [{ id: "other" }])), ["other"]);
});

test("diff lines carry the file's own line numbers", async () => {
  const { diffLines, diffStat } = await loadMod("render/diff.js");
  const diff = "--- a/x\n+++ b/x\n@@ -10,3 +20,3 @@ fn\n same\n-old\n+new\n--- not a header\n\\ No newline";
  assert.deepEqual(diffLines(diff).map((line: any) => line.no), [null, null, null, 20, 11, 21, 12, null]);
  assert.deepEqual(diffStat(diff), { added: 1, removed: 2 });
  assert.deepEqual(diffLines("+a\n+b", "add").map((line: any) => line.no), [1, 2]);
  assert.deepEqual(diffLines("@@\n-a\n+b").map((line: any) => line.no), [null, null, null]);
});

test("stream block splitting keeps code fences, lists, tables and formulas intact at every prefix", async () => {
  const splitBlocks = await loadSplit();
  const sample = [
    "第一段说明。",
    "",
    "- 列表一",
    "- 列表二",
    "",
    "| 列 | 值 |",
    "| --- | --- |",
    "| a | 1 |",
    "",
    "$$",
    "x = 1",
    "$$",
    "",
    "```ts",
    "const a = 1;",
    "const b = 2;",
    "```",
    "",
    "结尾段落。",
  ].join("\n");
  for (let i = 0; i <= sample.length; i++) {
    const blocks = splitBlocks(sample.slice(0, i));
    assert.ok(Array.isArray(blocks));
    for (const block of blocks) {
      if (block.type === "code") assert.equal(typeof block.code, "string");
      else assert.equal(typeof block.text, "string");
    }
  }
  const blocks = splitBlocks(sample);
  assert.ok(blocks.some((b) => b.type === "code" && b.lang === "ts" && b.code.includes("const b = 2;")));
  // Blank-line boundaries outside lists/tables/formulas split prose into stable blocks.
  const prose = blocks.filter((b): b is Extract<Block, { type: "prose" }> => b.type === "prose");
  assert.ok(prose.length >= 3);
  const list = prose.find((b) => b.text.includes("列表一"));
  assert.ok(list && list.text.includes("列表二"), "list stays one block");
  const table = prose.find((b) => b.text.includes("| a | 1 |"));
  assert.ok(table && table.text.includes("| 列 | 值 |"), "table stays one block");
  const formula = prose.find((b) => b.text.includes("x = 1"));
  assert.ok(formula && formula.text.includes("$$"), "display formula stays one block");
});
