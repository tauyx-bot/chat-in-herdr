export default async (view, { wait, until, log }) => {
  await until(() => view.state === "ready" || view.state === "error", 12000);
  const started = Date.now();
  view.closeLink();
  view.scheduleReconnect();
  const ok = await until(() => view.state === "ready" && Boolean(view.ws) && !view.reconnecting, 6000);
  log(`reconnect ok=${ok} elapsed=${Date.now() - started}ms`);
};
