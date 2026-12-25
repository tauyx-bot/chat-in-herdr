// P0 probe: Core starts the official Agent CLI with its stdio redirected to
// private local named pipes; we perform only read-only handshake/history calls.
import { randomUUID } from "node:crypto";
import net from "node:net";
import { CoreConnection } from "../../packages/core-client/src/index.js";

type Provider = "codex" | "pi" | "cursor";

interface PipeServer {
  name: string;
  server: net.Server;
  socket: net.Socket | null;
  accepted(timeoutMs?: number): Promise<net.Socket>;
  close(): void;
}

function makePipe(id: string, role: string): PipeServer {
  const name = `\\\\.\\pipe\\chat-in-herdr-p0-${id}-${role}`;
  const server = net.createServer();
  const waiters: Array<(socket: net.Socket) => void> = [];
  let socket: net.Socket | null = null;
  server.on("connection", (sock) => {
    socket = sock;
    const waiter = waiters.shift();
    if (waiter) waiter(sock);
  });
  const p: PipeServer = {
    name,
    server,
    get socket() {
      return socket;
    },
    accepted(timeoutMs = 8000) {
      if (socket) return Promise.resolve(socket);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`${name} not opened in ${timeoutMs}ms`)), timeoutMs);
        waiters.push((sock) => {
          clearTimeout(timer);
          resolve(sock);
        });
      });
    },
    close() {
      try {
        socket?.destroy();
      } catch {}
      try {
        server.close();
      } catch {}
    },
  };
  return p;
}

function listenPipe(p: PipeServer): Promise<void> {
  return new Promise((resolve, reject) => {
    p.server.once("error", reject);
    p.server.listen(p.name, () => resolve());
  });
}

class JsonLineChannel {
  private buffer = "";
  readonly lines: string[] = [];
  private listeners: Array<(line: string) => void> = [];
  constructor(socket: net.Socket) {
    socket.on("data", (chunk: Buffer) => {
      this.buffer += chunk.toString("utf8");
      for (;;) {
        const nl = this.buffer.indexOf("\n");
        if (nl < 0) break;
        const line = this.buffer.slice(0, nl).replace(/\r$/, "");
        this.buffer = this.buffer.slice(nl + 1);
        if (!line.trim()) continue;
        this.lines.push(line);
        for (const listener of this.listeners) listener(line);
      }
    });
  }
  write(obj: unknown): void {
    (this.socket as net.Socket).write(JSON.stringify(obj) + "\n");
  }
  private socket!: net.Socket;
  onLine(listener: (line: string) => void): void {
    this.listeners.push(listener);
  }
  setSocket(socket: net.Socket): void {
    this.socket = socket;
  }
  waitFor(predicate: (msg: any) => boolean, timeoutMs = 25_000): Promise<any> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out waiting for reply; got ${this.lines.length} lines`)), timeoutMs);
      const check = (line: string) => {
        let msg: any;
        try {
          msg = JSON.parse(line);
        } catch {
          return;
        }
        if (predicate(msg)) {
          clearTimeout(timer);
          resolve(msg);
        }
      };
      for (const line of this.lines) check(line);
      this.listeners.push(check);
    });
  }
}

const COMMANDS: Record<Provider, string> = {
  codex: "codex app-server",
  pi: "pi --mode rpc",
  cursor: "cursor-agent acp",
};

async function probe(conn: CoreConnection, provider: Provider): Promise<Record<string, unknown>> {
  const id = randomUUID().slice(0, 8);
  const input = makePipe(id, "in");
  const output = makePipe(id, "out");
  const errors = makePipe(id, "err");
  await Promise.all([listenPipe(input), listenPipe(output), listenPipe(errors)]);
  const line = `${COMMANDS[provider]} < ${input.name} > ${output.name} 2> ${errors.name}`;
  const started = await conn.run({
    line,
    cwd: process.cwd(),
    labels: { "chat-in-herdr.p0": id },
    name: `p0-${provider}-${id}`,
    no_parent: true,
    no_notify: true,
  });
  let stderrText = "";
  try {
    const [inSock, outSock, errSock] = await Promise.all([input.accepted(), output.accepted(), errors.accepted()]);
    errSock.on("data", (chunk: Buffer) => {
      stderrText = (stderrText + chunk.toString("utf8")).slice(-4000);
    });
    const channel = new JsonLineChannel(outSock);
    channel.setSocket(inSock);

    if (provider === "codex") {
      channel.write({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          clientInfo: { name: "chat-in-herdr-p0", title: "Chat in Herdr P0", version: "0.0.0" },
          capabilities: { experimentalApi: true },
        },
      });
      const init = await channel.waitFor((m) => m.id === 1);
      channel.write({ jsonrpc: "2.0", method: "initialized" });
      channel.write({ jsonrpc: "2.0", id: 2, method: "thread/list", params: { limit: 3, sortKey: "updated_at" } });
      const list = await channel.waitFor((m) => m.id === 2);
      return {
        provider,
        address: started.address,
        initialize: init.error ? { error: init.error } : { userAgent: init.result?.userAgent },
        threadCount: Array.isArray(list.result?.data) ? list.result.data.length : null,
        listError: list.error ?? null,
        malformedLines: channel.lines.filter((l) => { try { JSON.parse(l); return false; } catch { return true; } }).length,
        stderrTail: stderrText.slice(-500),
      };
    }
    if (provider === "pi") {
      channel.write({ id: "p0-1", type: "get_state" });
      const state = await channel.waitFor((m) => m.id === "p0-1");
      return {
        provider,
        address: started.address,
        stateKeys: state.result && typeof state.result === "object" ? Object.keys(state.result) : null,
        success: state.success ?? null,
        error: state.error ?? null,
        lines: channel.lines.slice(0, 3).map((l) => l.slice(0, 160)),
        malformedLines: channel.lines.filter((l) => { try { JSON.parse(l); return false; } catch { return true; } }).length,
        stderrTail: stderrText.slice(-500),
      };
    }
    channel.write({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "chat-in-herdr-p0", version: "0.0.0" },
      },
    });
    const init = await channel.waitFor((m) => m.id === 1);
    channel.write({ jsonrpc: "2.0", id: 2, method: "session/list", params: {} });
    const list = await channel.waitFor((m) => m.id === 2);
    return {
      provider,
      address: started.address,
      initialize: init.error ? { error: init.error } : { agentInfo: init.result?.agentInfo, protocolVersion: init.result?.protocolVersion },
      sessionCount: Array.isArray(list.result?.sessions) ? list.result.sessions.length : null,
      listError: list.error ?? null,
      malformedLines: channel.lines.filter((l) => { try { JSON.parse(l); return false; } catch { return true; } }).length,
      stderrTail: stderrText.slice(-500),
    };
  } finally {
    await conn.request("terminal.kill", { terminal: started.address }).catch(() => {});
    input.close();
    output.close();
    errors.close();
  }
}

async function main(): Promise<void> {
  const requested = (process.argv.slice(2) as Provider[]).filter((p) => p in COMMANDS);
  const providers: Provider[] = requested.length ? requested : ["codex", "pi", "cursor"];
  const conn = await CoreConnection.open();
  try {
    for (const provider of providers) {
      try {
        const result = await probe(conn, provider);
        console.log(JSON.stringify(result));
      } catch (error) {
        console.log(JSON.stringify({ provider, error: error instanceof Error ? error.message : String(error) }));
      }
    }
  } finally {
    conn.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
