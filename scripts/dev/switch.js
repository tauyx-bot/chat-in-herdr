// Clicks through sessions faster than they load; what is shown at the end must be the last one's.
export default async function switchFast(view, { wait, until, log }) {
  const sessions = view.filteredSessions().slice(0, 3);
  if (sessions.length < 2) {
    log("switch skipped: fewer than 2 sessions");
    return;
  }
  const ids = () => view.items.map((item) => item.id).join("|");
  const open = async (session) => {
    view.selectSession(session, view.viewCx);
    await until(() => !view.previewLoading && view.stateByKey[view.selectedKey], 4000);
    await wait(300);
  };
  const expected = new Map();
  for (const session of sessions) {
    await open(session);
    expected.set(view.selectedKey, ids());
  }
  const started = Date.now();
  let wrong = 0;
  for (let round = 0; round < sessions.length; round++) {
    for (let i = 0; i < 100; i++) {
      view.selectSession(sessions[(i + round) % sessions.length], view.viewCx);
      await wait(4);
    }
    await until(() => !view.previewLoading && view.stateByKey[view.selectedKey], 4000);
    await wait(300);
    if (ids() !== expected.get(view.selectedKey)) wrong++;
  }
  log(`${wrong ? "ERROR " : ""}switch sessions=${sessions.length} count=${100 * sessions.length} elapsed=${Date.now() - started}ms wrong=${wrong} states=${Object.keys(view.stateByKey).length}`);
}
