import { restorePanel } from "./panel.mjs";
// Restore the most recent backup made by scripts/install.mjs.
import { cp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const appHome = process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
const stateDir = process.env.CHAT_IN_HERDR_HOME || join(homedir(), ".config", "chat-in-herdr");
const installedMod = join(appHome, "mods", "chat-in-herdr");
const runtimeRoot = join(stateDir, "runtime");

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

const pointer = JSON.parse(await readFile(join(stateDir, "last-backup.json"), "utf8"));
const backupDir = pointer.backupDir;
const manifest = JSON.parse(await readFile(join(backupDir, "manifest.json"), "utf8"));
// The Runtime first: restoring the mod hot-reloads an open tab, which starts it.
await rm(runtimeRoot, { recursive: true, force: true });
if (manifest.hadRuntime && (await exists(join(backupDir, "runtime")))) {
  await cp(join(backupDir, "runtime"), runtimeRoot, { recursive: true });
}
await rm(installedMod, { recursive: true, force: true });
if (manifest.hadMod && (await exists(join(backupDir, "mod")))) {
  await cp(join(backupDir, "mod"), installedMod, { recursive: true });
}
// Restore the tab strip layout edit made by the pinned-tab install, if any.
try {
  const strip = JSON.parse(await readFile(join(backupDir, "tabstrip.json"), "utf8"));
  if (strip && strip.layoutPath && (await exists(join(backupDir, "layout.before.json")))) {
    await cp(join(backupDir, "layout.before.json"), strip.layoutPath);
  }
  const clone = join(appHome, "mods", "chat-in-herdr-tabs");
  if (strip && !strip.hadClone) await rm(clone, { recursive: true, force: true });
  else if (strip && strip.hadClone && (await exists(join(backupDir, "tabstrip")))) await cp(join(backupDir, "tabstrip"), clone, { recursive: true });
} catch {}

await restorePanel(appHome, backupDir);
console.log(JSON.stringify({ ok: true, restoredFrom: backupDir, hadMod: manifest.hadMod, hadRuntime: manifest.hadRuntime }, null, 2));
