import assert from "node:assert/strict";
import test from "node:test";
import { SessionStateStore, applyOps } from "../../packages/runtime/src/session-state.js";

const KEY = "local:codex:s1";

test("session state store: snapshot plus patches equals the final state", () => {
  const store = new SessionStateStore("epoch-1");
  const base = JSON.parse(JSON.stringify(store.snapshot(KEY)));
  let replay = base;
  let patches = 0;

  const feed = (message: Record<string, unknown>): void => {
    store.apply(message);
    const change = store.take(KEY);
    if (!change) return;
    patches += 1;
    assert.equal(change.from, replay.rev, "patches are contiguous");
    replay = applyOps(replay, change.ops);
    assert.equal(replay.rev, change.to);
  };

  feed({ event: "session.status", key: KEY, status: "working" });
  feed({ event: "session.item", key: KEY, item: { id: "m1", kind: "assistant", text: "" } });
  feed({ event: "session.delta", key: KEY, itemId: "m1", delta: "Hello" });
  feed({ event: "session.delta", key: KEY, itemId: "m1", delta: " world" });
  feed({ event: "session.ask", key: KEY, ask: { id: "a1", kind: "permission", title: "run?", command: "ls" } });
  feed({ event: "session.ask-resolved", key: KEY, requestId: "a1" });
  feed({ event: "session.plan", key: KEY, steps: [{ text: "one", status: "completed" }] });
  feed({ event: "session.queue", key: KEY, list: [{ id: "q1", text: "next" }] });
  feed({ event: "session.status", key: KEY, status: "connected" });

  const snap = JSON.parse(JSON.stringify(store.snapshot(KEY)));
  assert.ok(patches >= 8);
  assert.equal(snap.rev, patches);
  assert.equal(snap.phase, "idle");
  assert.equal(snap.unread, true);
  assert.equal(snap.items[0].text, "Hello world");
  assert.equal(snap.asks.length, 0);
  assert.equal(snap.progress?.[0]?.text, "one");
  assert.equal(snap.queue[0]?.text, "next");
  // The replay from the first snapshot must land exactly on the live snapshot.
  assert.deepEqual(replay, snap);
});

test("session state store: an ask puts the phase on waiting until it is resolved", () => {
  const store = new SessionStateStore("epoch-1");
  store.apply({ event: "session.status", key: KEY, status: "connected" });
  store.take(KEY);
  store.apply({ event: "session.ask", key: KEY, ask: { id: "a1", kind: "questions", title: "which?" } });
  let change = store.take(KEY);
  assert.equal(store.snapshot(KEY).phase, "waiting");
  assert.equal(store.snapshot(KEY).asks.length, 1);
  assert.ok(change!.ops.some((op) => op.op === "asks"));
  store.apply({ event: "session.ask-resolved", key: KEY, requestId: "a1" });
  change = store.take(KEY);
  assert.equal(store.snapshot(KEY).phase, "idle");
  assert.equal(store.snapshot(KEY).asks.length, 0);
  assert.deepEqual(store.summaries().map((s) => [s.key, s.phase, s.asks]), [[KEY, "idle", 0]]);
});
