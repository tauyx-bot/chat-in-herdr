import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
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
import { syncLocalHistory } from "../../storage/src/sync.js";
import { HistoryStore } from "../../storage/src/history-store.js";
import type { ProviderId } from "../../providers/src/types.js";
import { readSessionPreview } from "../../history/src/preview.js";
import {
  listMachines,
  readRemoteCodexHistory,
  readRemoteCodexPreview,
  readRemotePiHistory,
  readRemotePiPreview,
} from "../../history/src/remote.js";
import { SessionManager } from "./sessions.js";
import { readBuildInfo } from "./build-info.js";
import { renderMathBatch, type MathRequestItem } from "../../renderer/src/math.js";

export interface RuntimeOptions {
  stateDir?: string;
  home?: string;
  appHome?: string;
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
  private readonly home: string | undefined;
  private readonly appHome: string;
  private readonly log: (message: string) => void;
  private readonly lock: InstanceLock;
  private readonly wss: WebSocketServer;
  private readonly allSockets = new Set<WebSocket>();
  private readonly clients = new Set<WebSocket>();
  private readonly epoch = randomUUID();
  private readonly runtimeId = randomUUID();
  private readonly history: HistoryStore;
  private readonly sessions: SessionManager;
  private historySynced = false;
  private idleTimer: NodeJS.Timeout | null = null;
  private closed = false;
  private closeResolve!: () => void;
  private readonly closedPromise: Promise<void>;
  readonly record: InstanceRecord;
  private readonly buildInfo = readBuildInfo();

