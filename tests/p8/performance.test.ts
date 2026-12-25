import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import type { HistorySession } from "../../packages/history/src/index.js";
import { HistoryStore } from "../../packages/storage/src/index.js";

test("10,000 history metadata rows write and list quickly enough for the sidebar", async () => {
  const stateDir = await mkdtemp(join(tmpdir(), "cip-perf-"));
  const store = new HistoryStore(stateDir);
  try {
    const sessions: HistorySession[] = [];
    for (let i = 0; i < 10_000; i++) {
      const project = `dir:c:/projects/p${i % 50}`;
      sessions.push({
        id: `session-${String(i).padStart(5, "0")}`,
        provider: "codex",
        title: `Conversation ${i}`,
        cwd: `C:/projects/p${i % 50}`,
        updatedAt: 1_700_000_000_000 - i * 1000,
        pinned: i % 97 === 0,
        projectKey: project,
        projectName: `p${i % 50}`,
        projectRank: i % 50,
        threadRank: null,
      });
    }
    const writeStart = performance.now();
    store.replaceProfile("local", "codex", sessions);
    const writeMs = performance.now() - writeStart;
    const listStart = performance.now();
    const listed = store.listSessions("local", "codex");
    const listMs = performance.now() - listStart;
    assert.equal(listed.length, 10_000);
    assert.equal(listed[0]!.id, "session-00000");
    assert.equal(store.listProjects("local", "codex").length, 50);

    const switchStart = performance.now();
    for (let i = 0; i < 100; i++) store.listSessions("local", "codex");
    const switchesMs = performance.now() - switchStart;
    // Generous CI bounds; actual numbers are printed for the release report.
    assert.ok(writeMs < 10_000, `history write took ${writeMs}ms`);
    assert.ok(listMs < 2_000, `history list took ${listMs}ms`);
    assert.ok(switchesMs < 20_000, `100 history reads took ${switchesMs}ms`);
    console.log(JSON.stringify({ rows: 10_000, writeMs: Math.round(writeMs), listMs: Math.round(listMs), switches: 100, switchesMs: Math.round(switchesMs) }));
  } finally {
    store.close();
    await rm(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
