// Run the repo's mod and Runtime in a separate Herdr window, drive it with a
// script, and save what it logged plus a screenshot. The installed copy, its
// Runtime and its drafts are not touched. --mock skips the Runtime and real history.
//
//   npm run build
//   node scripts/dev/live.mjs [drive.js] [--out name] [--keep] [--dark]
//
// drive.js (default: bench.js next to this file) exports
//   default async (view, { wait, log, until, panel, patch, shot, killRuntime }) => {}
// patch(ops): as if the Runtime had sent these for the open session; no agent is involved.
// shot(name): a screenshot now, next to the one taken at the end. killRuntime(): ends it.
import { makePanelLayout } from "../panel.mjs";
import { homedir } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const args = process.argv.slice(2);
const keep = args.includes("--keep");
const mock = args.includes("--mock");
const trace = mock && args.includes('--trace');
const sizeArg = args.find(arg => arg.startsWith('--size='));
const bounds = sizeArg?.slice(7).split('x').map(Number);
if (bounds && (bounds.length !== 2 || bounds.some(n => !Number.isInteger(n) || n < 320 || n > 4096))) throw new Error('Expected --size=900x640');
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
if (bounds) writeFileSync(join(home, 'window.json'), JSON.stringify({ state: 'windowed', bounds: [20, 20, ...bounds] }));
mkdirSync(assets, { recursive: true });
cpSync(source, mod, { recursive: true });
cpSync(join(source, "icons"), join(assets, "icons"), { recursive: true });
renameSync(join(mod, "main.js"), join(mod, "app.js"));
cpSync(drive, join(mod, "drive.js"));
if (mock) cpSync(join(here, "fixture.js"), join(mod, "fixture.js"));
writeFileSync(join(assets, "config.json"), JSON.stringify({
  node: process.execPath, runtime: runtimeMain, stateDir: state, runtimeName: `cih-live-${process.pid}`,
}));
writeFileSync(join(home, "settings.json"), JSON.stringify({ sounds: { enabled: false }, ...(args.includes("--dark") ? { theme: "graphite" } : {}) }));
writeFileSync(join(home, "shared.json"), JSON.stringify({ "frame.welcomed": "skipped" })); // no first-run dialog over the page
const panel = args.includes("--panel");
const liveLayout = { id: "root", type: "row", children: [{ id: "chat", type: "block", content: { mod: "cih-live" } }] };
if (panel) {
  const shipped = join(homedir(), ".config", "herdr-app");
  const launcher = join(home, "mods", "cih-launcher");
  mkdirSync(launcher);
  cpSync(join(source, "launcher.js"), join(launcher, "main.js"));
  writeFileSync(join(launcher, "mod.json"), '{"place":"none"}');
  const tree = makePanelLayout(JSON.parse(readFileSync(join(shipped, "layouts", "main.json"), "utf8")));
  const stack = tree.children.find(node => node.id === "cih-workspace");
  stack.children[1].children[1].content.mod = "cih-live";
  Object.assign(liveLayout, tree);
}
writeFileSync(join(home, "layouts", "live.json"), JSON.stringify(liveLayout));
writeFileSync(join(mod, "main.js"), `
import App from "./app.js";
import drive from "./drive.js";
${mock ? 'import { installFixture } from "./fixture.js"; import { applyOps } from "./store.js";' : ''}
import { appHome, checking, readTextFile, writeTextFile } from "herdr";
export default class Live extends App {
  ${mock ? 'async boot() { this.applyFixtureOps = applyOps; installFixture(this); }' : ''}
  init(props, cx) {
    this.panelStats = { renders: 0, ms: 0, overlays:0, frames:[], errors:[] };
    super.init(props, cx);
    if (checking()) return;
    const lines = [];
    const log = (text) => lines.push(String(text));
    const wait = (ms) => new Promise((done) => this.viewCx.timer.after(ms, () => done()));
    const until = async (test, ms = 10000) => {
      for (const end = Date.now() + ms; Date.now() < end; await wait(1)) if (test()) return true;
      return false;
    };
    const patch = (ops) => {
      const key = this.selectedKey;
      if (this.fixture) return this.fixture.patch(key, ops);
      const state = this.stateByKey[key];
      if (!state) throw new Error("the open session has no state yet");
      this.onRuntimeEvent({ t: "event", event: "session.patch", key, epoch: state.epoch, from: state.rev, rev: state.rev + 1, ops }, this.viewCx);
    };
    let asked = 0;
    const ask = async (what, name) => { // live.mjs does it and answers with a file
      const file = appHome() + "/ask-" + ++asked;
      await writeTextFile(file + ".json", JSON.stringify({ what, name }), null);
      for (const end = Date.now() + 10000; Date.now() < end; await wait(30)) if ((await readTextFile(file + ".done")) !== null) return;
      throw new Error("no answer to " + what);
    };
    const shot = async (name) => { await wait(250); await ask("shot", name); };
    const killRuntime = () => ask("kill");
    cx.spawn(async () => {
      try {
        if (!(await until(() => this.state === "ready" || this.state === "error", 20000)) || this.state === "error")
          throw new Error("not ready: " + this.state + " " + this.error);
        await drive(this, { wait, log, until, panel: this.panelStats, patch, shot, killRuntime });
      } catch (error) {
        log("ERROR " + (error?.message ?? error) + " " + (error?.stack ?? ""));
      }
      if (${trace}) await writeTextFile(appHome() + '/frames.json', JSON.stringify(this.panelStats), null);
      for (const error of this.panelStats.errors) log('ERROR ' + error);
      await writeTextFile(appHome() + "/result.txt", lines.join("\\n") + "\\n", null);
    });
  }
  imageOverlay() {
    this.panelStats.overlays++;
    return super.imageOverlay();
  }
  rightPanel(cx) {
    const start = Date.now();
    let out;
    try { out = super.rightPanel(cx); }
    catch (e) { this.panelStats.errors.push([this.previewSeq, this.selectedKey, e.message, e.stack].join(' ')); throw e; }
    this.panelStats.renders++;
    this.panelStats.ms += Date.now() - start;
    if (${trace}) {
      const t = this.timeline;
      this.panelStats.frames.push({ seq:this.previewSeq, key:this.selectedKey, ms:Date.now()-start, top:t.top, h:t.viewH,
        count:t.shown.length, first:t.shown[0], last:t.shown.at(-1), error:this.error });
    }
    return out;
  }
}
`);

