// First only the link breaks, then the Runtime itself ends and has to be started again.
export default async function reconnect(view, { wait, until, log, killRuntime }) {
  view.selectSession(view.filteredSessions()[0], view.viewCx);
  await until(() => !view.previewLoading && view.stateByKey[view.selectedKey]);
  const before = view.items.length;
  const back = async (label, start, old) => {
    const ok = await until(() => view.ws && view.ws !== old && !view.reconnecting && view.stateByKey[view.selectedKey], 15000);
    const took = Date.now() - start;
    await wait(1000);
    const same = view.items.length === before;
    log(`${ok && same ? "" : "ERROR "}${label.padEnd(16)} back in ${took}ms, items ${before} → ${view.items.length}, error=${view.error}`);
  };
  let old = view.ws;
  let start = Date.now();
  view.closeLink();
  view.scheduleReconnect();
  await back("link broken", start, old);

  old = view.ws;
  start = Date.now();
  await killRuntime();
  await back("Runtime killed", start, old);
}
