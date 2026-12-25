// Install Chat in Herdr into a Herdr app home without modifying Herdr files.
// Usage: node scripts/install.mjs (after `npm run build`).
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appHome = process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
const stateDir = process.env.CHAT_IN_HERDR_HOME || join(homedir(), ".config", "chat-in-herdr");
const installedMod = join(appHome, "mods", "chat-in-herdr");
const runtimeRoot = join(stateDir, "runtime");
const dist = join(root, "dist");
const buildInfo = JSON.parse(await readFile(join(dist, "build-info.json"), "utf8"));

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

if (!(await exists(join(dist, "packages", "runtime", "src", "main.js")))) {
  console.error("dist is missing. Run `npm run build` first.");
  process.exit(1);
}

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backupDir = join(stateDir, "backups", stamp);
const hadMod = await exists(installedMod);
const hadRuntime = await exists(runtimeRoot);
await mkdir(backupDir, { recursive: true });
if (hadMod) await cp(installedMod, join(backupDir, "mod"), { recursive: true });
if (hadRuntime) await cp(runtimeRoot, join(backupDir, "runtime"), { recursive: true });
await writeFile(
  join(backupDir, "manifest.json"),
  JSON.stringify({ timestamp: stamp, appHome, stateDir, hadMod, hadRuntime }, null, 2) + "\n",
  "utf8",
);
await writeFile(join(stateDir, "last-backup.json"), JSON.stringify({ backupDir, stamp }, null, 2) + "\n", "utf8");

// The Runtime goes first and main.js last: writing the mod hot-reloads an open
// tab, which starts the new Runtime at once.
await rm(runtimeRoot, { recursive: true, force: true });
await mkdir(runtimeRoot, { recursive: true });
await cp(join(dist, "packages"), join(runtimeRoot, "packages"), { recursive: true });
await cp(join(dist, "build-info.json"), join(runtimeRoot, "build-info.json"));
await cp(join(root, "package.json"), join(runtimeRoot, "package.json"));
await cp(join(root, "node_modules"), join(runtimeRoot, "node_modules"), { recursive: true, dereference: true });

await rm(installedMod, { recursive: true, force: true });
await mkdir(installedMod, { recursive: true });
for (const name of ["transport.js", "store.js", "connection.js", "drafts.js", "actions.js", "mod.json"]) {
  await cp(join(root, "mods", "chat-in-herdr", name), join(installedMod, name));
}
await cp(join(root, "mods", "chat-in-herdr", "render"), join(installedMod, "render"), { recursive: true });
await cp(join(root, "mods", "chat-in-herdr", "icons"), join(installedMod, "icons"), { recursive: true });
const runtimeEntry = join(runtimeRoot, "packages", "runtime", "src", "main.js");
const config = {
  node: process.env.CHAT_IN_HERDR_NODE || "node",
  runtime: runtimeEntry,
  stateDir,
  runtimeName: "chat-in-herdr-runtime",
  buildId: buildInfo.buildId,
};
await writeFile(join(installedMod, "config.json"), JSON.stringify(config, null, 2) + "\n", "utf8");
await cp(join(root, "mods", "chat-in-herdr", "main.js"), join(installedMod, "main.js"));

// ---- pinned, unclosable tab for the Chat in Herdr pane -------------------
// Herdr draws its tab strip with a mod (sheet-tabs, or a clone of it). We clone
// the one the active layout uses into mods/chat-in-herdr-tabs and patch that
// copy so the Chat in Herdr tab always stays first and shows no close button.
const tabStripClone = join(appHome, "mods", "chat-in-herdr-tabs");

