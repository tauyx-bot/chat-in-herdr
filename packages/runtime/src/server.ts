import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import {
  PROTOCOL_VERSION,
  isClientHello,
  isClientRequest,
  isObject,
  type ServerResponse,
} from "../../protocol/src/index.js";
import {
  AlreadyRunningError,
  acquireInstanceLock,
  defaultStateDir,
  ensureStateDir,
  newInstanceRecord,
  removeInstanceRecordIfOwned,
  writeInstanceRecord,
  type InstanceLock,
  type InstanceRecord,
} from "./instance.js";

export interface RuntimeOptions {
  stateDir?: string;
  idleMs?: number;
  port?: number;
  log?: (message: string) => void;
}

export interface RuntimeHandle {
  record: InstanceRecord;
  runtimeId: string;
  epoch: string;
  close(): Promise<void>;
  waitForExit(): Promise<void>;
  clientCount(): number;
}

export class RuntimeServer {
  readonly stateDir: string;
  readonly idleMs: number;
  private readonly log: (message: string) => void;
  private readonly lock: InstanceLock;
  private readonly wss: WebSocketServer;
  private readonly allSockets = new Set<WebSocket>();
  private readonly clients = new Set<WebSocket>();
  private readonly epoch = randomUUID();
  private readonly runtimeId = randomUUID();
  private idleTimer: NodeJS.Timeout | null = null;
  private closed = false;
  private closeResolve!: () => void;
  private readonly closedPromise: Promise<void>;
  readonly record: InstanceRecord;

  private constructor(
    stateDir: string,
    idleMs: number,
    lock: InstanceLock,
    wss: WebSocketServer,
    port: number,
    log: (message: string) => void,
  ) {
    this.stateDir = stateDir;
    this.idleMs = idleMs;
    this.lock = lock;
    this.wss = wss;
    this.log = log;
    this.record = newInstanceRecord(port, randomBytes(32).toString("hex"), this.runtimeId, this.epoch, stateDir);
    this.closedPromise = new Promise((resolve) => {
      this.closeResolve = resolve;
    });
  }

  static async start(options: RuntimeOptions = {}): Promise<RuntimeServer> {
    const stateDir = options.stateDir ?? defaultStateDir();
    await ensureStateDir(stateDir);
    const lock = await acquireInstanceLock(stateDir);
    let wss: WebSocketServer | null = null;
    try {
      wss = new WebSocketServer({
        host: "127.0.0.1",
        port: options.port ?? 0,
        perMessageDeflate: false,
        maxPayload: 32 * 1024 * 1024,
      });
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error);
        wss!.once("error", onError);
        wss!.once("listening", () => {
          wss!.off("error", onError);
          resolve();
        });
      });
      const address = wss.address();
      if (!address || typeof address === "string") throw new Error("runtime WebSocket server has no TCP address");
      const server = new RuntimeServer(stateDir, options.idleMs ?? 10 * 60_000, lock, wss, address.port, options.log ?? (() => {}));
      await writeInstanceRecord(stateDir, server.record);
      wss.on("connection", (socket, req) => server.onConnection(socket, req));
      server.scheduleIdle();
      return server;
    } catch (error) {
      try {
        await new Promise<void>((resolve) => (wss ? wss.close(() => resolve()) : resolve()));
      } catch {}
      await lock.release();
      throw error;
    }
  }

  private onConnection(socket: WebSocket, req: { headers: Record<string, string | string[] | undefined> }): void {
    if (req.headers.origin) {
      socket.close(1008, "origin not allowed");
      return;
    }
    this.allSockets.add(socket);
    let authenticated = false;
    const authTimer = setTimeout(() => {
      if (!authenticated) socket.close(1008, "hello timeout");
    }, 5_000);
    authTimer.unref?.();

    socket.on("message", (data) => {
      let message: unknown;
      try {
        message = JSON.parse(String(data));
      } catch {
        socket.close(1008, "invalid json");
        return;
      }
      if (!authenticated) {
        if (!isClientHello(message) || message.v !== PROTOCOL_VERSION || !this.tokenMatches(message.token)) {
          socket.close(1008, "authentication failed");
          return;
        }
        authenticated = true;
        clearTimeout(authTimer);
        this.clients.add(socket);
        this.clearIdle();
        this.send(socket, {
          t: "welcome",
          v: PROTOCOL_VERSION,
          protocol: PROTOCOL_VERSION,
          runtimeId: this.runtimeId,
          epoch: this.epoch,
          pid: process.pid,
        });
        return;
      }
      if (isClientRequest(message)) {
        this.onRequest(socket, message.id, message.op, message).catch((error) => {
          this.send(socket, {
            t: "res",
            id: message.id,
            ok: false,
            error: { code: "internal", message: error instanceof Error ? error.message : "internal error" },
          });
        });
        return;
      }
      if (isObject(message) && message.t === "ack") return;
      socket.close(1008, "invalid message");
    });
    socket.on("close", () => {
      clearTimeout(authTimer);
      this.allSockets.delete(socket);
      this.clients.delete(socket);
      if (this.clients.size === 0) this.scheduleIdle();
    });
    socket.on("error", () => {});
  }

  private tokenMatches(token: string): boolean {
    const a = Buffer.from(token, "utf8");
    const b = Buffer.from(this.record.token, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private send(socket: WebSocket, message: ServerResponse | Record<string, unknown>): void {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  private async onRequest(socket: WebSocket, id: string, op: string, request: Record<string, unknown>): Promise<void> {
    const reply = (data?: unknown): void => this.send(socket, { t: "res", id, ok: true, ...(data === undefined ? {} : { data }) });
    const fail = (code: string, message: string, retryable = false): void =>
      this.send(socket, { t: "res", id, ok: false, error: { code, message, retryable } });
    switch (op) {
      case "ping":
        reply({ now: Date.now() });
        return;
      case "status":
        reply(this.status());
        return;
      default:
        fail("unsupported", `Unsupported operation: ${op}`);
    }
  }

  private status(): Record<string, unknown> {
    return {
      runtimeId: this.runtimeId,
      epoch: this.epoch,
      pid: process.pid,
      protocol: PROTOCOL_VERSION,
      startedAt: this.record.startedAt,
      clients: this.clients.size,
      stateDir: this.stateDir,
    };
  }

  private clearIdle(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private scheduleIdle(): void {
    this.clearIdle();
    if (this.closed) return;
    this.idleTimer = setTimeout(() => {
      if (this.clients.size === 0 && !this.closed) void this.close();
    }, this.idleMs);
    this.idleTimer.unref?.();
  }

  clientCount(): number {
    return this.clients.size;
  }

  waitForExit(): Promise<void> {
    return this.closedPromise;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.clearIdle();
    for (const socket of this.allSockets) {
      try {
        socket.close(1001, "runtime closing");
      } catch {}
    }
    this.allSockets.clear();
    this.clients.clear();
    await new Promise<void>((resolve) => this.wss.close(() => resolve()));
    await removeInstanceRecordIfOwned(this.stateDir, process.pid);
    await this.lock.release();
    this.closeResolve();
  }
}

export async function startRuntime(options: RuntimeOptions = {}): Promise<RuntimeServer> {
  return RuntimeServer.start(options);
}

export { AlreadyRunningError };
