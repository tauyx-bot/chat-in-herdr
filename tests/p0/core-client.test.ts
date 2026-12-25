import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  CoreConnection,
  FrameParser,
  LocalPipeProcess,
  RemotePtyProcess,
  encodeFrame,
  Kind,
  type Frame,
} from "../../packages/core-client/src/index.js";

const fixture = fileURLToPath(new URL("../../scripts/p0/echo-agent.js", import.meta.url));

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("framed wire round-trips and handles split chunks", () => {
  const one = encodeFrame(0, Kind.DATA, Buffer.from('{"a":1}'));
  const two = encodeFrame(7, Kind.CLOSE, Buffer.from("{}"));
  const parser = new FrameParser();
  const frames: Frame[] = [];
  for (const byte of Buffer.concat([one, two])) {
    frames.push(...parser.push(Buffer.from([byte])));
  }
  assert.equal(frames.length, 2);
  assert.equal(frames[0]!.channel, 0);
  assert.equal(frames[0]!.kind, Kind.DATA);
  assert.equal(frames[0]!.payload.toString("utf8"), '{"a":1}');
  assert.equal(frames[1]!.channel, 7);
  assert.equal(frames[1]!.kind, Kind.CLOSE);
  assert.equal(parser.bufferedBytes, 0);
});

test("Core starts a local program and private named pipes carry clean JSONL", async () => {
  const conn = await CoreConnection.open();
  let proc: LocalPipeProcess | null = null;
  try {
    proc = await LocalPipeProcess.start(conn, {
      commandLine: `"${process.execPath}" "${fixture}"`,
      cwd: process.cwd(),
      name: `p0-test-${Date.now()}`,
    });
    const lines: string[] = [];
    const waiters: Array<() => void> = [];
    proc.onLine((line) => {
      lines.push(line);
      for (const w of waiters.splice(0)) w();
    });
    const waitFor = async (predicate: (msg: any) => boolean, timeoutMs = 15_000): Promise<any> => {
      const deadline = Date.now() + timeoutMs;
      for (;;) {
        for (const line of lines) {
          try {
            const msg = JSON.parse(line);
            if (predicate(msg)) return msg;
          } catch {}
        }
        if (Date.now() > deadline) throw new Error(`timed out; lines=${lines.length}`);
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, 50);
        });
      }
    };
    assert.equal((await waitFor((m) => m.type === "ready")).type, "ready");

    const large = "汉".repeat(400_000); // ~1.2 MiB UTF-8 payload, over the 1 MiB target
    proc.writeLine({ type: "hello", text: "你好", n: 1 });
    const first = await waitFor((m) => m.type === "echo" && m.seq === 1);
    assert.deepEqual(first.received, { type: "hello", text: "你好", n: 1 });

    proc.writeLine({ type: "large", n: 2, text: large });
    const second = await waitFor((m) => m.type === "echo" && m.seq === 2, 30_000);
    assert.equal(second.received.text.length, large.length);
    assert.equal(second.received.text, large);
    assert.equal(proc.stderrTail, "");
  } finally {
    await proc?.close();
    conn.close();
  }
});

test(
  "terminal.attach is terminal output, not lossless stdio",
  { skip: process.platform !== "win32" },
  async () => {
    const conn = await CoreConnection.open();
    let address: string | null = null;
    try {
      const started = await conn.run({
        argv: [process.execPath, fixture],
        cwd: process.cwd(),
        labels: { "chat-in-herdr.p0": `attach-${Date.now()}` },
        no_parent: true,
        no_notify: true,
      });
      address = started.address;
      await sleep(700);
      const stream = await conn.attach({ terminal: address, cols: 120, rows: 40, history: 0 });
      let raw = "";
      stream.onData((bytes) => {
        raw += bytes.toString("utf8");
      });
      await sleep(200);
      stream.write(JSON.stringify({ type: "hello", text: "你好", n: 1 }) + "\r");
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline && !raw.includes('"seq":1')) await sleep(50);
      assert.ok(raw.includes('"seq":1'), "the echo program should have answered");
      // Document the observed pollution that makes attach unsuitable as raw stdio.
      assert.ok(raw.includes("\u001b["), "expected terminal cursor/paint control sequences");
      assert.ok(raw.includes("\r\n"), "expected PTY CRLF translation");
      assert.ok(!raw.startsWith('{"type":"ready"'), "attach must not be treated as raw stdout");
      stream.close();
      await sleep(100);
    } finally {
      if (address) await conn.request("terminal.kill", { terminal: address }).catch(() => {});
      conn.close();
    }
  },
);

test(
  "remote Core terminal in raw mode carries clean JSONL for Codex (manual gate)",
  { skip: !process.env.CHAT_IN_HERDR_P0_REMOTE },
  async () => {
    const machine = process.env.CHAT_IN_HERDR_P0_REMOTE!;
    const conn = await CoreConnection.open();
    let proc: RemotePtyProcess | null = null;
    try {
      proc = await RemotePtyProcess.start(conn, {
        machine,
        command: "codex app-server",
        name: `p0-remote-${Date.now()}`,
        cols: 120,
        rows: 40,
      });
      const lines: string[] = [];
      proc.onLine((line) => lines.push(line));
      const waitForId = async (id: number, timeoutMs = 20_000): Promise<any> => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          for (const line of lines) {
            try {
              const msg = JSON.parse(line);
              if (msg.id === id) return msg;
            } catch {}
          }
          await sleep(50);
        }
        throw new Error(`timed out waiting for id ${id}`);
      };
      proc.writeLine({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          clientInfo: { name: "chat-in-herdr-p0", title: "Chat in Herdr P0", version: "0.0.0" },
          capabilities: { experimentalApi: true },
        },
      });
      const init = await waitForId(1);
      assert.ok(init.result?.userAgent, "initialize should return a user agent");
      proc.writeLine({ jsonrpc: "2.0", method: "initialized" });
      proc.writeLine({ jsonrpc: "2.0", id: 2, method: "thread/list", params: { limit: 1, sortKey: "updated_at" } });
      const list = await waitForId(2);
      assert.ok(Array.isArray(list.result?.data), "thread/list should return an array");
    } finally {
      await proc?.close();
      conn.close();
    }
  },
);
