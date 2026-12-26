import { appHome, layout, run, spaces } from "herdr";
import { ensureProjectSpace } from "./workspace.js";

export default async function checkPanel(view, { log, until }) {
  const stack = () => layout().children.find(node => node.id === "cih-workspace");
  if (!(await until(() => stack()?.active === "cih-chat", 3000))) throw new Error("Chat is not the active workspace");
  const runtime = view.ws;
  run("layout.select", { stack: "cih-workspace", child: "work" });
  if (!(await until(() => stack()?.active === "work", 2000))) throw new Error("Terminal workspace did not restore");
  run("layout.select", { stack: "cih-workspace", child: "cih-chat" });
  if (!(await until(() => stack()?.active === "cih-chat", 2000))) throw new Error("Chat workspace did not restore");
  if (view.ws !== runtime) throw new Error("Switching workspaces disconnected the Runtime");
  log("Native workspace switched in both directions and retained the Runtime connection.");

  const cwd = appHome();
  const canonical = path => path.replace(/\\/g, "/").toLowerCase();
  const matching = () => spaces().filter(space => space.machine === null && canonical(space.folder) === canonical(cwd));
  if (matching().length) throw new Error("Fixture directory already has a Space");
  const active = spaces().find(space => space.active)?.id;
  const session = { machine: "local", cwd, projectName: "Panel test project" };
  try {
    await Promise.all([ensureProjectSpace(view, session), ensureProjectSpace(view, session)]);
    await ensureProjectSpace(view, session);
    if (matching().length !== 1 || !matching()[0].tabs.length) throw new Error("Expected one project Space with a shell tab");
    if (matching()[0].name !== session.projectName) throw new Error("Wrong Space name");
    if (spaces().find(space => space.active)?.id !== active) throw new Error("Project creation switched focus");
    log("Concurrent requests created one background project Space and reused it on retry.");
  } finally {
    for (const space of matching()) run("space.close", { id: space.id, confirmed: true });
    if (!(await until(() => matching().length === 0, 2000))) throw new Error("Fixture Space was not removed");
  }
}