  private constructor(
    stateDir: string,
    idleMs: number,
    lock: InstanceLock,
    wss: WebSocketServer,
    port: number,
    log: (message: string) => void,
    home?: string,
    appHome?: string,
  ) {
    this.stateDir = stateDir;
    this.idleMs = idleMs;
    this.lock = lock;
    this.wss = wss;
    this.log = log;
    this.home = home;
    this.appHome = appHome ?? join(homedir(), ".config", "herdr-app");
    this.history = new HistoryStore(stateDir);
    this.sessions = new SessionManager(this.history, home, (message) => this.broadcast(message));
    this.record = newInstanceRecord(
      port,
      randomBytes(32).toString("hex"),
      this.runtimeId,
      this.epoch,
      stateDir,
      this.buildInfo.buildId,
      this.buildInfo.version,
    );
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
      const server = new RuntimeServer(
        stateDir,
        options.idleMs ?? 10 * 60_000,
        lock,
        wss,
        address.port,
        options.log ?? (() => {}),
        options.home,
        options.appHome,
      );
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
          buildId: this.buildInfo.buildId,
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
      case "history.list": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : undefined;
        if (machine === "local") this.ensureLocalHistory();
        else {
          try {
            const conn = await this.sessions.coreConnection();
            if (!provider || provider === "codex") {
              this.history.replaceProfile(machine, "codex", await readRemoteCodexHistory(conn, machine));
            }
            if (!provider || provider === "pi") {
              this.history.replaceProfile(machine, "pi", await readRemotePiHistory(conn, machine));
            }
          } catch (error) {
            fail("unavailable", error instanceof Error ? error.message : String(error));
            return;
          }
        }
        reply({
          machine,
          available: true,
          projects: this.history.listProjects(machine, provider).map((project) => ({
            key: project.key,
            provider: project.provider,
            name: project.name,
            rank: project.rank,
            pinned: project.pinned,
            sessionCount: project.sessionCount,
            pinnedCount: project.pinnedCount,
          })),
          sessions: this.history.listSessions(machine, provider).map((session) => ({
            id: session.id,
            provider: session.provider,
            title: session.title,
            updatedAt: session.updatedAt,
            pinned: session.pinned,
            projectKey: session.projectKey,
            projectName: session.projectName,
            machine,
          })),
        });
        return;
      }
      case "machines.list": {
        try {
          reply({ machines: await listMachines(await this.sessions.coreConnection()) });
        } catch (error) {
          fail("unavailable", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "history.refresh": {
        const counts = syncLocalHistory(this.history, this.home);
        this.historySynced = true;
        reply({ counts });
        return;
      }
      case "preview.get": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : "";
        if (machine === "local") this.ensureLocalHistory();
        const session = (provider ? this.history.listSessions(machine, provider) : this.history.listSessions(machine)).find((row) => row.id === sessionId);
        if (!session) {
          fail("not_found", "Session not found in the history index");
          return;
        }
        let items: unknown[] = [];
        let remoteError: string | undefined;
        if (machine === "local") {
          items = readSessionPreview(session, 120, this.home);
        } else if (session.provider === "codex" && session.path) {
          try {
            items = await readRemoteCodexPreview(await this.sessions.coreConnection(), machine, session.path, 120);
          } catch (error) {
            remoteError = error instanceof Error ? error.message : String(error);
          }
        } else if (session.provider === "pi" && session.path) {
          try {
            items = await readRemotePiPreview(await this.sessions.coreConnection(), machine, session.path, 120);
          } catch (error) {
            remoteError = error instanceof Error ? error.message : String(error);
          }
        }
        reply({
          session: {
            id: session.id,
            provider: session.provider,
            title: session.title,
            pinned: session.pinned,
            projectKey: session.projectKey,
            projectName: session.projectName,
          },
          items,
          ...(machine === "local" ? {} : { remote: true }),
          ...(remoteError ? { remoteError } : {}),
        });
        return;
      }
      case "render.math": {
        const rawItems = Array.isArray(request.items) ? request.items : [];
        const items: MathRequestItem[] = rawItems
          .slice(0, 200)
          .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
          .map((item) => ({
            source: typeof item.source === "string" ? item.source : "",
            display: item.display === true,
            ink: typeof item.ink === "string" ? item.ink : undefined,
          }));
        reply({ svgs: renderMathBatch(items, this.appHome) });
        return;
      }
      case "session.list": {
        reply({ sessions: this.sessions.list() });
        return;
      }
      case "session.connect": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : "";
        if (!provider || !sessionId) {
          fail("invalid_params", "session.connect needs provider and id");
          return;
        }
        reply(await this.sessions.connect(machine, provider, sessionId));
        return;
      }
      case "session.new": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        if (!provider) {
          fail("invalid_params", "session.new needs provider");
          return;
        }
        const projectKey = typeof request.projectKey === "string" && request.projectKey ? request.projectKey : undefined;
        const cwd = typeof request.cwd === "string" && request.cwd ? request.cwd : undefined;
        reply(await this.sessions.create(machine, provider, projectKey, cwd));
        return;
      }
      case "session.send": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : "";
        const text = typeof request.text === "string" ? request.text : "";
        const attachments = Array.isArray(request.attachments)
          ? request.attachments
              .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
              .map((item) => ({
                path: typeof item.path === "string" ? item.path : undefined,
                data: typeof item.data === "string" ? item.data : undefined,
                mimeType: typeof item.mimeType === "string" ? item.mimeType : undefined,
                name: typeof item.name === "string" ? item.name : undefined,
              }))
          : [];
        if (!provider || !sessionId || (!text.trim() && !attachments.length)) {
          fail("invalid_params", "session.send needs provider, id and text");
          return;
        }
        reply(await this.sessions.send(machine, provider, sessionId, text, attachments));
        return;
      }
      case "session.answer": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : "";
        const requestId = typeof request.requestId === "string" ? request.requestId : "";
        const answer = typeof request.answer === "object" && request.answer ? (request.answer as Record<string, unknown>) : {};
        if (!provider || !sessionId || !requestId) {
          fail("invalid_params", "session.answer needs provider, sessionId and requestId");
          return;
        }
        reply(await this.sessions.answer(machine, provider, sessionId, requestId, answer));
        return;
      }
      case "session.interrupt": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : "";
        if (!provider || !sessionId) {
          fail("invalid_params", "session.interrupt needs provider and sessionId");
          return;
        }
        reply(await this.sessions.interrupt(machine, provider, sessionId));
        return;
      }
      case "session.control": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : "";
        const controlOp = typeof request.op2 === "string" ? request.op2 : typeof request.control === "string" ? request.control : "";
        const payload = typeof request.payload === "object" && request.payload ? (request.payload as Record<string, unknown>) : {};
        if (!provider || !sessionId || !controlOp) {
          fail("invalid_params", "session.control needs provider, sessionId and control op");
          return;
        }
        reply(await this.sessions.control(machine, provider, sessionId, controlOp, payload));
        return;
      }
      case "draft.get": {
        const key = typeof request.key === "string" ? request.key : "";
        reply({ key, text: key ? this.history.getDraft(key) : null });
        return;
      }
      case "draft.set": {
        const key = typeof request.key === "string" ? request.key : "";
        const text = typeof request.text === "string" ? request.text : "";
        if (!key) {
          fail("invalid_params", "draft.set needs a key");
          return;
        }
        this.history.setDraft(key, text);
        reply({ ok: true });
        return;
      }
      case "pref.get": {
        const key = typeof request.key === "string" ? request.key : "";
        reply({ key, value: key ? this.history.getPreference(key) : null });
        return;
      }
      case "pref.set": {
        const key = typeof request.key === "string" ? request.key : "";
        if (!key) {
          fail("invalid_params", "pref.set needs a key");
          return;
        }
        this.history.setPreference(key, request.value);
        reply({ ok: true });
        return;
      }
      default:
        fail("unsupported", `Unsupported operation: ${op}`);
    }
  }

  private ensureLocalHistory(): void {
    if (this.historySynced) return;
    syncLocalHistory(this.history, this.home);
    this.historySynced = true;
  }

  private broadcast(message: unknown): void {
    for (const socket of this.clients) {
      this.send(socket, message as Record<string, unknown>);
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
      buildId: this.buildInfo.buildId,
      version: this.buildInfo.version,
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
    await this.sessions.close();
    await removeInstanceRecordIfOwned(this.stateDir, process.pid);
    await this.lock.release();
    this.history.close();
    this.closeResolve();
  }
}

export async function startRuntime(options: RuntimeOptions = {}): Promise<RuntimeServer> {
  return RuntimeServer.start(options);
}

export { AlreadyRunningError };
