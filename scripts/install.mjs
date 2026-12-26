// Install Chat in Herdr into a Herdr app home without modifying Herdr files.
// Usage: node scripts/install.mjs (after `npm run build`).
import { preparePanel } from "./panel.mjs";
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
const legacyBridge = join(installedMod, "workspace.js");
const keepPanel = await exists(legacyBridge) && await exists(join(appHome, "mods", "cih-side"));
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
if (keepPanel) await cp(join(backupDir, "mod", "workspace.js"), legacyBridge);
await cp(keepPanel ? legacyBridge : join(root, "mods", "chat-in-herdr", "panel-hooks.js"), join(installedMod, "panel-hooks.js"));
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

if (!keepPanel) {
  const activatePanel = await preparePanel(appHome, root, backupDir);
  activatePanel();
}
console.log(JSON.stringify({ ok: true, installedMod, runtimeRoot, backupDir, runtimeEntry, layout: "cih-panel" }, null, 2));
