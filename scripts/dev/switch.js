export default async (view, { wait, until, log }) => {
  await until(() => view.state === "ready" || view.state === "error", 12000);
  const sessions = view.filteredSessions().slice(0, 3);
  if (sessions.length < 2) {
    log("switch skipped: fewer than 2 sessions");
    return;
  }
  const started = Date.now();
  for (let i = 0; i < 100; i++) {
    view.selectSession(sessions[i % sessions.length], view.viewCx);
    await wait(4);
  }
  await until(() => !view.previewLoading, 4000);
  log(`switch sessions=${sessions.length} count=100 elapsed=${Date.now() - started}ms selected=${view.selectedKey}`);
};