function patchTabStrip(source, base) {
  let text = source.replace(/\r\n/g, "\n");
  const rep = (a, b) => {
    if (!text.includes(a)) throw new Error("tab strip anchor missing: " + a.slice(0, 60));
    text = text.replace(a, b);
  };
  if (base === "yc-history-tabs") {
    rep(
      'const ycHistoryPane = allPanes.find(p => p.mod === "yc-history");',
      'const ycHistoryPane = allPanes.find(p => p.mod === "yc-history");\n    const ycChatPane = allPanes.find(p => p.mod === "chat-in-herdr");\n    const ycPinPane = ycChatPane ?? ycHistoryPane;',
    );
    rep(
      'if (ycHistoryPane && ycShown[0]?.id !== ycHistoryPane.tab && this.ycMoving !== ycHistoryPane.tab) {',
      'if (ycPinPane && ycShown[0]?.id !== ycPinPane.tab && this.ycMoving !== ycPinPane.tab) {',
    );
    rep(
      'this.ycMoving = ycHistoryPane.tab; run("tab.move", { id: ycHistoryPane.tab, index: 1 });',
      'this.ycMoving = ycPinPane.tab; run("tab.move", { id: ycPinPane.tab, index: 1 });',
    );
    rep(
      'cx.spawn(async cx => { await cx.sleep(250); if (this.ycMoving === ycHistoryPane.tab) this.ycMoving = null; });',
      'cx.spawn(async cx => { await cx.sleep(250); if (this.ycMoving === ycPinPane.tab) this.ycMoving = null; });',
    );
  } else {
    rep(
      "    const allPanes = panes();\n    const root = layout()",
      '    const allPanes = panes();\n    const ycChatPane = allPanes.find(p => p.mod === "chat-in-herdr");\n    const ycShown = space?.tabs ?? [];\n    if (ycChatPane && ycShown[0]?.id !== ycChatPane.tab && this.ycMoving !== ycChatPane.tab) {\n      this.ycMoving = ycChatPane.tab; run("tab.move", { id: ycChatPane.tab, index: 1 });\n      cx.spawn(async cx => { await cx.sleep(250); if (this.ycMoving === ycChatPane.tab) this.ycMoving = null; });\n    }\n    const root = layout()',
    );
  }
  rep(
    '      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);\n      const program = lead?.program;',
    '      const lead = allPanes.find(p => p.tab === c.id && p.program?.agent) ?? allPanes.find(p => p.tab === c.id);\n      const program = lead?.program;\n      const ycChat = allPanes.some(p => p.tab === c.id && p.mod === "chat-in-herdr");',
  );
  rep(
    '        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id;',
    '        .when(ycChat, el => el.mx(4).my(4).h(27).rounded(8).border_1().border_color(t.accent).bg(c.active ? t.accent : t.raised).text_color(c.active ? t.accent_foreground : t.foreground).font_semibold())\n        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id;',
  );
  rep(
    "        .child(div().min_w(0).max_w(170).truncate().child(name))",
    '        .when(ycChat, el => el.child(svg("mods/chat-in-herdr/icons/message.svg").size(13).flex_none().text_color(c.active ? t.accent_foreground : t.accent)))\n        .child(div().min_w(0).max_w(170).truncate().child(name))',
  );
  if (text.includes("c.active && !squeeze && !ycHist,")) {
    text = text.split("c.active && !squeeze && !ycHist,").join("c.active && !squeeze && !ycHist && !ycChat,");
  } else {
    rep("c.active && !squeeze,", "c.active && !squeeze && !ycChat,");
  }
  if (text.includes("if (!ycHist) openOverlay({ mod: \"menu\"")) {
    text = text.split('if (!ycHist) openOverlay({ mod: "menu"').join('if (!ycHist && !ycChat) openOverlay({ mod: "menu"');
  } else {
    rep(
      '.on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu"',
      '.on_mouse_down("right", (_e, cx) => { cx.stopPropagation(); if (!ycChat) openOverlay({ mod: "menu"'.replace("cx.stopPropagation()", "cx.stop_propagation()"),
    );
  }
  rep(
    "if (from && from !== c.id && shown.some(tab => tab.id === from)) run(\"tab.move\", { id: from, index: i + 1 });",
    'const fromPinned = shown.some(tab => tab.id === from) && allPanes.some(p => p.tab === from && (p.mod === "chat-in-herdr" || p.mod === "yc-history"));\n          if (from && from !== c.id && !fromPinned && shown.some(tab => tab.id === from)) run("tab.move", { id: from, index: i + 1 });',
  );
  return text;
}

