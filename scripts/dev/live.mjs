// Run the repo's mod and Runtime in a separate Herdr window, drive it with a
// script, and save what it logged plus a screenshot. The installed copy, its
// Runtime and its drafts are not touched. History is read from the real files.
//
//   npm run build
//   node scripts/dev/live.mjs [drive.js] [--out name] [--keep]
//
// drive.js (default: bench.js next to this file) exports
//   default async (view, { wait, log, until, panel }) => {}
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const args = process.argv.slice(2);
const keep = args.includes("--keep");
const outAt = args.indexOf("--out");
const name = outAt >= 0 ? args[outAt + 1] : "live";
const drive = resolve(args.find((arg, i) => !arg.startsWith("--") && (outAt < 0 || i !== outAt + 1)) ?? join(here, "bench.js"));
const outDir = join(root, "dist", "live");
const runtimeMain = join(root, "dist", "packages", "runtime", "src", "main.js");
if (!existsSync(runtimeMain)) throw new Error("run `npm run build` first");

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function until(what, test, ms) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await test()) return;
  throw new Error("timed out waiting for " + what);
}

const temp = mkdtempSync(join(tmpdir(), "cih-live-"));
const home = join(temp, "herdr-app");
const state = join(temp, "state");
const source = join(root, "mods", "chat-in-herdr");
// The mod runs under its own name: a tab of the real one may be restored in this
// window too, and must find no code to run. Its icons and config keep their path.
const mod = join(home, "mods", "cih-live");
const assets = join(home, "mods", "chat-in-herdr");
mkdirSync(join(home, "layouts"), { recursive: true });
mkdirSync(assets, { recursive: true });
cpSync(source, mod, { recursive: true });
cpSync(join(source, "icons"), join(assets, "icons"), { recursive: true });
renameSync(join(mod, "main.js"), join(mod, "app.js"));
cpSync(drive, join(mod, "drive.js"));
writeFileSync(join(assets, "config.json"), JSON.stringify({
  node: process.execPath, runtime: runtimeMain, stateDir: state, runtimeName: `cih-live-${process.pid}`,
}));
writeFileSync(join(home, "settings.json"), JSON.stringify({ sounds: { enabled: false } }));
writeFileSync(join(home, "shared.json"), JSON.stringify({ "frame.welcomed": "skipped" })); // no first-run dialog over the page
writeFileSync(join(home, "layouts", "live.json"), JSON.stringify({
  id: "root", type: "row", children: [{ id: "chat", type: "block", content: { mod: "cih-live" } }],
}));
writeFileSync(join(mod, "main.js"), `
import App from "./app.js";
import drive from "./drive.js";
import { appHome, checking, writeTextFile } from "herdr";
export default class Live extends App {
  init(props, cx) {
    this.panelStats = { renders: 0, ms: 0 };
    super.init(props, cx);
    if (checking()) return;
    const lines = [];
    const log = (text) => lines.push(String(text));
    const wait = (ms) => new Promise((done) => this.viewCx.timer.after(ms, () => done()));
    const until = async (test, ms = 10000) => {
      for (const end = Date.now() + ms; Date.now() < end; await wait(1)) if (test()) return true;
      return false;
    };
    cx.spawn(async () => {
      try {
        if (!(await until(() => this.state === "ready" || this.state === "error", 20000)) || this.state === "error")
          throw new Error("not ready: " + this.state + " " + this.error);
        await drive(this, { wait, log, until, panel: this.panelStats });
      } catch (error) {
        log("ERROR " + (error?.message ?? error) + " " + (error?.stack ?? ""));
      }
      await writeTextFile(appHome() + "/result.txt", lines.join("\\n") + "\\n", null);
    });
  }
  rightPanel(cx) {
    const start = Date.now();
    const out = super.rightPanel(cx);
    this.panelStats.renders++;
    this.panelStats.ms += Date.now() - start;
    return out;
  }
}
`);

const env = { ...process.env, HERDR_APP_HOME: home, HERDR_APP_NO_UPDATE: "1" };
const app = (...argv) => spawnSync("herdr-app", argv, { env, encoding: "utf8" });
const runtime = spawn(process.execPath, [runtimeMain, "serve", "--state-dir", state, "--app-home", home], { stdio: ["ignore", "ignore", "inherit"] });
let windowProcess;
try {
  await until("the Runtime", () => existsSync(join(state, "runtime.json")), 10000);
  windowProcess = spawn("herdr-app", [], { env, stdio: "ignore" });
  await until("the window", () => app("do", "layout.switch", "--name", "live").status === 0, 20000);
  const result = join(home, "result.txt");
  await until("the drive script (see `herdr-app status`): " + app("status").stdout, () => existsSync(result), 120000);
  await sleep(300); // let the last state paint
  mkdirSync(outDir, { recursive: true });
  const shot = app("shot", join(outDir, name + ".png"));
  const text = readFileSync(result, "utf8");
  writeFileSync(join(outDir, name + ".txt"), text);
  console.log(text + (shot.status === 0 ? shot.stdout.trim() : "no screenshot: " + shot.stderr));
  if (text.includes("ERROR ")) process.exitCode = 1;
  if (keep) {
    console.log(`window kept open (HERDR_APP_HOME=${home}); Ctrl+C to close`);
    process.once("SIGINT", () => windowProcess.kill());
    await new Promise((done) => windowProcess.once("exit", done));
  }
} finally {
  windowProcess?.kill();
  runtime.kill();
  await sleep(800);
  rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
