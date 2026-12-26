// The default drive script of live.mjs: what a person feels, timed inside the mod.
const pad = (value, n) => String(value).padStart(n);

export default async function bench(view, { wait, log, until, panel, patch }) {
  const measure = async (label, action, done) => {
    const renders = panel.renders;
    const js = panel.ms;
    const start = Date.now();
    action();
    const ok = await until(() => done() && panel.renders > renders);
    const shown = Date.now() - start;
    await wait(150); // late redraws count too
    log(`${label.padEnd(22)} shown=${pad(shown, 5)}ms panelRenders=${pad(panel.renders - renders, 3)} panelJs=${pad(panel.ms - js, 4)}ms${ok ? "" : "  TIMEOUT"}`);
  };

  await wait(1000); // let the reads made at startup finish
  let start = Date.now();
  for (let i = 0; i < 20; i++) await view.request("ping");
  log(`20 pings in a row      ${Date.now() - start}ms`);
  start = Date.now();
  await Promise.all(Array.from({ length: 200 }, () => view.request("ping")));
  log(`200 pings at once      ${Date.now() - start}ms`);

  // The first ones were prefetched; the rest show what a cold open costs.
  const sessions = view.filteredSessions().slice(0, 8);
  const open = (session) => () => view.selectSession(session, view.viewCx);
  for (const pass of ["first", "again"]) {
    view.selected = view.selectedKey = null;
    for (const [i, session] of sessions.entries()) await measure(`${pass} open #${i}`, open(session), () => !view.previewLoading);
  }

  // A long streamed answer, through the same path as a real one.
  await until(() => view.stateByKey[view.selectedKey]);
  patch([{ op: "upsert", item: { id: "bench", kind: "assistant", text: "", time: Date.now() } }]);
  let sent = 0;
  const stream = async () => {
    for (; sent < 100; sent++) {
      patch([{ op: "append", id: "bench", text: `流式 \`code\` **${sent}** ` }]);
      await wait(4);
    }
  };
  await measure("stream 100 deltas", stream, () => sent === 100);
  patch([{ op: "remove", id: "bench" }]);
  if (sessions[0]) await measure("back to the first", open(sessions[0]), () => !view.previewLoading);
}
