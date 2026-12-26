// Sending must reach the Runtime at once, whatever Herdr's Spaces look like. No agent is started.
export default async function send(view, { wait, log }) {
  await wait(800);
  const session = { id: "fixture", title: "发送测试", provider: "codex", machine: "local", cwd: "C:\\no-space-has-this-folder" };
  const real = view.request;
  const seen = [];
  view.request = function (op, extra, ...rest) {
    if (!op.startsWith("session.") || op === "session.open" || op === "session.close") return real.call(this, op, extra, ...rest);
    seen.push({ op, text: extra.text, at: Date.now() });
    return Promise.resolve({ accepted: true });
  };
  view.selected = session;
  view.selectedKey = view.keyOf(session);
  const start = Date.now();
  view.dispatch(session, "你好", []);
  view.connectSelected(view.viewCx);
  await wait(300);
  view.request = real;
  const sent = seen.find((entry) => entry.op === "session.send");
  if (!sent || sent.text !== "你好") throw new Error("the message never reached the Runtime");
  if (!seen.some((entry) => entry.op === "session.connect")) throw new Error("connect never reached the Runtime");
  if (view.error || (view.outbox[view.selectedKey] ?? []).length) throw new Error("the message is still waiting: " + view.error);
  log(`send reached the Runtime after ${sent.at - start} ms`);
}
