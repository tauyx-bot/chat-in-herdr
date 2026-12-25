// Restore the most recent backup made by scripts/install.mjs.
import { cp, readFile, rm, stat } from "node:fs/promises";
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
await rm(installedMod, { recursive: true, force: true });
await rm(runtimeRoot, { recursive: true, force: true });
if (manifest.hadMod && (await exists(join(backupDir, "mod")))) {
  await cp(join(backupDir, "mod"), installedMod, { recursive: true });
}
if (manifest.hadRuntime && (await exists(join(backupDir, "runtime")))) {
  await cp(join(backupDir, "runtime"), runtimeRoot, { recursive: true });
}
console.log(JSON.stringify({ ok: true, restoredFrom: backupDir, hadMod: manifest.hadMod, hadRuntime: manifest.hadRuntime }, null, 2));
