// P0 probe: Core starts the program, but its stdio is redirected to private
// named pipes created by this Node process (Windows local transport candidate).
import { randomUUID } from "node:crypto";
import net from "node:net";
import { fileURLToPath } from "node:url";
import { CoreConnection } from "../../packages/core-client/src/index.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class Pipe {
  readonly name: string;
  readonly server: net.Server;
  socket: net.Socket | null = null;
  private readonly waiters: Array<(socket: net.Socket) => void> = [];

  constructor(id: string, role: string) {
    this.name = `\\\\.\\pipe\\chat-in-herdr-p0-${id}-${role}`;
    this.server = net.createServer();
    this.server.on("connection", (socket) => {
      this.socket = socket;
      const waiter = this.waiters.shift();
      if (waiter) waiter(socket);
    });
  }

  listen(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.once("error", reject);
      this.server.listen(this.name, () => resolve());
    });
  }

  accepted(timeoutMs = 5000): Promise<net.Socket> {
    if (this.socket) return Promise.resolve(this.socket);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`${this.name} was not opened within ${timeoutMs}ms`)), timeoutMs);
      this.waiters.push((socket) => {
        clearTimeout(timer);
        resolve(socket);
      });
    });
  }

  close(): void {
    try {
      this.socket?.destroy();
    } catch {}
    try {
      this.server.close();
    } catch {}
  }
}

async function main(): Promise<void> {
  const id = randomUUID().slice(0, 8);
  const input = new Pipe(id, "in");
  const output = new Pipe(id, "out");
  const errors = new Pipe(id, "err");
  await Promise.all([input.listen(), output.listen(), errors.listen()]);

  const conn = await CoreConnection.open();
  const fixture = fileURLToPath(new URL("./echo-agent.js", import.meta.url));
  const node = process.execPath;
  // cmd.exe performs the redirection; Core still owns and starts the whole process tree.
  const line =
    `"${node}" "${fixture}" < ${input.name} > ${output.name} 2> ${errors.name}`;
  const started = await conn.run({
    line,
    cwd: process.cwd(),
    labels: { "chat-in-herdr.p0": id },
    name: `p0-pipe-${id}`,
    no_parent: true,
    no_notify: true,
  });
  console.log(JSON.stringify({ event: "started", address: started.address, line }));

  try {
    const [inSocket, outSocket, errSocket] = await Promise.all([
      input.accepted(),
      output.accepted(),
      errors.accepted(),
    ]);
    console.log(JSON.stringify({ event: "pipes-accepted" }));
    let received = "";
    let errText = "";
    outSocket.on("data", (chunk: Buffer) => {
      received += chunk.toString("utf8");
    });
    errSocket.on("data", (chunk: Buffer) => {
      errText += chunk.toString("utf8");
    });

    inSocket.write(JSON.stringify({ type: "hello", text: "你好", n: 1 }) + "\n");
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !received.includes('"seq":1')) await sleep(30);
    console.log(JSON.stringify({ event: "stdio", received, stderr: errText }));
  } finally {
    const killed = await conn.request("terminal.kill", { terminal: started.address }).catch((error: unknown) => ({
      error: String(error),
    }));
    console.log(JSON.stringify({ event: "killed", result: killed }));
    input.close();
    output.close();
    errors.close();
    conn.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
