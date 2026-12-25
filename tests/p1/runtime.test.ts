import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { PROTOCOL_VERSION } from "../../packages/protocol/src/index.js";
import { AlreadyRunningError, readInstanceRecord } from "../../packages/runtime/src/instance.js";
import { startRuntime } from "../../packages/runtime/src/server.js";

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "chat-in-herdr-test-"));
}

interface Client {
  ws: WebSocket;
  next(predicate?: (msg: any) => boolean, timeoutMs?: number): Promise<any>;
  request(op: string, extra?: Record<string, unknown>): Promise<any>;
  close(): Promise<void>;
}

function connect(port: number, token: string, options: { origin?: string; badToken?: string } = {}): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = options.origin
      ? new WebSocket(`ws://127.0.0.1:${port}/`, { origin: options.origin })
      : new WebSocket(`ws://127.0.0.1:${port}/`);
    const queue: any[] = [];
    const waiters: Array<{ predicate: (m: any) => boolean; resolve: (m: any) => void }> = [];
    ws.on("message", (data) => {
      const msg = JSON.parse(String(data));
      const index = waiters.findIndex((w) => w.predicate(msg));
      if (index >= 0) waiters.splice(index, 1)[0]!.resolve(msg);
      else queue.push(msg);
    });
    ws.on("error", reject);
    ws.on("open", () => {
      ws.send(JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, token: options.badToken ?? token, client: "test" }));
      const next = (predicate: (m: any) => boolean = () => true, timeoutMs = 5000): Promise<any> => {
        const qi = queue.findIndex(predicate);
        if (qi >= 0) return Promise.resolve(queue.splice(qi, 1)[0]);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error("timed out waiting for server message")), timeoutMs);
          waiters.push({
            predicate,
            resolve: (m) => {
              clearTimeout(timer);
              res(m);
            },
          });
        });
      };
      next((m) => m.t === "welcome").then(
        (welcome) => {
          let seq = 0;
          resolve({
            ws,
            next,
            request: async (op, extra = {}) => {
              const id = `c${++seq}`;
              ws.send(JSON.stringify({ t: "req", id, op, ...extra }));
              const res = await next((m) => m.t === "res" && m.id === id);
              if (!res.ok) throw Object.assign(new Error(res.error.message), { code: res.error.code });
              return res.data;
            },
            close: () =>
              new Promise<void>((res) => {
                if (ws.readyState === WebSocket.CLOSED) return res();
                ws.once("close", () => res());
                ws.close();
              }),
          });
        },
        reject,
      );
    });
  });
}

test("runtime is single-instance, authenticated and shares its server across clients", async () => {
  const stateDir = await tempDir();
  let first: Awaited<ReturnType<typeof startRuntime>> | null = null;
  let c1: Client | null = null;
  let c2: Client | null = null;
  try {
    first = await startRuntime({ stateDir, idleMs: 60_000 });
    const record = await readInstanceRecord(stateDir);
    assert.ok(record);
    assert.equal(record.port, first.record.port);
    assert.equal(record.pid, process.pid);

    await assert.rejects(() => startRuntime({ stateDir, idleMs: 60_000 }), AlreadyRunningError);

    c1 = await connect(first.record.port, first.record.token);
    c2 = await connect(first.record.port, first.record.token);
    const status = await c1.request("status");
    assert.equal(status.clients, 2);
    assert.equal((await c2.request("ping")).now > 0, true);

    const rejected = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${first!.record.port}/`);
      ws.on("open", () => ws.send(JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, token: "wrong" })));
      ws.on("close", (code) => resolve(code));
      ws.on("error", () => {});
    });
    assert.equal(rejected, 1008);

    const rejectedOrigin = await new Promise<number>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${first!.record.port}/`, { origin: "https://evil.example" });
      ws.on("open", () => ws.send(JSON.stringify({ t: "hello", v: PROTOCOL_VERSION, token: first!.record.token })));
      ws.on("close", (code) => resolve(code));
      ws.on("error", () => {});
    });
    assert.equal(rejectedOrigin, 1008);

    await c1.close();
    await c2.close();
    c1 = null;
    c2 = null;
    for (let i = 0; i < 50 && first.clientCount() > 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(first.clientCount(), 0);
  } finally {
    await c1?.close();
    await c2?.close();
    await first?.close();
    await rm(stateDir, { recursive: true, force: true });
  }
});

test("idle runtime exits, cleans its instance record, and releases the lock", async () => {
  const stateDir = await tempDir();
  try {
    const runtime = await startRuntime({ stateDir, idleMs: 80 });
    await assert.rejects(() => startRuntime({ stateDir, idleMs: 80 }), AlreadyRunningError);
    await Promise.race([
      runtime.waitForExit(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("runtime did not exit when idle")), 3000)),
    ]);
    assert.equal(await readInstanceRecord(stateDir), null);
    const again = await startRuntime({ stateDir, idleMs: 60_000 });
    await again.close();
  } finally {
    await rm(stateDir, { recursive: true, force: true });
  }
});
