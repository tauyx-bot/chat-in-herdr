import { layout, run } from "herdr";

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
}
