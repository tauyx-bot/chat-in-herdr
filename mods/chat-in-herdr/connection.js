// Runtime connection helpers, kept free of View/GPUI state.
import { stateDirFromHome, parseJson } from "./store.js";

export async function readConfig({ appHome, readTextFile, mod }) {
  const cfg = parseJson(await readTextFile(`${appHome()}/mods/${mod}/config.json`)) ?? {};
  return {
    stateDir: cfg.stateDir || stateDirFromHome(appHome),
    node: cfg.node || "node",
    runtime: cfg.runtime || `${appHome()}/mods/${mod}/runtime/main.js`,
    name: cfg.runtimeName || "chat-in-herdr-runtime",
    buildId: cfg.buildId || null,
  };
}

export async function readRecord(stateDir, readTextFile) {
  return parseJson(await readTextFile(`${stateDir}/runtime.json`));
}

export async function connectRuntime({ record, expectedBuildId, protocol, openLink }) {
  if (!record.tcpPort) throw Object.assign(new Error("Runtime 版本过期"), { stale: true });
  const ws = await openLink(record.tcpPort);
  await ws.send({ t: "hello", v: protocol, token: record.token, client: "mod" });
  const welcome = parseJson((await ws.next())?.[0]);
  if (!welcome || welcome.t !== "welcome") {
    ws.close();
    if (expectedBuildId && record.buildId && record.buildId !== expectedBuildId) {
      const error = new Error("Runtime 版本过期");
      error.stale = true;
      throw error;
    }
    throw new Error("Runtime 拒绝了连接");
  }
  if (welcome.ok === false) {
    ws.close();
    const error = new Error("协议不兼容，请重新安装");
    error.protocol = true;
    throw error;
  }
  if (expectedBuildId && welcome.buildId !== expectedBuildId) {
    ws.close();
    const error = new Error("Runtime 版本过期");
    error.stale = true;
    throw error;
  }
  return { ws, welcome };
}

/**
 * connectRuntime that gives up after `ms`: Windows takes about two seconds to
 * refuse a port nobody listens on, far longer than a live Runtime needs to answer.
 */
export function connectWithin(options, ms, wait) {
  let late = false;
  const connecting = connectRuntime(options);
  connecting.then((out) => late && out.ws.close(), () => {});
  return Promise.race([
    connecting,
    wait(ms).then(() => {
      late = true;
      throw new Error("Runtime 没有响应");
    }),
  ]);
}

export async function stopOwnRuntime(cfg, { terminals, hc }) {
  try {
    for (const terminal of terminals()) {
      if (terminal?.name !== cfg.name || terminal?.state !== "live") continue;
      const argv = Array.isArray(terminal.argv) ? terminal.argv : [];
      const ours = argv.some((value) => {
        const text = String(value).replace(/\\/g, "/").toLowerCase();
        return text.includes("chat-in-herdr") && /packages\/runtime\/src\/main\.js$/.test(text);
      });
      if (argv.length && !ours) continue;
      await hc(["kill", terminal.address]).catch(() => {});
    }
  } catch {}
}
