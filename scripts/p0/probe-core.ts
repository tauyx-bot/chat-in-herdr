// P0 probe: persistent Core connection, launch a test program, attach, send a line,
// report the raw bytes the Core stream delivers.
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { CoreConnection } from "../../packages/core-client/src/index.js";

function escaped(buf: Buffer): string {
  return JSON.stringify(buf.toString("utf8"));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const conn = await CoreConnection.open();
  console.log(
    JSON.stringify({
      event: "hello",
      core: conn.hello.core,
      version: conn.hello.version,
      generation: conn.hello.generation,
      framed: conn.hello.framed,
      features: conn.hello.features,
    }),
  );

  const labelKey = "chat-in-herdr.p0";
  const labelValue = randomUUID().slice(0, 8);
  const name = `p0-${labelValue}`;
  const fixture = fileURLToPath(new URL("./echo-agent.js", import.meta.url));
  const started = await conn.run({
    argv: [process.execPath, fixture],
    cwd: process.cwd(),
    labels: { [labelKey]: labelValue },
    name,
    no_parent: true,
    no_notify: true,
    outlive_parent: false,
  });
  console.log(JSON.stringify({ event: "started", ...started }));
  const address = started.address;

  try {
    await sleep(900);
    const listed = await conn.list({ [labelKey]: labelValue });
    console.log(JSON.stringify({ event: "listed", terminals: listed.terminals.map((t) => ({ address: t.address, state: t.state, argv: t.argv })) }));

    const stream = await conn.attach({ terminal: address, cols: 120, rows: 40, history: 0 });
    console.log(JSON.stringify({ event: "attached", channel: stream.channel, automatic_input: stream.attach.automatic_input }));
    let raw = Buffer.alloc(0);
    stream.onData((bytes) => {
      raw = Buffer.concat([raw, bytes]);
    });
    stream.onClose((info) => console.log(JSON.stringify({ event: "stream-closed", info })));

    await sleep(300);
    console.log(JSON.stringify({ event: "paint", bytes: raw.length, text: escaped(raw) }));

    raw = Buffer.alloc(0);
    // A terminal's line discipline submits on CR, not LF.
    stream.write(JSON.stringify({ type: "hello", text: "你好", n: 1 }) + "\r");
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !raw.toString("utf8").includes('"seq":1')) {
      await sleep(50);
    }
    console.log(JSON.stringify({ event: "after-send", bytes: raw.length, text: escaped(raw) }));

    stream.close();
    await sleep(200);
  } finally {
    const killed = await conn.request("terminal.kill", { terminal: address }).catch((error: unknown) => ({
      error: String(error),
    }));
    console.log(JSON.stringify({ event: "killed", result: killed }));
    conn.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
