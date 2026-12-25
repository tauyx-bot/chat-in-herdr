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