async function installPinnedTabStrip() {
  const mods = join(appHome, "mods");
  let base = null;
  for (const name of ["yc-history-tabs", "sheet-tabs"]) {
    if (await exists(join(mods, name, "main.js"))) {
      base = name;
      break;
    }
  }
  if (!base) return { ok: false, reason: "no tab strip mod found" };
  let layoutName = "main";
  try {
    const status = JSON.parse(execFileSync("herdr-app", ["status"], { encoding: "utf8" }));
    if (status && status.layout) layoutName = String(status.layout);
  } catch {}
  if (layoutName === "main") {
    // layouts/main.json is Herdr's own: edits to it are reset on start. Work in a
    // personal copy instead (clone it, or switch to the copy a past install made).
    try {
      if (await exists(join(appHome, "layouts", "chat-in-herdr.json"))) {
        execFileSync("herdr-app", ["do", "layout.switch", "--name", "chat-in-herdr"], { encoding: "utf8" });
      } else {
        execFileSync("herdr-app", ["do", "layout.clone", "--name", "main", "--as", "chat-in-herdr"], { encoding: "utf8" });
      }
      layoutName = "chat-in-herdr";
    } catch {}
  }
  const layoutPath = join(appHome, "layouts", layoutName + ".json");
  if (!(await exists(layoutPath))) return { ok: false, reason: "layout file not found: " + layoutName };
  const layoutBefore = await readFile(layoutPath, "utf8");
  await writeFile(join(backupDir, "layout.before.json"), layoutBefore, "utf8");
  const hadClone = await exists(tabStripClone);
  if (hadClone) await cp(tabStripClone, join(backupDir, "tabstrip"), { recursive: true });
  await writeFile(join(backupDir, "tabstrip.json"), JSON.stringify({ layoutPath, hadClone }, null, 2) + "\n", "utf8");
  const sourceMain = await readFile(join(mods, base, "main.js"), "utf8");
  let patched;
  try {
    patched = patchTabStrip(sourceMain, base);
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  await rm(tabStripClone, { recursive: true, force: true });
  await cp(join(mods, base), tabStripClone, { recursive: true });
  await writeFile(join(tabStripClone, "main.js"), patched, "utf8");
  let nextLayout = layoutBefore.replace(/"mod"\s*:\s*"(?:sheet-tabs|yc-history-tabs|chat-in-herdr-tabs)"/g, '"mod": "chat-in-herdr-tabs"');
  if (nextLayout === layoutBefore && !/"mod"\s*:\s*"chat-in-herdr-tabs"/.test(layoutBefore)) {
    return { ok: false, reason: "tab strip block missing in layout " + layoutName };
  }
  if (nextLayout !== layoutBefore) {
    await writeFile(layoutPath, nextLayout, "utf8");
    try {
      execFileSync("herdr-app", ["do", "layout.switch", "--name", layoutName], { encoding: "utf8" });
    } catch {}
  }
  return { ok: true, base, layout: layoutName, clone: tabStripClone };
}

const tabStrip = await installPinnedTabStrip().catch((error) => ({ ok: false, reason: String(error?.message ?? error) }));
if (!tabStrip.ok) console.warn("pinned tab strip skipped: " + tabStrip.reason);

console.log(JSON.stringify({ ok: true, installedMod, runtimeRoot, backupDir, runtimeEntry, tabStrip }, null, 2));
console.log("Restart the Chat in Herdr tab (or run: herdr-app do tab.new --name \"Chat in Herdr\" --mod chat-in-herdr).");
