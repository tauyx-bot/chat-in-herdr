import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const layoutName = "cih-panel";
const mods = ["cih-launcher", "cih-side"];
const launcher = (id, part, px) => ({ id, type: "block", size: { px }, content: { mod: "cih-launcher", props: { part } } });

export function makePanelLayout(tree) {
  const sidebar = tree.children.find(node => node.id === "sidebar");
  const work = tree.children.find(node => node.id === "work");
  const top = sidebar?.children.findIndex(node => node.id === "sidebar-top") ?? -1;
  const lists = sidebar?.children.find(node => node.id === "sidebar-lists");
  const tabs = work?.children.find(node => node.id === "tabs");
  if (top < 0 || !lists || !tabs) throw new Error("Unsupported Herdr layout structure");
  if (["chat-in-herdr-tabs", "yc-history-tabs"].includes(tabs.content.mod)) tabs.content.mod = "sheet-tabs";
  sidebar.children.splice(top + 1, 0, launcher("cih-launcher", "launcher", 34));
  for (const node of lists.children) {
    if (node.content?.mod === "sheet-side" && ["spaces", "agents"].includes(node.id)) node.content.mod = "cih-side";
  }
  tree.children[tree.children.indexOf(work)] = {
    id: "cih-workspace", type: "stack", active: "work", ...(work.size ? { size: work.size } : {}),
    children: [work, { id: "cih-chat", type: "column", children: [
      { ...launcher("cih-titlebar", "titlebar", 36), window_drag: true },
      { id: "cih-chat-main", type: "block", content: { mod: "chat-in-herdr" } },
    ] }],
  };
  return tree;
}

const command = (...args) => execFileSync("herdr-app", args, { encoding: "utf8" });
const manifestPath = appHome => join(appHome, "layouts", `${layoutName}.json`);
export async function preparePanel(appHome, root, backupDir) {
  const current = JSON.parse(command("status")).layout;
  const origin = current === layoutName
    ? (await readFile(join(appHome, "mods", "cih-launcher", "origin.txt"), "utf8")).trim()
    : current;
  if (!origin || !/^[\w -]+$/.test(origin)) throw new Error("Cannot identify the original layout");
  const tree = makePanelLayout(JSON.parse(await readFile(join(appHome, "layouts", `${origin}.json`), "utf8")));
  const existing = [];
  for (const [name, path] of [["layout", manifestPath(appHome)], ...mods.map(mod => [mod, join(appHome, "mods", mod)])]) {
    try { await cp(path, join(backupDir, `panel-${name}`), { recursive: true }); existing.push(name); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  await writeFile(join(backupDir, "panel.json"), JSON.stringify({ current, existing }));
  const launcherDir = join(appHome, "mods", "cih-launcher");
  await mkdir(launcherDir, { recursive: true });
  await writeFile(join(launcherDir, "mod.json"), JSON.stringify({ place: "none", title: "Chat in Herdr" }));
  await writeFile(join(launcherDir, "origin.txt"), origin);
  await cp(join(root, "mods", "chat-in-herdr", "launcher.js"), join(launcherDir, "main.js"));
  const side = join(appHome, "mods", "cih-side");
  await cp(join(appHome, "mods", "sheet-side"), side, { recursive: true });
  await cp(join(root, "mods", "chat-in-herdr", "side.js"), join(side, "cih.js"));
  for (const name of ["main.js", "spaces.js", "agents.js"]) {
    const path = join(side, name);
    let source = await readFile(path, "utf8");
    if (name === "main.js") {
      const anchor = ".children(this.agents.rows(t, narrow))";
      if (!source.includes(anchor)) throw new Error("Unsupported Herdr Agents sidebar");
      source = source.replace(anchor, anchor + ".children(chatAgents(t, narrow))")
        .replace("agents().length === 0", "agents().length === 0 && chatRows().length === 0");
    }
    await writeFile(path, 'import { workspaceRun as run, chatAgents, chatRows } from "./cih.js";\n' + source.replace(/(import \{[^\n]*)\brun, /, "$1"));
  }
  tree.children.find(node => node.id === "sidebar").children.find(node => node.id === "cih-launcher").content.props.migrateLegacyTabs = true;
  await writeFile(manifestPath(appHome), JSON.stringify(tree, null, 2));
  return () => command("do", "layout.switch", "--name", layoutName);
}

export async function restorePanel(appHome, backupDir) {
  const record = await readFile(join(backupDir, "panel.json"), "utf8").then(JSON.parse, error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!record) return;
  if (record.current !== layoutName) command("do", "layout.switch", "--name", record.current);
  for (const [name, path] of [["layout", manifestPath(appHome)], ...mods.map(mod => [mod, join(appHome, "mods", mod)])]) {
    await rm(path, { recursive: name !== "layout", force: true });
    if (record.existing.includes(name)) await cp(join(backupDir, `panel-${name}`), path, { recursive: true });
  }
  if (record.current === layoutName) command("do", "layout.switch", "--name", layoutName);
}

export async function uninstallPanel(appHome) {
  const origin = await readFile(join(appHome, "mods", "cih-launcher", "origin.txt"), "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (!origin) return;
  if (JSON.parse(command("status")).layout === layoutName) command("do", "layout.switch", "--name", origin.trim());
  await rm(manifestPath(appHome), { force: true });
  for (const mod of mods) await rm(join(appHome, "mods", mod), { recursive: true, force: true });
}