const env = { ...process.env, HERDR_APP_HOME: home, HERDR_APP_NO_UPDATE: "1" };
const app = (...argv) => spawnSync("herdr-app", argv, { env, encoding: "utf8" });
const runtime = mock ? null : spawn(process.execPath, [runtimeMain, "serve", "--state-dir", state, "--app-home", home], { stdio: ["ignore", "ignore", "inherit"] });
let windowProcess;
try {
  if (runtime) await until("the Runtime", () => existsSync(join(state, "runtime.json")), 10000);
  windowProcess = spawn("herdr-app", [], { env, stdio: "ignore" });
  await until("the window", () => app("do", "layout.switch", "--name", "live").status === 0, 20000);
  if (panel) {
    for (const child of ["cih-chat", "work", "cih-chat"]) {
      const switchResult = app("do", "layout.select", JSON.stringify({ stack: "cih-workspace", child }));
      if (switchResult.status !== 0) throw new Error(switchResult.stderr);
      await sleep(150);
    }
    const errors = JSON.parse(app("status").stdout).errors.filter(error => !error.startsWith("layout ubuntu26:") && !error.startsWith("mod chat-in-herdr: no mod folder"));
    if (errors.length) throw new Error(errors.join("\n"));
  }
  const result = join(home, "result.txt");
  mkdirSync(outDir, { recursive: true });
  let answered = 0;
  const answer = () => {
    const file = join(home, `ask-${answered + 1}`);
    if (!existsSync(file + ".json")) return;
    answered++;
    const { what, name: label } = JSON.parse(readFileSync(file + ".json", "utf8"));
    if (what === "shot") {
      const capture = app("shot", join(outDir, `${name}-${label}.png`));
      if (capture.status !== 0) throw new Error(capture.stderr);
      if (mock && ['sample-a','sample-b'].includes(label)) {
        mkdirSync(join(home, 'data'), { recursive:true });
        cpSync(join(outDir, `${name}-${label}.png`), join(home, 'data', `${label}.png`));
      }
    } else if (what === "kill" && runtime) runtime.kill();
    else throw new Error(`Unsupported live command: ${what}`);
    writeFileSync(file + ".done", "");
  };
  const errors = new Set();
  let samples = 0;
  const sample = () => {
    if (!trace) return;
    const status = app('status');
    if (status.status !== 0) throw new Error(status.stderr);
    samples++;
    for (const error of JSON.parse(status.stdout).errors ?? []) {
      if (!errors.has(error)) app('shot', join(outDir, name + '-error-' + errors.size + '.png'));
      errors.add(error);
    }
  };
  await until('the drive script', () => { answer(); sample(); return existsSync(result); }, trace ? 30000 : 120000);
  await sleep(300); // let the last state paint
  const shot = app("shot", join(outDir, name + ".png"));
  if (shot.status === 0) {
    const png = readFileSync(join(outDir, name + '.png'));
    console.log(`frame ${png.readUInt32BE(16)}x${png.readUInt32BE(20)} physical px`);
  }
  const text = readFileSync(result, "utf8");
  if (trace) {
    sample();
    const frames = JSON.parse(readFileSync(join(home,'frames.json'),'utf8'));
    writeFileSync(join(outDir,name + '-frames.json'),JSON.stringify({ ...frames, samples, hostErrors:[...errors] }));
    console.log({ samples, frames:frames.frames.length, hostErrors:[...errors].slice(0,4) });
    if (errors.size || frames.frames.some(f => f.error)) process.exitCode = 1;
  }
  writeFileSync(join(outDir, name + ".txt"), text);
  console.log(text + (shot.status === 0 ? shot.stdout.trim() : "no screenshot: " + shot.stderr));
  if (text.includes("ERROR ") || shot.status !== 0) process.exitCode = 1;
  if (keep) {
    console.log(`window kept open (HERDR_APP_HOME=${home}); Ctrl+C to close`);
    process.once("SIGINT", () => windowProcess.kill());
    await new Promise((done) => windowProcess.once("exit", done));
  }
} finally {
  windowProcess?.kill();
  runtime?.kill();
  // The mod starts another one, in a terminal of herdr-core, when the first ended.
  if (runtime) spawnSync("hc", ["kill", `cih-live-${process.pid}`], { stdio: "ignore" });
  await sleep(800);
  try {
    rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (error) {
    if (error.code !== "EPERM" && error.code !== "EBUSY") throw error;
    console.warn(`Windows still holds an isolated fixture handle: ${temp}`);
  }
}
