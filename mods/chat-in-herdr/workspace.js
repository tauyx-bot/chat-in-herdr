import { layout, machines, run, spaces, shared, setShared } from "herdr";

const pending = new Map();
export const inPanelLayout = () => layout()?.children?.some(node => node.id === "cih-workspace");

function normalized(folder) {
  const windows = /^[a-z]:[\\/]|^\\\\/i.test(folder);
  return windows ? folder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
    : folder.replace(/\/+$/, "") || (folder.startsWith("/") ? "/" : "");
}

export async function ensureProjectSpace(view, session) {
  if (!inPanelLayout()) return;
  const name = session.machine || view.activeMachine;
  const machine = name === "local" ? null : name;
  if (machine && !machines().some(entry => entry.name === machine && entry.layout === "ready")) {
    throw new Error(`无法连接 ${machine} 的工作区，请重试`);
  }
  const folder = session.cwd || (await view.request("workspace.home", { machine: name })).folder;
  const folderName = folder.split(/[\\/]+/).filter(Boolean).at(-1);
  const projectName = !session.cwd || session.projectKey === "personal" ? "个人对话"
    : (session.projectName && !["最近", "未归属项目"].includes(session.projectName) ? session.projectName : folderName) || "个人对话";
  const canonical = normalized(folder);
  const key = JSON.stringify([machine, canonical]);
  const match = () => spaces().find(space => space.machine === machine && normalized(space.folder) === canonical);
  if (match()) return;
  if (!pending.has(key)) {
    const request = (async () => {
      run("space.new", { machine, folder, name: projectName, focus: false });
      for (let i = 0; i < 50; i++) {
        await view.panelDelay(100);
        if (match()) return;
      }
      throw new Error("未能确认项目空间已创建，请重试");
    })();
    pending.set(key, request);
    void request.finally(() => pending.delete(key)).catch(() => {});
  }
  await pending.get(key);
}

export function publishAgents(view) {
  if (!inPanelLayout()) return;
  const known = new Map([...view.sessions, ...(view.selected ? [view.selected] : [])].map(row => [view.keyOf(row), row]));
  const previous = new Map((shared("cih.agents") ?? []).map(row => [row.key, row]));
  const rows = Object.values(view.summaries).filter(row => row.phase !== "idle" || row.unread).map(row => {
    const session = known.get(row.key) ?? previous.get(row.key);
    const parts = row.key.match(/^(.*):(codex|pi|cursor):(.*)$/);
    if (!parts) return null;
    return { key: row.key, machine: parts[1], provider: parts[2], id: parts[3],
      title: session?.title || parts[2], phase: row.phase, asks: row.asks, unread: row.unread };
  }).filter(Boolean);
  const encoded = JSON.stringify(rows);
  if (encoded === view.lastPublishedAgents) return;
  view.lastPublishedAgents = encoded;
  setShared("cih.agents", rows);
}

export function navigatePanel(view, cx) {
  if (!inPanelLayout() || !view.ws) return;
  const target = shared("cih.navigate");
  if (!target || view.navigationRequest === target.request) return;
  view.navigationRequest = target.request;
  cx.timer.after(0, tx => tx.spawn(async tx => {
    view.activeMachine = target.machine;
    if (!view.sessions.some(row => view.keyOf(row) === target.key)) await view.loadHistory(tx);
    if (view.navigationRequest !== target.request || view.activeMachine !== target.machine) return;
    view.selectAgent(target.provider, tx);
    view.selectSession(view.sessions.find(row => view.keyOf(row) === target.key) ?? target, tx);
  }));
}
