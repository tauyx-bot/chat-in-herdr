import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { LineSocket } from "../line-socket.js";
import { PROTOCOL_VERSION } from "../../packages/protocol/src/index.js";
import { startRuntime } from "../../packages/runtime/src/server.js";
import { renderMathBatch } from "../../packages/renderer/src/math.js";

test("MathJax renders numbered boxed formula to a cached appHome-relative SVG", async () => {
  const appHome = await mkdtemp(join(tmpdir(), "cip-apphome-"));
  try {
    const source = "\\boxed{c=\\frac{b^2-k}{a}}\\tag{6}";
    const first = renderMathBatch([{ source, display: true, ink: "#222222" }], appHome);
    assert.equal(first.length, 1);
    const result = first[0];
    assert.ok(result, "formula should render");
    assert.ok(result!.w > 0 && result!.h > 0);
    assert.equal(result!.path.startsWith("mods/chat-in-herdr/math-cache/"), true);
    const file = join(appHome, result!.path);
    assert.equal(existsSync(file), true);
    const svg = await readFile(file, "utf8");
    assert.match(svg, /<svg[^>]*width="\d+"[^>]*height="\d+"/);
    assert.equal(svg.includes("data-mjx-error"), false);

    const second = renderMathBatch([{ source, display: true, ink: "#222222" }], appHome);
    assert.deepEqual(second[0], result);
  } finally {
    await rm(appHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("invalid or oversized formula returns null instead of throwing", async () => {
  const appHome = await mkdtemp(join(tmpdir(), "cip-apphome-"));
  try {
    const out = renderMathBatch([{ source: "x".repeat(6001), display: false }, { source: "\\frac{1}{", display: false }], appHome);
    assert.equal(out[0], null);
    assert.equal(out.length, 2);
  } finally {
    await rm(appHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("runtime render.math returns cached SVG paths for the Mod", async () => {
  const appHome = await mkdtemp(join(tmpdir(), "cip-apphome-"));
  const stateDir = await mkdtemp(join(tmpdir(), "cip-state-"));
  let runtime: Awaited<ReturnType<typeof startRuntime>> | null = null;
  try {
    runtime = await startRuntime({ stateDir, appHome, idleMs: 60_000 });
    const ws = new LineSocket(runtime.record.tcpPort);
    const messages: any[] = [];
    ws.on("message", (data) => messages.push(JSON.parse(String(data))));
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    ws.send(JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, token: runtime.record.token, client: "test" }));
    const waitFor = async (predicate: (message: any) => boolean): Promise<any> => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const found = messages.find(predicate);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("timed out waiting for runtime message");
    };
    await waitFor((message) => message.t === "welcome");
    ws.send(
      JSON.stringify({
        t: "req",
        id: "m1",
        op: "render.math",
        items: [{ source: "\\frac{a}{b}", display: false, ink: "#222222" }],
      }),
    );
    const response = await waitFor((message) => message.t === "res" && message.id === "m1");
    assert.equal(response.ok, true);
    const svg = response.data.svgs[0];
    assert.ok(svg && svg.w > 0 && svg.h > 0);
    assert.equal(existsSync(join(appHome, svg.path)), true);
    ws.close();
    await runtime.close();
    runtime = null;
  } finally {
    await runtime?.close();
    await rm(appHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await rm(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
