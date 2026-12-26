import { uninstallPanel } from "./panel.mjs";
// Remove Chat in Herdr's installed Mod and runtime. User data is kept unless --purge.
import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

const appHome = process.env.HERDR_APP_HOME || join(homedir(), ".config", "herdr-app");
const stateDir = process.env.CHAT_IN_HERDR_HOME || join(homedir(), ".config", "chat-in-herdr");
const installedMod = resolve(appHome, "mods", "chat-in-herdr");
const runtimeRoot = resolve(stateDir, "runtime");
const appRoot = resolve(appHome) + sep;
const stateRoot = resolve(stateDir) + sep;
if (!installedMod.startsWith(appRoot) || !runtimeRoot.startsWith(stateRoot)) {
  throw new Error("Refusing to remove paths outside the configured Herdr app/state directories");
}
await uninstallPanel(appHome);
await rm(installedMod, { recursive: true, force: true });
await rm(runtimeRoot, { recursive: true, force: true });
if (process.argv.includes("--purge")) {
  await rm(resolve(stateDir), { recursive: true, force: true });
  console.log("Removed Chat in Herdr Mod, runtime and state data.");
} else {
  console.log("Removed Chat in Herdr Mod and runtime. History, drafts and backups were kept.");
}
