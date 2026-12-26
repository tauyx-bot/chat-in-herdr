// A long answer while it is written. `gap` is how long the UI thread was busy between
// two 1 ms timers: above about 16 ms a frame is late, above 50 ms typing stutters.
const SENTENCE = "这是一段较长的回答，描述任务怎样执行，夹着 `code` 和 **重点**，用来看持续追加时界面是否还跟得上。";
const KINDS = {
  paragraphs: { block: (i) => `${i}. 段落\n\n${SENTENCE.repeat(3)}\n\n`, piece: SENTENCE.slice(0, 24) },
  list: { block: (i) => `- 第 ${i} 条：${SENTENCE}\n`, piece: "\n- 新的一条，还在写" },
  code: { block: (i) => `${i ? "" : "```ts\n"}const value${i} = compute(${i}, "一些参数");\n`, piece: "\nconst next = 1;" },
};

export default async function longStream(view, { wait, until, log, panel, patch }) {
  view.selectSession(view.filteredSessions()[0], view.viewCx);
  await until(() => !view.previewLoading && view.stateByKey[view.selectedKey], 8000);
  await wait(500);
  for (const [kind, { block, piece }] of Object.entries(KINDS)) {
    for (const size of [5000, 50000]) {
      let text = "";
      for (let i = 0; text.length < size; i++) text += block(i);
      const id = `perf-${kind}-${size}`;
      patch([{ op: "upsert", item: { id, kind: "assistant", text, time: Date.now() } }]);
      await wait(400);
      const gaps = [];
      let last = Date.now();
      let done = false;
      view.viewCx.spawn(async () => {
        while (!done) {
          await wait(1);
          const now = Date.now();
          gaps.push(now - last);
          last = now;
        }
      });
      const js = panel.ms;
      const renders = panel.renders;
      const start = Date.now();
      for (let i = 0; i < 60; i++) {
        patch([{ op: "append", id, text: piece }]);
        text += piece;
        await wait(33); // the Runtime sends about this often
      }
      const took = Date.now() - start;
      done = true;
      gaps.sort((a, b) => a - b);
      const at = (part) => gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * part))];
      const whole = view.items.find((item) => item.id === id)?.text === text;
      log(`${kind.padEnd(11)}${String(size).padStart(6)} chars  60 updates in ${took}ms  gap p50=${at(0.5)} p95=${at(0.95)} max=${at(1)}ms  js/render=${((panel.ms - js) / Math.max(1, panel.renders - renders)).toFixed(1)}ms${whole ? "" : "  TEXT DIFFERS"}`);
      patch([{ op: "remove", id }]);
      await wait(200);
    }
  }
  view.openState(view.selectedKey);
}
