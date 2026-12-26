import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync } from "node:fs";
import { copyFile, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { keepImagesIn, readInlineImage, rememberSentImage } from '../../history/src/inline-images.js';
import { homedir } from "node:os";
import { localCatalog, remoteCatalogScript } from "./catalog.js";
import { publicProjectKey, workspaceId, projectRequest, registeredProjects } from './workspace.js';
import { win32, posix } from 'node:path';
import { join } from "node:path";
import type { Server } from "node:net";
import {
  PROTOCOL_VERSION,
  isClientHello,
  isClientRequest,
  isObject,
  type PatchOp,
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
import { HistoryStore, type StoredSession } from "../../storage/src/history-store.js";
import type { AgentModel, ProviderId } from "../../providers/src/types.js";
import { PreviewCache, type Preview } from "../../history/src/preview-cache.js";
import { previewCodexWindow, previewPiWindow, previewCursor, type PreviewItem, type PreviewWindow } from "../../history/src/preview.js";
import {
  listMachines,
  readRemoteCodexHistory,
  readRemoteCodexPreview,
  readRemotePiHistory,
  readRemotePiPreview,
} from "../../history/src/remote.js";
import { SessionManager, type OpenAgent } from "./sessions.js";
import { stageRemoteAttachment } from "./attachments.js";
import { SessionStateStore } from "./session-state.js";
import { EventBatcher } from "./event-batcher.js";
import { listenTcp, type Peer, type PeerHandler } from "./peers.js";
import { readBuildInfo } from "./build-info.js";
import { renderMathBatch, type MathRequestItem } from "../../renderer/src/math.js";
import { readClipboardImage } from "./clipboard.js";

const PREVIEW_LIMIT = 120;

export interface RuntimeOptions {
  stateDir?: string;
  home?: string;
  appHome?: string;
  idleMs?: number;
  port?: number;
  log?: (message: string) => void;
  /** Replaces how agents are started (tests use a scripted one). */
  openAgent?: OpenAgent;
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
  private readonly tcp: Server;
  private readonly allPeers = new Set<Peer>();
  private readonly clients = new Set<Peer>();
  private readonly events = new EventBatcher((message) => this.deliver(message));
  private readonly sessionState: SessionStateStore;
  /** Session keys each client has open (gets patches for) — everything else gets summaries only. */
  private readonly opened = new WeakMap<Peer, Set<string>>();
  /** Clients whose window can't be seen: what finishes there stays unread. */
  private readonly hidden = new WeakSet<Peer>();
  /** The last summary sent per session, to send only what changed. */
  private readonly sentSummaries = new Map<string, string>();
  private readonly previews = new PreviewCache();
  private readonly fullPreviews = new Map<string, PreviewWindow>();
  private readonly remotePreviews = new Map<string, Promise<Preview>>();
  private readonly remoteHistory = new Map<string, Promise<boolean>>();
  /** By preference key `models:<machine>:<provider>`: machines can have different accounts and versions. */
  private readonly modelCache = new Map<string, AgentModel[]>();
  private readonly modelReads = new Map<string, Promise<AgentModel[]>>();
  private readonly remoteSeen = new Map<string, string>();
  private readonly epoch = randomUUID();
  private readonly runtimeId = randomUUID();
  private readonly history: HistoryStore;
  private readonly sessions: SessionManager;
  private historySynced = false;
  private idleTimer: NodeJS.Timeout | null = null;
  private closed = false;
  private readonly thumbnails = new Set<string>();
  private closeResolve!: () => void;
  private readonly closedPromise: Promise<void>;
  readonly record: InstanceRecord;
  private readonly buildInfo = readBuildInfo();

  private constructor(
    stateDir: string,
    idleMs: number,
    lock: InstanceLock,
    tcp: Server,
    port: number,
    log: (message: string) => void,
    home?: string,
    appHome?: string,
    openAgent?: OpenAgent,
  ) {
    this.stateDir = stateDir;
    this.idleMs = idleMs;
    this.lock = lock;
    this.tcp = tcp;
    this.log = log;
    this.home = home;
    this.appHome = appHome ?? join(homedir(), ".config", "herdr-app");
    this.history = new HistoryStore(stateDir);
    keepImagesIn(join(stateDir, "attachments"));
    this.sessionState = new SessionStateStore(this.epoch);
    this.sessions = new SessionManager(
      this.history,
      home,
      (message) => this.events.push(message as Record<string, unknown>),
      this.sessionState,
      {
        ...(openAgent ? { openAgent } : {}),
        hasModels: (machine, provider) => this.modelCache.has(`models:${machine}:${provider}`),
        onModels: (machine, provider, models) => this.rememberModels(machine, provider, models),
      },
    );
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
    let tcp: Server | null = null;
    try {
      let server: RuntimeServer;
      tcp = await listenTcp((peer) => server.accept(peer), options.port);
      const address = tcp.address();
      if (!address || typeof address === "string") throw new Error("runtime server has no TCP address");
      server = new RuntimeServer(
        stateDir,
        options.idleMs ?? 10 * 60_000,
        lock,
        tcp,
        address.port,
        options.log ?? (() => {}),
        options.home,
        options.appHome,
        options.openAgent,
      );
      await writeInstanceRecord(stateDir, server.record);
      server.scheduleIdle();
      return server;
    } catch (error) {
      tcp?.close();
      await lock.release();
      throw error;
    }
  }

  /** The protocol for one client: hello and token first, then requests. */
  private accept(socket: Peer): PeerHandler {
    this.allPeers.add(socket);
    let authenticated = false;
    const authTimer = setTimeout(() => {
      if (!authenticated) socket.close();
    }, 5_000);
    authTimer.unref?.();

    const onMessage = (data: string): void => {
      let message: unknown;
      try {
        message = JSON.parse(data);
      } catch {
        socket.close();
        return;
      }
      if (!authenticated) {
        if (isClientHello(message) && message.v !== PROTOCOL_VERSION && this.tokenMatches(message.token)) {
          this.send(socket, { t: "welcome", ok: false, protocol: PROTOCOL_VERSION, error: "protocol" });
          socket.close();
          return;
        }
        if (!isClientHello(message) || message.v !== PROTOCOL_VERSION || !this.tokenMatches(message.token)) {
          socket.close();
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
      socket.close();
    };
    return {
      message: onMessage,
      closed: () => {
        clearTimeout(authTimer);
        this.allPeers.delete(socket);
        this.clients.delete(socket);
        if (this.clients.size === 0) this.scheduleIdle();
      },
    };
  }

  private tokenMatches(token: string): boolean {
    const a = Buffer.from(token, "utf8");
    const b = Buffer.from(this.record.token, "utf8");
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private send(socket: Peer, message: ServerResponse | Record<string, unknown>): void {
    socket.send(JSON.stringify(message));
  }

  private async onRequest(socket: Peer, id: string, op: string, request: Record<string, unknown>): Promise<void> {
    const reply = (data?: unknown): void => this.send(socket, { t: "res", id, ok: true, ...(data === undefined ? {} : { data }) });
    const fail = (code: string, message: string, retryable = false): void =>
      this.send(socket, { t: "res", id, ok: false, error: { code, message, retryable } });
    switch (op) {
      case "client.presence": {
        this.events.setIntervalMs(request.visible === false ? 250 : 32);
        if (request.visible === false) this.hidden.add(socket);
        else {
          this.hidden.delete(socket);
          for (const key of this.opened.get(socket) ?? []) if (this.sessionState.has(key)) this.pushState(key);
        }
        reply({ ok: true });
        return;
      }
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
          // What the last read stored answers at once; a client is told if the machine has since changed.
          if (this.history.getMeta(`synced:${machine}`)) {
            if (request.cached !== true) this.revalidateRemote(machine);
          } else {
            try {
              await this.refreshRemote(machine);
            } catch (error) {
              fail("unavailable", error instanceof Error ? error.message : String(error));
              return;
            }
          }
        }
        reply({
          machine,
          available: true,
          projects: this.history.listProjects(machine, provider).map((project) => ({
            key: publicProjectKey(machine, project.key),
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
            projectKey: publicProjectKey(machine, session.projectKey),
            projectName: session.projectName,
            workspaceId: workspaceId(machine, session.cwd),
            ...(session.cwd ? { parentLabel: (machine === 'local' ? win32 : posix).basename((machine === 'local' ? win32 : posix).dirname(session.cwd)) } : {}),
            ...(request.workspace === true ? { cwd: session.cwd } : {}),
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
        if (typeof request.machine === "string" && request.machine && request.machine !== "local") {
          try {
            reply({ changed: await this.refreshRemote(request.machine) });
          } catch (error) {
            fail("unavailable", error instanceof Error ? error.message : String(error));
          }
          return;
        }
        const counts = syncLocalHistory(this.history, this.home);
        this.historySynced = true;
        this.fullPreviews.clear();
        reply({ counts });
        return;
      }
      case "preview.get": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : "";
        if (machine === "local") this.ensureLocalHistory();
        const session = this.history.getSession(machine, sessionId, provider ?? undefined);
        if (!session) {
          fail("not_found", "Session not found in the history index");
          return;
        }
        const known = typeof request.rev === "string" && request.rev ? request.rev : null;
        const cacheKey = `${machine}:${session.provider}:${session.id}`;
        let preview: Preview = { rev: "", items: [] };
        let remoteError: string | undefined;
        // stale: read earlier and not checked against the machine; the client asks again with its rev.
        let stale = false;
        if (machine === "local") {
          preview = this.previews.local(cacheKey, session, PREVIEW_LIMIT, this.home);
        } else {
          const cached = this.previews.get(cacheKey);
          if (cached && !known) {
            preview = cached;
            stale = true;
          } else {
            try {
              preview = await this.remotePreview(cacheKey, machine, session);
            } catch (error) {
              remoteError = error instanceof Error ? error.message : String(error);
            }
          }
        }
        const unchanged = known !== null && preview.rev === known;
        reply({
          session: {
            id: session.id,
            provider: session.provider,
            title: session.title,
            pinned: session.pinned,
            projectKey: publicProjectKey(machine, session.projectKey),
            projectName: session.projectName,
          },
          rev: preview.rev,
          ...(unchanged ? { unchanged: true } : { items: preview.items }),
          ...(stale ? { stale: true } : {}),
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
        const svgs: ReturnType<typeof renderMathBatch> = [];
        for (const item of items) {
          svgs.push(...renderMathBatch([item], this.appHome));
          // One formula at a time, so a page of them doesn't hold up other requests.
          await new Promise((resolve) => setImmediate(resolve));
        }
        reply({ svgs });
        return;
      }
      case "attach.preview": {
        if (typeof request.imageRef === 'string') {
          const image = readInlineImage(request.imageRef);
          if (!image) return fail('unavailable', '图片不可用');
          const path = `data/cih-preview/${randomUUID()}${image.extension}`;
          await mkdir(join(this.appHome, 'data/cih-preview'), { recursive:true });
          await writeFile(join(this.appHome, path), image.bytes, { flag:'wx' });
          this.thumbnails.add(path);
          reply({ path });
          return;
        }
        const source = String(request.path || "");
        const extension = source.match(/\.(png|jpe?g|gif|webp)$/i)?.[0];
        if (!extension || (await stat(source)).size > 24 * 1024 * 1024) return fail("invalid_params", "无法预览图片");
        const path = `data/cih-preview/${randomUUID()}${extension}`;
        await mkdir(join(this.appHome, "data/cih-preview"), { recursive: true });
        await copyFile(source, join(this.appHome, path));
        this.thumbnails.add(path);
        reply({ path });
        return;
      }
      case "attach.release": {
        const path = String(request.path || "");
        if (this.thumbnails.delete(path)) await unlink(join(this.appHome, path)).catch(() => {});
        reply({});
        return;
      }
      case "attach.fromClipboard": {
        try {
          const dir = join(this.stateDir, "attachments");
          mkdirSync(dir, { recursive: true });
          const path = await readClipboardImage(dir);
          reply({ path });
        } catch (error) {
          fail("unavailable", error instanceof Error ? error.message : String(error));
        }
        return;
      }
      case "files.search": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : "";
        const query = typeof request.query === "string" ? request.query.toLowerCase() : "";
        if (machine === "local") this.ensureLocalHistory();
        const session = this.history.getSession(machine, sessionId, provider ?? undefined);
        const root = session?.cwd;
        if (!root) {
          reply({ files: [] });
          return;
        }
        if (machine !== "local") {
          const script =
            "import os,sys,json\n" +
            "root=sys.argv[1]; q=sys.argv[2].lower(); limit=int(sys.argv[3]); out=[]\n" +
            "skip={'node_modules','.git','dist','build','target','.next','.venv','__pycache__'}\n" +
            "for dp,dn,fn in os.walk(root):\n" +
            " d=os.path.relpath(dp,root).count(os.sep)\n" +
            " if d>4: dn[:]=[]; continue\n" +
            " dn[:]=[x for x in dn if not x.startswith('.') and x not in skip]\n" +
            " for f in fn:\n" +
            "  if len(out)>=limit: break\n" +
            "  rel=os.path.relpath(os.path.join(dp,f),root).replace(os.sep,'/')\n" +
            "  if not q or q in f.lower() or q in rel.lower(): out.append(rel)\n" +
            " if len(out)>=limit: break\n" +
            "print(json.dumps({'files':out}))";
          try {
            const conn = await this.sessions.coreConnection();
            const result = await conn.request<any>(
              "machine.exec",
              { on: machine, argv: ["python3", "-c", script, root, query, "50"], timeout: 20 },
              30_000,
            );
            if (result?.code !== 0) throw new Error("远端文件搜索失败");
            const payload = JSON.parse(Buffer.from(result.stdout ?? "", "base64").toString("utf8"));
            reply({ files: Array.isArray(payload.files) ? payload.files : [] });
          } catch (error) {
            fail("unavailable", error instanceof Error ? error.message : "远端文件搜索失败");
          }
          return;
        }
        const files: string[] = [];
        const skip = new Set(["node_modules", ".git", "dist", "build", "target", ".next", ".venv", "__pycache__"]);
        const walk = (dir: string, rel: string, depth: number): void => {
          if (files.length >= 50 || depth > 4) return;
          let entries: any[] = [];
          try {
            entries = readdirSync(dir, { withFileTypes: true });
          } catch {
            return;
          }
          for (const entry of entries) {
            if (files.length >= 50) return;
            const name = String(entry.name);
            if (name.startsWith(".") || skip.has(name)) continue;
            const relPath = rel ? `${rel}/${name}` : name;
            if (entry.isDirectory()) walk(join(dir, name), relPath, depth + 1);
            else if (!query || name.toLowerCase().includes(query) || relPath.toLowerCase().includes(query)) files.push(relPath);
          }
        };
        walk(root, "", 0);
        reply({ files });
        return;
      }
      case "history.page": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : "";
        if (machine === "local") this.ensureLocalHistory();
        const session = this.history.getSession(machine, sessionId, provider ?? undefined);
        if (!session) {
          fail("not_found", "Session not found in the history index");
          return;
        }
        const pageKey = `${machine}:${session.provider}:${session.id}`;
        const before = typeof request.before === "string" ? request.before : "";
        const limit = Math.min(100, Math.max(1, Number(request.limit) || 50));
        if (machine !== "local") {
          let win = this.fullPreviews.get(pageKey);
          if (!win) {
            let items: PreviewItem[] = [];
            if (session.path && (session.provider === "codex" || session.provider === "pi")) {
              try {
                const conn = await this.sessions.coreConnection();
                const preview = session.provider === "codex"
                  ? await readRemoteCodexPreview(conn, machine, session.path, 5000)
                  : await readRemotePiPreview(conn, machine, session.path, 5000);
                items = preview.items;
              } catch (error) {
                return fail('unavailable', error instanceof Error ? error.message : String(error));
              }
            }
            win = { items, start: 0, size: 0 };
            this.fullPreviews.set(pageKey, win);
            if (this.fullPreviews.size > 12) this.fullPreviews.delete(this.fullPreviews.keys().next().value as string);
          }
          let end = win.items.length;
          if (before) {
            const index = win.items.findIndex((item) => item.id === before);
            end = index >= 0 ? index : 0;
          }
          const start = Math.max(0, end - limit);
          reply({ items: win.items.slice(start, end), more: start > 0 });
          return;
        }
        if (session.provider === "cursor") {
          const items = previewCursor(session, limit + 1, this.home, before);
          reply({ items: items.slice(-limit), more: items.length > limit });
          return;
        }
        if (session.provider !== "codex" && session.provider !== "pi") {
          reply({ items: [], more: false });
          return;
        }
        const chunkSize = session.provider === "codex" ? 4 * 1024 * 1024 : 2 * 1024 * 1024;
        const load = (endOffset: number, prefix: string): PreviewWindow =>
          session.provider === "codex"
            ? previewCodexWindow(session, chunkSize, endOffset, prefix)
            : previewPiWindow(session, chunkSize, endOffset, prefix);
        let win = this.fullPreviews.get(pageKey);
        if (!win) {
          win = load(Number.MAX_SAFE_INTEGER, "");
          this.fullPreviews.set(pageKey, win);
          if (this.fullPreviews.size > 12) this.fullPreviews.delete(this.fullPreviews.keys().next().value as string);
        }
        let end = win.items.length;
        if (before) {
          let index = win.items.findIndex((item) => item.id === before);
          // Reaching the start of the current file window: read the previous chunk by byte offset.
          while (index === 0 && win.start > 0) {
            const previousStart = win.start;
            const prev = load(previousStart, `${previousStart}:`);
            if (prev.items.length) win.items = [...prev.items, ...win.items];
            win.start = prev.start;
            if (prev.start >= previousStart) break;
            index = win.items.findIndex((item) => item.id === before);
          }
          end = index >= 0 ? index : 0;
          this.fullPreviews.set(pageKey, win);
        }
        const start = Math.max(0, end - limit);
        reply({ items: win.items.slice(start, end), more: start > 0 || win.start > 0 });
        return;
      }
      case "session.list": {
        reply({ sessions: this.sessions.list() });
        return;
      }
      case "models.list": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        if (!provider) {
          fail("invalid_params", "models.list needs provider");
          return;
        }
        const cacheKey = `models:${machine}:${provider}`;
        const cached = this.modelCache.get(cacheKey) ?? this.history.getPreference(cacheKey);
        if (request.discover !== true || (this.modelCache.has(cacheKey) && !request.refresh)) {
          reply({ models: cached ?? [] });
          return;
        }
        let read = this.modelReads.get(cacheKey);
        if (!read) {
          read = this.readCatalog(machine, provider).finally(() => this.modelReads.delete(cacheKey));
          this.modelReads.set(cacheKey, read);
        }
        try {
          const models = await read;
          if (models.length) this.rememberModels(machine, provider, models);
          reply({ models: models.length ? models : cached ?? [] });
        } catch {
          if (Array.isArray(cached) && cached.length) reply({ models: cached });
          else fail("unavailable", "未能读取模型目录，请检查机器连接或 Agent 登录状态");
        }
        return;
      }
      case "state.list": {
        reply({ summaries: this.sessionState.summaries() });
        return;
      }
      case "session.open": {
        const key = typeof request.key === "string" ? request.key : "";
        if (!key) {
          fail("invalid_params", "session.open needs a key");
          return;
        }
        // The snapshot already holds what the batcher still has: send that first, or the client gets it twice.
        this.events.flush();
        this.pushState(key);
        let set = this.opened.get(socket);
        if (!set) {
          set = new Set<string>();
          this.opened.set(socket, set);
        }
        set.add(key);
        reply({ state: this.sessionState.snapshot(key), historicalModel: this.sessions.lastModel(key) });
        if (this.sessionState.has(key)) this.pushState(key); // now read, if it was unread
        return;
      }
      case "session.close": {
        const key = typeof request.key === "string" ? request.key : "";
        this.opened.get(socket)?.delete(key);
        reply({ ok: true });
        return;
      }
      case "session.queue": {
        const key = typeof request.key === "string" ? request.key : "";
        const action = typeof request.action === "string" ? request.action : "";
        // Not `id`: that is the request's own.
        const queueId = typeof request.queueId === "string" ? request.queueId : "";
        const text = typeof request.text === "string" ? request.text : undefined;
        if (!key || !action || (action !== "resume" && !queueId)) {
          fail("invalid_params", "session.queue needs key, action and queueId");
          return;
        }
        reply(await this.sessions.queueOp(key, action, queueId, text));
        return;
      }
      case 'project.list':
      case 'project.add':
      case 'project.update':
      case 'project.remove': {
        try { reply(await projectRequest(this.history, op, request)); }
        catch (error) { fail('invalid_params', error instanceof Error ? error.message : String(error)); }
        return;
      }
      case "workspace.identify": {
        const machine = String(request.machine || 'local');
        const id = workspaceId(machine, String(request.cwd || ''));
        if (!id) return fail('invalid_params', '请选择有效工作目录');
        reply({ workspaceId: id });
        return;
      }
      case "workspace.agent": {
        const id = String(request.workspaceId || '');
        if (!/^[a-f0-9]{64}$/.test(id)) return fail('invalid_params', '工作区无效');
        const key = `workspace-agent:${id}`;
        if (request.provider !== undefined) {
          if (!['pi','codex','cursor'].includes(String(request.provider))) return fail('invalid_params', 'Agent 无效');
          this.history.setPreference(key, request.provider);
        }
        reply({ provider: this.history.getPreference(key) ?? 'codex' });
        return;
      }
      case "workspace.home": {
        reply({ folder: await this.sessions.homeOf(String(request.machine || "local")) });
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
        let cwd = typeof request.cwd === "string" && request.cwd ? request.cwd : undefined;
        if (request.projectId) {
          const project = registeredProjects(this.history).find(p => p.id === request.projectId);
          if (machine !== 'local' || !project || project.workspaceId !== request.workspaceId) return fail('invalid_params', '项目已移除或目录已更改，请重新选择');
          cwd = project.cwd;
        }
        if (request.workspaceId) {
          const id = request.workspaceId;
          if (!cwd) cwd = this.history.listSessions(machine).find(s => workspaceId(machine, s.cwd) === id)?.cwd ?? undefined;
          if (!cwd || workspaceId(machine, cwd) !== id) return fail('invalid_params', '工作目录不可用，请重新选择项目');
        }
        const created = await this.sessions.create(machine, provider, projectKey, cwd);
        reply({ ...created, workspaceId: workspaceId(machine, created.cwd) });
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
        const clientId = typeof request.clientId === "string" && request.clientId ? request.clientId : undefined;
        const withRefs = [];
        for (const attachment of attachments) {
          let imageRef: string | null = null;
          try {
            if (attachment.data) imageRef = rememberSentImage(attachment.data);
            else if (attachment.path && /\.(png|jpe?g|gif|webp)$/i.test(attachment.path)) {
              const info = await stat(attachment.path);
              if (info.isFile() && info.size <= 6 * 1024 * 1024) imageRef = rememberSentImage((await readFile(attachment.path)).toString('base64'));
            }
          } catch { /* Preview availability must not decide whether an attachment can be sent. */ }
          withRefs.push({ ...attachment, imageRef });
        }
        let finalAttachments = withRefs;
        // Codex opens the file where it runs; the other agents are sent the bytes, read here.
        if (machine !== "local" && provider === "codex" && attachments.length) {
          try {
            const conn = await this.sessions.coreConnection();
            finalAttachments = [];
            for (const item of withRefs) {
              finalAttachments.push({ ...item, data: undefined, path: await stageRemoteAttachment(conn, machine, item) });
            }
          } catch (error) {
            fail("unavailable", error instanceof Error ? error.message : "远端附件发送失败");
            return;
          }
        }
        reply(await this.sessions.send(machine, provider, sessionId, text, finalAttachments, clientId));
        return;
      }
      case "tool.output": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : "";
        const itemId = typeof request.itemId === "string" ? request.itemId : "";
        if (!provider || !sessionId || !itemId) {
          fail("invalid_params", "tool.output needs provider, sessionId and itemId");
          return;
        }
        reply(await this.sessions.toolOutput(machine, provider, sessionId, itemId));
        return;
      }
      case "session.answer": {
        const machine = typeof request.machine === "string" && request.machine ? request.machine : "local";
        const provider = typeof request.provider === "string" ? (request.provider as ProviderId) : null;
        const sessionId = typeof request.sessionId === "string" ? request.sessionId : "";
        const requestId = typeof request.requestId === "string" && request.requestId ? request.requestId : typeof request.askId === "string" ? request.askId : "";
        const answer = typeof request.answer === "object" && request.answer ? (request.answer as Record<string, unknown>) : {};
        if (!provider || !sessionId || !requestId) {
          fail("invalid_params", "session.answer needs provider, sessionId and requestId");
          return;
        }
        try {
          reply(await this.sessions.answer(machine, provider, sessionId, requestId, answer));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          fail("expired", /no longer pending|not pending/i.test(message) ? "这个请求已失效" : message);
        }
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
        reply(await this.sessions.interrupt(machine, provider, sessionId, typeof request.turnId === 'string' ? request.turnId : undefined));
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
        const controlResult: any = await this.sessions.control(machine, provider, sessionId, controlOp, payload);
        if (controlOp === "models" && controlResult && Array.isArray(controlResult.models)) {
          this.rememberModels(machine, provider, controlResult.models);
        }
        reply(controlResult);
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
      case "session.label": {
        const machine = typeof request.machine === "string" ? request.machine : "";
        const key = typeof request.key === "string" ? request.key : "";
        const title = typeof request.title === "string" ? request.title.trim() : "";
        const pinned = request.pinned;
        const archived = request.archived;
        const unread = request.unread;
        if (!machine || !key.startsWith(`${machine}:`) || (!title && ![pinned, archived, unread].some(v => typeof v === 'boolean'))) {
          fail("invalid_params", "session.label needs a matching machine, session key and title or pinned flag");
          return;
        }
        // One synchronous read/merge/write, so two windows never replace each other's edits.
        const pref = `sessionLabels:${machine}`;
        const state = this.sessionState.snapshot(key);
        if (archived === true && (state.asks.length || state.queue.length || ['starting','working','waiting'].includes(state.phase))) {
          return fail('busy', '会话还有运行或等待处理的任务');
        }
        const labels = this.history.getPreference<Record<string, { title?: string; pinned?: boolean; archived?: boolean; unread?: boolean; readAt?: number }>>(pref) ?? {};
        const label = { ...labels[key], ...(title ? { title } : {}), ...(typeof pinned === "boolean" ? { pinned } : {}),
          ...(typeof archived === 'boolean' ? { archived } : {}), ...(typeof unread === 'boolean' ? { unread, readAt: Date.now() } : {}) };
        this.history.setPreference(pref, { ...labels, [key]: label });
        reply({ label });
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

  /** Reads a machine's history once however many ask; resolves to whether it differs from the last read. */
  private refreshRemote(machine: string): Promise<boolean> {
    let running = this.remoteHistory.get(machine);
    if (!running) {
      running = (async () => {
        const conn = await this.sessions.coreConnection();
        const [codex, pi] = await Promise.all([readRemoteCodexHistory(conn, machine), readRemotePiHistory(conn, machine)]);
        const seen = JSON.stringify([codex, pi]);
        if (this.closed || this.remoteSeen.get(machine) === seen) return false;
        this.history.replaceProfile(machine, "codex", codex);
        this.history.replaceProfile(machine, "pi", pi);
        this.history.setMeta(`synced:${machine}`, String(Date.now()));
        this.remoteSeen.set(machine, seen);
        return true;
      })().finally(() => this.remoteHistory.delete(machine));
      this.remoteHistory.set(machine, running);
    }
    return running;
  }

  private revalidateRemote(machine: string): void {
    this.refreshRemote(machine).then(
      (changed) => {
        if (changed) this.events.push({ t: "event", event: "history.changed", machine });
      },
      (error) => this.events.push({ t: "event", event: "history.error", machine, error: error instanceof Error ? error.message : String(error) }),
    );
  }

  private remotePreview(key: string, machine: string, session: StoredSession): Promise<Preview> {
    if (!session.path || session.provider === "cursor") return Promise.resolve({ rev: "", items: [] });
    let running = this.remotePreviews.get(key);
    if (!running) {
      const read = session.provider === "codex" ? readRemoteCodexPreview : readRemotePiPreview;
      const path = session.path;
      running = (async () => {
        const conn = await this.sessions.coreConnection();
        return this.previews.set(key, await read(conn, machine, path, PREVIEW_LIMIT, this.previews.get(key)));
      })().finally(() => this.remotePreviews.delete(key));
      this.remotePreviews.set(key, running);
    }
    return running;
  }

  /** Kept across restarts, so the menu is filled before any agent has started. */
  private async readCatalog(machine: string, provider: ProviderId): Promise<AgentModel[]> {
    if (machine === "local") return localCatalog(provider, this.home);
    if (provider === "cursor") return [];
    const conn = await this.sessions.coreConnection();
    const result = await conn.request<any>("machine.exec", {
      on: machine, argv: ["python3", "-c", remoteCatalogScript, provider], timeout: 10,
    }, 15_000);
    if (result.code !== 0) throw new Error("远端模型目录读取失败");
    return JSON.parse(Buffer.from(result.stdout, "base64").toString("utf8"));
  }

  private rememberModels(machine: string, provider: ProviderId, models: AgentModel[]): void {
    if (this.closed || !models.length) return;
    this.modelCache.set(`models:${machine}:${provider}`, models);
    this.history.setPreference(`models:${machine}:${provider}`, models);
    this.broadcast({ t: "event", event: "models.changed", machine, provider, models });
  }

  private broadcast(message: Record<string, unknown>): void {
    const text = JSON.stringify(message);
    for (const socket of this.clients) socket.send(text);
  }

  /** The batched stream from SessionManager: session.* becomes state patches/summaries. */
  private deliver(message: Record<string, unknown>): void {
    const event = typeof message.event === "string" ? message.event : "";
    if (event.startsWith("session.")) {
      const key = String(message.key ?? "");
      if (key) this.pushState(key);
      return;
    }
    this.broadcast(message);
  }

  /**
   * One state change: a patch to the clients that have this session open, and its
   * summary to every client when that changed (the open one is in their sidebar too).
   */
  private pushState(key: string): void {
    if (this.sessionState.snapshot(key).unread && this.isWatched(key)) {
      this.sessionState.patch(key, (state, ops) => {
        state.unread = false;
        ops.push({ op: "set", field: "unread", value: false });
      });
    }
    const change = this.sessionState.take(key);
    if (!change) return;
    const state = this.sessionState.snapshot(key);
    const patch = JSON.stringify({
      t: "event",
      event: "session.patch",
      key,
      epoch: this.epoch,
      from: change.from,
      to: change.to,
      ops: change.ops as PatchOp[],
    });
    const summary = this.sessionState.summaryOf(state);
    const content = JSON.stringify({ ...summary, updatedAt: 0 });
    const changed = this.sentSummaries.get(key) !== content;
    if (changed) this.sentSummaries.set(key, content);
    const summaryText = changed ? JSON.stringify({ t: "event", event: "session.summary", summary }) : "";
    for (const socket of this.clients) {
      if (this.opened.get(socket)?.has(key)) socket.send(patch);
      if (summaryText) socket.send(summaryText);
    }
  }

  /** Someone has this session on screen. */
  private isWatched(key: string): boolean {
    for (const socket of this.clients) if (!this.hidden.has(socket) && this.opened.get(socket)?.has(key)) return true;
    return false;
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
      if (this.closed) return;
      if (this.clients.size === 0 && !this.sessions.hasWork()) {
        void this.close();
        return;
      }
      // Still busy (or a task just finished): look again after another idle window.
      this.scheduleIdle();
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
    await Promise.all([...this.thumbnails].map(path => unlink(join(this.appHome, path)).catch(() => {})));
    if (this.closed) return;
    this.closed = true;
    this.clearIdle();
    this.events.flush();
    for (const socket of this.allPeers) socket.close();
    this.allPeers.clear();
    this.clients.clear();
    await new Promise<void>((resolve) => this.tcp.close(() => resolve()));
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
