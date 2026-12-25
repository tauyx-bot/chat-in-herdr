// P0 probe: a remote Agent launched by Core inside a terminal. The shell waits
// for the first attach, switches the PTY to raw/no-echo, then execs the real
// official Agent stdio protocol on the terminal stream.
import { randomUUID } from "node:crypto";
import { CoreConnection } from "../../packages/core-client/src/index.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const machine = process.argv[2] ?? "ubuntu26";
  const conn = await CoreConnection.open();
  const id = randomUUID().slice(0, 8);
  const name = `p0-remote-${id}`;
  const line =
    "printf 'READY\\n'; read -r _; stty raw -echo; exec codex app-server 2>/dev/null";
  const started = await conn.run({
    on: machine,
    line,
    labels: { "chat-in-herdr.p0": id },
    name,
    no_parent: true,
    no_notify: true,
  });
  console.log(JSON.stringify({ event: "started", address: started.address, argv: started.argv }));
  let raw = Buffer.alloc(0);
  try {
    const stream = await conn.attach({ terminal: started.address, cols: 120, rows: 40, history: 0 });
    stream.onData((bytes) => {
      raw = Buffer.concat([raw, bytes]);
    });
    stream.onClose((info) => console.log(JSON.stringify({ event: "stream-closed", info })));

    const readyDeadline = Date.now() + 5000;
    while (Date.now() < readyDeadline && !raw.toString("utf8").includes("READY")) await sleep(50);
    console.log(JSON.stringify({ event: "ready-paint", text: raw.toString("utf8").slice(0, 240) }));

    // Consume the shell's read; then it sets raw mode and execs codex.
    stream.write("go\r");
    const startDeadline = Date.now() + 8000;
    while (Date.now() < startDeadline) {
      const text = raw.toString("utf8");
      const brace = text.indexOf('{"jsonrpc"');
      if (brace >= 0) break;
      await sleep(50);
    }
    console.log(JSON.stringify({ event: "post-go-raw", text: raw.toString("utf8").slice(0, 600) }));

    const sendRequest = (obj: unknown) => stream.write(JSON.stringify(obj) + "\n");
    sendRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        clientInfo: { name: "chat-in-herdr-p0", title: "Chat in Herdr P0", version: "0.0.0" },
        capabilities: { experimentalApi: true },
      },
    });
    const waitJsonId = async (wanted: number, timeoutMs = 20_000): Promise<any> => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        const text = raw.toString("utf8");
        for (const line of text.split("\n")) {
          if (!line.trim().startsWith("{")) continue;
          try {
            const msg = JSON.parse(line.replace(/\r$/, ""));
            if (msg.id === wanted) return msg;
          } catch {}
        }
        await sleep(50);
      }
      throw new Error(`timed out waiting for JSON-RPC id ${wanted}; raw tail: ${JSON.stringify(raw.toString("utf8").slice(-600))}`);
    };
    const init = await waitJsonId(1);
    console.log(JSON.stringify({ event: "initialize", reply: init.error ? { error: init.error } : { userAgent: init.result?.userAgent } }));
    sendRequest({ jsonrpc: "2.0", method: "initialized" });
    sendRequest({ jsonrpc: "2.0", id: 2, method: "thread/list", params: { limit: 3, sortKey: "updated_at" } });
    const list = await waitJsonId(2);
    console.log(JSON.stringify({ event: "thread-list", reply: list.error ? { error: list.error } : { count: list.result?.data?.length ?? null } }));
    stream.close();
    await sleep(200);
  } finally {
    const killed = await conn.request("terminal.kill", { terminal: started.address }).catch((error: unknown) => ({ error: String(error) }));
    console.log(JSON.stringify({ event: "killed", result: killed }));
    conn.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
