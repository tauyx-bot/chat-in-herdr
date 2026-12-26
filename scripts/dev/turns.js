import { buildRows } from "./render/timeline.js";
import { appHome } from "herdr";

export default async function turns(view, { shot, log, wait }) {
  await wait(800);
  view.selected = { id: "fixture", title: "更新我电脑上的 Herdr", provider: "codex", machine: "local" };
  view.selectedKey = "local:codex:fixture";
  view.pageMore = false;
  view.previewLoading = false;
  view.sidebarCollapsed = true;
  view.items = [
    { id: "context", kind: "user", text: "<environment_context><cwd>fixture</cwd></environment_context>" },
    { id: "u", kind: "user", text: "气泡换行测试\n\n错误信息\n    at render (test.js:25)\n    at main (test.js:30)" },
    { id: "a", kind: "assistant", messagePhase: "commentary", text: "我会核对当前 Spaces 的机器、目录和名称。" },
    { id: "t", kind: "tool", name: "shell", category: "command", text: "npm test", status: "error", exitCode: 1 },
    { id: "b", kind: "assistant", messagePhase: "commentary", text: "查到新建对话和手动连接绕过了 Space 同步。" },
    { id: "f", kind: "assistant", messagePhase: "final_answer", turnDone: false, text: "已修复并安装。现在新建对话、手动连接、发送和重试都会同步 Herdr 的 **Spaces**。新 Space 使用聊天里的项目名，归入对应机器。同一机器上的同一目录会复用已有 Space，并保留它的名称。\n\n本机实测确认了项目命名、并发去重和后台创建。\n\n提交为 `85a844a`。" },
  ];
  view.attachments = [appHome() + "/frame/welcome/herdr.png"];
  view.changed();
  const running = buildRows(view);
  if (running.some(row => row.item?.id === "context")) throw Error("Codex context leaked into the timeline");
  if (running.some(row => row.action) || running.filter(row => row.item?.messagePhase === "commentary").length !== 2) throw Error("running");
  await shot("turn-live");
  view.items = view.items.map(x => ({ ...x, turnDone: true, turnMs: 135000 }));
  view.changed();
  const done = buildRows(view);
  const group = done.find(row => row.kind === "process");
  if (done.filter(row => row.action).length !== 1 || group.group.map(x => x.id).join() !== "a,t,b") throw Error("completion");
  await shot("turn-finished");
  view.toggleProcess(group.key, view.viewCx);
  await shot("turn-expanded");
  view.toggleProcess(group.key, view.viewCx);
  log("Two progress messages during streaming, one ordered disclosure and one action row on completion.");
}
