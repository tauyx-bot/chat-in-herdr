// Chat in Herdr native page: DSH-style sidebar, timeline, composer and cards
// over one local Runtime (transport.js) that drives official agents via Herdr.
import { View, div, image } from "gpui-kit";
import { h_flex, v_flex, InputState } from "gpui-base";
import { appHome, checking, hc, pickFiles, pickFolder, readTextFile, terminals } from "herdr";
import { T, F, R, COLUMN, uiScale } from "./render/tokens.js";
import { hasMath, mathParts, prose } from "./render/markdown.js";
import { renderSidebar, AGENTS } from "./render/sidebar.js";
import { timelineView } from "./render/timeline.js";
import { renderComposer } from "./render/composer.js";
import { renderCards } from "./render/cards.js";
import { icon, iconBtn, linkBtn, menuShell, menuItem, popover, dot } from "./render/ui.js";
import { Timeline } from "./render/vlist.js";
import { openLink } from "./transport.js";

const MOD = "chat-in-herdr";
const PROTOCOL = 1;
const PREVIEWS_KEPT = 40;
const PREFETCH = 4; // sessions at the top of the list read ahead of a click

function stateDirFromHome() {
  return appHome().replace(/([\\/])herdr-app[\\/]?$/, "$1chat-in-herdr");
}

function parseJson(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

function messageOf(error) {
  return String(error?.message ?? error);
}

function wait(cx, ms) {
  return new Promise((resolve) => cx.timer.after(ms, () => resolve()));
}

function sessionLiveKey(provider, id, machine) {
  return `${machine || "local"}:${provider}:${id}`;
}

/**
 * A retained child view: Herdr re-runs its render only when it is notified, so
 * a streamed token or a scroll step doesn't rebuild the sidebar's rows.
 */
function pane(draw) {
  return class extends View {
    render(cx) {
      return draw(cx);
    }
  };
}

export default class ChatInHerdr extends View {
  init(_props, cx) {
    this.viewCx = cx;
    this.sidebarSeen = [];
    this.sidebar = cx.new(pane((c) => renderSidebar(this, c)));
    this.panel = cx.new(pane((c) => this.rightPanel(c)));
    this.state = "starting";
    this.detail = "正在连接本地 Runtime…";
    this.runtime = null;
    this.ws = null;
    this.pending = new Map();
    this.status = null;
    this.error = null;
    this.projects = [];
    this.sessions = [];
    this.activeAgent = "codex";
    this.machines = [{ name: "local", label: "本机" }];
    this.activeMachine = "local";
    this.collapsed = new Set();
    this.selected = null;
    this.selectedKey = null;
    this.items = [];
    this.previewSeq = 0;
    this.previewLoading = false;
    this.drafts = {};
    this.draftSeq = {};
    this.live = {};
    this.liveErrors = {};
    this.sending = false;
    this.query = "";
    this.expandedGroups = new Set();
    this.settingDraft = false;
    this.math = new Map();
    this.ask = null;
    this.askBusy = false;
    this.askInput = InputState.new({ placeholder: "输入回答…" });
    this.askIndex = 0;
    this.askAnswers = {};
    this.askCustom = {};
    this.attachments = [];
    this.attachmentDrafts = {};
    this.timelineLimit = 30;
    this.previewCache = new Map(); // key → {items, rev}
    this.prefetching = new Set();
    this.mathWaiting = false;
    this.timeline = new Timeline("cip-timeline", uiScale);
    this.hoverItem = null;
    this.copied = null;
    this.expandedCode = new Set();
    this.expandedTools = new Set();
    this.expandedMsgs = new Set();
    this.machineMenuOpen = false;
    this.moreMenuOpen = false;
    this.modelMenuOpen = false;
    this.thinkMenuOpen = false;
    this.permMenuOpen = false;
    this.planExpanded = false;
    this.models = [];
    this.modelId = null;
    this.thinking = null;
    this.permission = null;
    this.plan = null;
    this.goal = null;
    this.goalOpen = false;
    this.goalInput = InputState.new({ placeholder: "输入目标…" });
    this.search = InputState.new({ placeholder: "搜索对话或项目…" });
    this.composer = InputState.new({ placeholder: "询问 Agent，或描述你想完成的任务…" });
    this.search.on("change", () => {
      this.query = this.search.value();
      this.changed();
    });
    this.composer.on("submit", (_event, cx) => {
      this.send(cx);
    });
    this.composer.on("change", (_event, cx) => {
      this.onComposerChange();
      this.changed();
    });
    this.askInput.on("change", () => {
      const question = this.currentAskQuestion();
      if (question) this.askCustom[question.id] = this.askInput.value();
    });
    cx.spawn(async (cx) => {
      // `herdr-app check` runs init() for real; it must not start or stop a Runtime.
      if (!checking()) await this.boot(cx);
    });
  }

  /** Redraws what changed: always the panel, the sidebar only when something it shows did. */
  changed() {
    // Everything the sidebar reads. These are replaced, never mutated, so comparing references is enough.
    const seen = [
      this.machines, this.activeMachine, this.machineMenuOpen, this.activeAgent, this.query, this.projects, this.sessions,
      this.collapsed, this.selectedKey, this.live, this.state, this.error, this.detail,
    ];
    if (seen.some((value, i) => value !== this.sidebarSeen[i]) || !this.sidebarSeen.length) {
      this.sidebarSeen = seen;
      this.viewCx.notify(this.sidebar);
    }
    this.viewCx.notify(this.panel);
  }

  close() {
    this.closeLink();
  }

  async config() {
    const cfg = parseJson(await readTextFile(`${appHome()}/mods/${MOD}/config.json`)) ?? {};
    return {
      stateDir: cfg.stateDir || stateDirFromHome(),
      node: cfg.node || "node",
      runtime: cfg.runtime || `${appHome()}/mods/${MOD}/runtime/main.js`,
      name: cfg.runtimeName || "chat-in-herdr-runtime",
      buildId: cfg.buildId || null,
    };
  }

  async readRecord(stateDir) {
    return parseJson(await readTextFile(`${stateDir}/runtime.json`));
  }

  async connect(record, expectedBuildId) {
    // A Runtime from before the TCP link: replace it, as with any other old build.
    if (!record.tcpPort) throw Object.assign(new Error("Runtime 版本过期"), { stale: true });
    const ws = await openLink(record.tcpPort);
    await ws.send({ t: "hello", v: PROTOCOL, token: record.token, client: "mod" });
    const welcome = parseJson((await ws.next())?.[0]);
    if (!welcome || welcome.t !== "welcome") {
      ws.close();
      throw new Error("Runtime 拒绝了连接");
    }
    if (expectedBuildId && welcome.buildId !== expectedBuildId) {
      ws.close();
      const error = new Error("Runtime 版本过期");
      error.stale = true;
      throw error;
    }
    return { ws, welcome };
  }

  async stopOwnRuntime(cfg) {
    try {
      const list = terminals();
      for (const terminal of list) {
        if (terminal?.name !== cfg.name || terminal?.state !== "live") continue;
        const argv = Array.isArray(terminal.argv) ? terminal.argv : [];
        const ours = argv.some((value) => {
          const text = String(value).replace(/\\/g, "/").toLowerCase();
          return text.includes("chat-in-herdr") && /packages\/runtime\/src\/main\.js$/.test(text);
        });
        if (argv.length && !ours) continue;
        await hc(["kill", terminal.address]).catch(() => {});
      }
    } catch {}
  }

  closeLink() {
    const old = this.ws;
    this.ws = null;
    this.failPending("连接已关闭");
    if (old) old.close();
  }

  failPending(reason) {
    const waiting = [...this.pending.values()];
    this.pending = new Map();
    for (const { reject } of waiting) reject(new Error(reason));
  }

  async request(op, extra = {}) {
    const ws = this.ws;
    if (!ws) throw new Error("Runtime 未连接");
    const id = `m${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      ws.send({ t: "req", id, op, ...extra }).catch((error) => {
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  startReadLoop(ws, cx) {
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          const texts = await ws.next();
          if (this.ws !== ws) break;
          if (!texts) throw new Error("Runtime 已断开");
          for (const text of texts) {
            const msg = parseJson(text);
            if (!msg) continue;
            if (msg.t === "res") {
              const pending = this.pending.get(msg.id);
              if (!pending) continue;
              this.pending.delete(msg.id);
              if (msg.ok) pending.resolve(msg.data);
              else pending.reject(new Error(msg.error?.message ?? `${msg.id} 失败`));
            } else if (msg.t === "event") {
              this.onRuntimeEvent(msg, cx);
            }
          }
        }
      } catch (error) {
        if (this.ws === ws) {
          this.closeLink();
          this.state = "error";
          this.detail = "连接断开";
          this.error = messageOf(error);
          this.changed();
        }
      }
    });
  }

  onRuntimeEvent(msg, cx) {
    if (msg.event === "session.status") {
      this.live = { ...this.live, [msg.key]: msg.status };
      if (msg.status === "error") this.liveErrors = { ...this.liveErrors, [msg.key]: msg.error || "Agent 错误" };
      if (msg.key === this.selectedKey && msg.status === "connected" && !this.models.length) this.loadModels(cx);
      this.changed();
      return;
    }
    if (msg.event === "history.changed" && msg.machine === this.activeMachine) {
      cx.spawn(async () => {
        await this.loadHistory(cx, { cached: true });
        this.changed();
      });
      return;
    }
    if (msg.event === "history.error" && msg.machine === this.activeMachine) {
      this.error = String(msg.error || "读取远程历史失败");
      this.changed();
      return;
    }
    if (msg.event === "session.item" && msg.key === this.selectedKey) {
      const index = this.items.findIndex((item) => item.id === msg.item.id);
      if (index >= 0) {
        const next = [...this.items];
        next[index] = { ...next[index], ...msg.item };
        this.items = next;
      } else {
        this.items = [...this.items, msg.item];
      }
      this.changed();
      return;
    }
    if (msg.event === "session.ask" && msg.key === this.selectedKey) {
      this.ask = msg.ask;
      this.askBusy = false;
      this.askIndex = 0;
      this.askAnswers = {};
      this.askCustom = {};
      this.askInput.set_value("");
      this.changed();
      return;
    }
    if (msg.event === "session.ask-resolved" && this.ask && String(this.ask.id) === String(msg.requestId)) {
      this.ask = null;
      this.askBusy = false;
      this.askIndex = 0;
      this.changed();
      return;
    }
    if (msg.event === "session.plan" && msg.key === this.selectedKey) {
      this.plan = { explanation: msg.explanation ?? "", steps: Array.isArray(msg.steps) ? msg.steps : [] };
      this.changed();
      return;
    }
    if (msg.event === "session.delta" && msg.key === this.selectedKey) {
      const index = this.items.findIndex((item) => item.id === msg.itemId);
      if (index >= 0) {
        const next = [...this.items];
        next[index] = { ...next[index], text: String(next[index].text ?? "") + String(msg.delta ?? "") };
        this.items = next;
      } else {
        this.items = [...this.items, { id: msg.itemId, kind: msg.kind || "assistant", text: String(msg.delta ?? "") }];
      }
      if (/[$\\]/.test(String(msg.delta ?? ""))) this.prefetchMathSoon();
      this.changed();
    }
  }

  async boot(cx) {
    const tx = this.viewCx;
    this.state = "starting";
    this.error = null;
    this.detail = "正在连接本地 Runtime…";
    this.changed();
    this.closeLink();
    const cfg = await this.config();
    try {
      let record = await this.readRecord(cfg.stateDir);
      let connected = null;
      let stale = false;
      if (record) {
        try {
          connected = await this.connect(record, cfg.buildId);
        } catch (error) {
          if (error?.stale) stale = true;
          connected = null;
        }
      }
      if (stale) {
        this.detail = "Runtime 版本过期，正在重启…";
        this.changed();
        await this.stopOwnRuntime(cfg);
        await wait(tx, 250);
        record = null;
      }
      if (!connected) {
        this.detail = "正在启动本地 Runtime…";
        this.changed();
        const started = await hc([
          "run", "--bg", "--json", "--no-parent",
          "--name", cfg.name,
          "--label", "chat-in-herdr.role=runtime",
          "--", cfg.node, cfg.runtime, "serve", "--state-dir", cfg.stateDir, "--app-home", appHome(),
        ]);
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          record = await this.readRecord(cfg.stateDir);
          if (record) {
            try {
              connected = await this.connect(record, cfg.buildId);
              if (connected) break;
            } catch {
              connected = null;
            }
          }
          await wait(tx, 40);
        }
        if (!connected) {
          const reason = String(started?.stderr || started?.stdout || "").trim().slice(-200);
          throw new Error(reason || "Runtime 启动超时");
        }
      }
      this.runtime = record;
      this.ws = connected.ws;
      this.startReadLoop(connected.ws, tx);
      const machines = this.loadMachines(tx);
      this.status = await this.request("status");
      // Asking for the machines reaches herdr-core; this computer's list needn't wait for it.
      if (this.activeMachine !== "local") await machines;
      await this.loadHistory(tx);
      if (this.error) throw new Error(this.error);
      this.state = "ready";
      this.detail = "已连接";
      if (!this.selectedKey) {
        const first = this.filteredSessions()[0];
        if (first) this.selectSession(first, tx);
      }
      this.prefetchTop();
    } catch (error) {
      this.error = messageOf(error);
      this.state = "error";
      this.detail = "连接失败";
    }
    this.changed();
  }

  async loadHistory(cx, { cached = false } = {}) {
    const machine = this.activeMachine;
    if (!cached) {
      this.state = "loading";
      this.changed();
    }
    try {
      const [out, live] = await Promise.all([this.request("history.list", { machine, cached }), this.request("session.list")]);
      if (machine !== this.activeMachine) return;
      this.projects = out?.projects ?? [];
      this.sessions = out?.sessions ?? [];
      const statuses = {};
      for (const row of live?.sessions ?? []) statuses[row.key] = row.status;
      this.live = statuses;
      if (!this.sessions.some((session) => session.provider === this.activeAgent)) {
        const first = AGENTS.find(([id]) => this.sessions.some((session) => session.provider === id));
        if (first) this.activeAgent = first[0];
      }
      this.error = null;
    } catch (error) {
      if (machine === this.activeMachine) this.error = messageOf(error);
    }
    if (this.ws && machine === this.activeMachine) this.state = "ready";
  }

  async loadMachines(cx) {
    try {
      const out = await this.request("machines.list");
      const list = Array.isArray(out?.machines) ? out.machines : [];
      if (list.length) {
        this.machines = list;
        if (!list.some((machine) => machine.name === this.activeMachine)) this.activeMachine = "local";
      }
    } catch {}
    this.changed();
  }

  selectMachine(name, cx) {
    if (name === this.activeMachine) return;
    this.activeMachine = name;
    this.previewSeq++;
    this.projects = [];
    this.sessions = [];
    this.selected = null;
    this.selectedKey = null;
    this.items = [];
    this.ask = null;
    this.plan = null;
    this.goal = null;
    this.changed();
    cx.spawn(async (cx) => {
      await this.loadHistory(cx);
      if (this.activeMachine !== name) return;
      const first = this.filteredSessions()[0];
      if (first && !this.selectedKey) this.selectSession(first, cx);
      this.prefetchTop();
      this.changed();
    });
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      if (!this.ws) {
        await this.boot(cx);
        return;
      }
      try {
        await this.request("history.refresh", { machine: this.activeMachine });
        await this.loadHistory(cx, { cached: true });
      } catch (error) {
        this.error = messageOf(error);
      }
      this.changed();
    });
  }

  selectAgent(id, cx) {
    this.activeAgent = id;
    this.changed();
  }

  keyOf(session) {
    return sessionLiveKey(session.provider, session.id, session.machine || this.activeMachine);
  }

  keepPreview(key, preview) {
    this.previewCache.delete(key);
    this.previewCache.set(key, preview);
    if (this.previewCache.size > PREVIEWS_KEPT) this.previewCache.delete(this.previewCache.keys().next().value);
  }

  /** Reads a session's messages; resolves to {items, rev}, or null when `known` is still current. */
  async readPreview(session, known) {
    const machine = session.machine || this.activeMachine;
    const out = await this.request("preview.get", { machine, provider: session.provider, sessionId: session.id, ...(known ? { rev: known } : {}) });
    if (out?.unchanged || (known && out?.remoteError)) return null;
    const preview = { items: Array.isArray(out?.items) ? out.items : [], rev: out?.rev || null, stale: Boolean(out?.stale) };
    if (!out?.remoteError) this.keepPreview(this.keyOf(session), preview);
    return preview;
  }

  /** Has the messages ready before a click: called when the pointer reaches a session's row. */
  prefetch(session) {
    const key = this.keyOf(session);
    if (!this.ws || session.fresh || this.previewCache.has(key) || this.prefetching.has(key)) return null;
    this.prefetching.add(key);
    return this.readPreview(session)
      .catch(() => {})
      .finally(() => this.prefetching.delete(key));
  }

  prefetchTop() {
    const machine = this.activeMachine;
    const top = this.filteredSessions().slice(0, PREFETCH);
    this.viewCx.spawn(async () => {
      for (const session of top) {
        if (machine !== this.activeMachine) return;
        await this.prefetch(session);
      }
    });
  }

  selectSession(session, cx) {
    const key = this.keyOf(session);
    if (this.selectedKey === key) return;
    const seq = ++this.previewSeq;
    this.selected = session;
    this.selectedKey = key;
    const cached = this.previewCache.get(key);
    this.items = cached ? cached.items : [];
    this.ask = null;
    this.askBusy = false;
    this.askIndex = 0;
    this.askAnswers = {};
    this.askCustom = {};
    this.models = [];
    this.modelId = null;
    this.thinking = null;
    this.permission = null;
    this.modelMenuOpen = false;
    this.thinkMenuOpen = false;
    this.permMenuOpen = false;
    this.moreMenuOpen = false;
    this.plan = null;
    this.goal = null;
    this.goalOpen = false;
    this.attachments = this.attachmentDrafts[key] ? [...this.attachmentDrafts[key]] : [];
    this.timelineLimit = 30;
    this.hoverItem = null;
    this.copied = null;
    this.planExpanded = false;
    this.previewLoading = !cached;
    this.timeline.toBottom();
    this.error = null;
    this.settingDraft = true;
    this.composer.set_value(this.drafts[key] ?? "");
    this.settingDraft = false;
    if (cached) this.prefetchMath(this.viewCx);
    this.changed();

    const typed = this.draftSeq[key];
    this.request("draft.get", { key })
      .then((out) => {
        // Typing since the switch wins over what was stored.
        if (seq !== this.previewSeq || this.draftSeq[key] !== typed) return;
        const text = typeof out?.text === "string" ? out.text : "";
        if (text === (this.drafts[key] ?? "")) return;
        this.drafts[key] = text;
        this.settingDraft = true;
        this.composer.set_value(text);
        this.settingDraft = false;
        this.changed();
      })
      .catch(() => {});
    if (session.fresh) {
      this.previewLoading = false;
      this.changed();
    } else {
      const show = (preview) => {
        // null: what's on screen is current, so there is nothing to redraw.
        if (seq !== this.previewSeq || !preview) return null;
        this.items = preview.items;
        this.previewLoading = false;
        this.prefetchMath(this.viewCx);
        this.changed();
        return preview;
      };
      this.readPreview(session, cached?.rev)
        .then(show)
        // Shown from the Runtime's memory: now check it against the remote file.
        .then((preview) => (preview?.stale ? this.readPreview(session, preview.rev).then(show) : null))
        .catch((error) => {
          if (seq !== this.previewSeq) return;
          if (!cached) this.items = [];
          this.previewLoading = false;
          this.error = messageOf(error);
          this.changed();
        });
    }
  }

  newSession(projectKey, cx) {
    if (!this.ws) return;
    const machine = this.activeMachine;
    const provider = this.activeAgent;
    const project = projectKey || (this.selected && this.selected.projectKey) || null;
    cx.spawn(async (cx) => {
      const extra = { machine, provider };
      if (project) extra.projectKey = project;
      else if (machine === "local") {
        const folder = await pickFolder({ prompt: "选择新对话工作目录" });
        if (!folder) return;
        extra.cwd = folder;
      }
      try {
        const out = await this.request("session.new", extra);
        await this.loadHistory(cx);
        let session = this.sessions.find(
          (item) => item.id === out.id && item.provider === provider && (item.machine || "local") === machine,
        );
        if (!session) {
          session = { id: out.id, provider, machine, title: "新对话", projectKey: project || "", projectName: "", fresh: true };
          this.sessions = [session, ...this.sessions];
        }
        this.selectSession(session, cx);
        this.error = null;
      } catch (error) {
        this.error = messageOf(error);
      }
      this.changed();
    });
  }

  onComposerChange() {
    if (this.settingDraft || !this.selectedKey) return;
    const key = this.selectedKey;
    const text = this.composer.value();
    this.drafts[key] = text;
    const seq = (this.draftSeq[key] ?? 0) + 1;
    this.draftSeq[key] = seq;
    const cx = this.viewCx;
    cx.timer.after(350, () => {
      if (this.draftSeq[key] !== seq) return;
      this.request("draft.set", { key, text }).catch(() => {});
    });
  }

  mathKey(source, display) {
    return `${display ? 1 : 0}:${display ? "d" : "i"}:${source}:${T.ink}`;
  }

  mathFor(source, display) {
    return this.math.get(this.mathKey(source, display));
  }

  /** While an answer streams: at most one scan for new formulas per 200 ms. */
  prefetchMathSoon() {
    if (this.mathWaiting) return;
    this.mathWaiting = true;
    this.viewCx.timer.after(200, () => {
      this.mathWaiting = false;
      this.prefetchMath(this.viewCx);
    });
  }

  prefetchMath(cx) {
    const missing = [];
    const seen = new Set();
    for (const item of this.items.slice(-this.timelineLimit)) {
      if (item.kind !== "assistant" && item.kind !== "user") continue;
      const text = String(item.text ?? "");
      if (!hasMath(text)) continue;
      for (const part of mathParts(text)) {
        if (part.kind !== "math") continue;
        const key = this.mathKey(part.source, part.display);
        if (seen.has(key) || this.math.has(key)) continue;
        seen.add(key);
        missing.push({ key, source: part.source, display: part.display });
      }
    }
    if (!missing.length) return;
    this.request("render.math", {
      items: missing.map((entry) => ({ source: entry.source, display: entry.display, ink: T.ink })),
    })
      .then((out) => {
        const svgs = Array.isArray(out?.svgs) ? out.svgs : [];
        missing.forEach((entry, index) => {
          this.math.set(entry.key, svgs[index] ?? null);
        });
        this.changed();
      })
      .catch(() => {
        for (const entry of missing) this.math.set(entry.key, null);
        this.changed();
      });
  }

  connectSelected(cx) {
    if (!this.selected || !this.ws) return;
    const session = this.selected;
    cx.spawn(async (cx) => {
      try {
        await this.request("session.connect", { machine: session.machine || this.activeMachine, provider: session.provider, sessionId: session.id });
        this.error = null;
      } catch (error) {
        this.error = messageOf(error);
      }
      this.changed();
    });
  }

  send(cx) {
    if (!this.selected || !this.ws || this.sending) return;
    const text = this.composer.value().trim();
    const attachments = (this.attachments || []).map((path) => ({ path }));
    if (!text && !attachments.length) return;
    const session = this.selected;
    const key = this.selectedKey;
    this.sending = true;
    this.error = null;
    this.changed();
    cx.spawn(async (cx) => {
      try {
        await this.request("session.send", {
          machine: session.machine || this.activeMachine,
          provider: session.provider,
          sessionId: session.id,
          text,
          attachments,
        });
        this.settingDraft = true;
        this.composer.set_value("");
        this.settingDraft = false;
        this.drafts[key] = "";
        this.attachments = [];
        this.attachmentDrafts[key] = [];
        await this.request("draft.set", { key, text: "" }).catch(() => {});
      } catch (error) {
        this.error = messageOf(error);
      }
      this.sending = false;
      this.changed();
    });
  }

  stopSelected(cx) {
    if (!this.selected || !this.ws) return;
    const session = this.selected;
    cx.spawn(async (cx) => {
      try {
        await this.request("session.interrupt", {
          machine: session.machine || this.activeMachine,
          provider: session.provider,
          sessionId: session.id,
        });
      } catch (error) {
        this.error = messageOf(error);
      }
      this.changed();
    });
  }

  pickAttachments(cx) {
    if (!this.selected) return;
    const key = this.selectedKey;
    cx.spawn(async (cx) => {
      try {
        const paths = await pickFiles({ prompt: "选择图片附件", multiple: true });
        if (!paths || !paths.length || this.selectedKey !== key) return;
        const next = [...(this.attachments || []), ...paths];
        this.attachments = next;
        this.attachmentDrafts[key] = next;
        this.changed();
      } catch (error) {
        this.error = messageOf(error);
        this.changed();
      }
    });
  }

  removeAttachment(index, cx) {
    const key = this.selectedKey;
    const next = (this.attachments || []).filter((_, i) => i !== index);
    this.attachments = next;
    this.attachmentDrafts[key] = next;
    this.changed();
  }

  answerAsk(answer, cx) {
    if (!this.ask || !this.selected || this.askBusy) return;
    const session = this.selected;
    const ask = this.ask;
    this.askBusy = true;
    this.error = null;
    this.changed();
    cx.spawn(async (cx) => {
      try {
        await this.request("session.answer", {
          machine: session.machine || this.activeMachine,
          provider: session.provider,
          sessionId: session.id,
          requestId: String(ask.id),
          answer,
        });
        if (this.ask && String(this.ask.id) === String(ask.id)) this.ask = null;
      } catch (error) {
        this.error = messageOf(error);
      }
      this.askBusy = false;
      this.changed();
    });
  }

  currentAskQuestion() {
    const questions = this.ask && Array.isArray(this.ask.questions) ? this.ask.questions : [];
    return questions[this.askIndex] ?? null;
  }

  toggleAskOption(question, label, cx) {
    const selected = Array.isArray(this.askAnswers[question.id]) ? this.askAnswers[question.id] : [];
    let next;
    if (question.multiSelect) next = selected.includes(label) ? selected.filter((item) => item !== label) : [...selected, label];
    else next = [label];
    this.askAnswers = { ...this.askAnswers, [question.id]: next };
    this.changed();
  }

  askNavigate(delta, cx) {
    const questions = this.ask && Array.isArray(this.ask.questions) ? this.ask.questions : [];
    const next = Math.max(0, Math.min(questions.length - 1, this.askIndex + delta));
    if (next === this.askIndex) return;
    this.askIndex = next;
    const question = questions[next];
    this.askInput.set_value(question ? this.askCustom[question.id] ?? "" : "");
    this.changed();
  }

  askSubmit(cx) {
    const questions = this.ask && Array.isArray(this.ask.questions) ? this.ask.questions : [];
    const answers = {};
    for (const question of questions) {
      const custom = String(this.askCustom[question.id] ?? "").trim();
      const selected = Array.isArray(this.askAnswers[question.id]) ? this.askAnswers[question.id] : [];
      answers[question.id] = custom ? [custom] : selected.length ? selected : [""];
    }
    this.answerAsk({ answers }, cx);
  }

  loadModels(cx) {
    if (!this.selected || !this.ws) return;
    const session = this.selected;
    this.request("session.control", {
      machine: session.machine || this.activeMachine,
      provider: session.provider,
      sessionId: session.id,
      op2: "models",
      payload: {},
    })
      .then((out) => {
        if (this.selected !== session) return;
        this.models = Array.isArray(out?.models) ? out.models : [];
        this.changed();
      })
      .catch(() => {});
  }

  setControl(op2, payload, cx) {
    if (!this.selected || !this.ws) return;
    const session = this.selected;
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        const out = await this.request("session.control", {
          machine: session.machine || this.activeMachine,
          provider: session.provider,
          sessionId: session.id,
          op2,
          payload,
        });
        if (op2 === "set_model") this.modelId = payload.modelId;
        else if (op2 === "set_thinking") this.thinking = payload.level;
        else if (op2 === "set_permission_mode") this.permission = payload.mode;
        if (op2 === "set_model") this.thinking = null;
        if (op2 === "goal") this.goal = out?.goal ?? null;
        this.modelMenuOpen = false;
        this.thinkMenuOpen = false;
        this.permMenuOpen = false;
      } catch (error) {
        this.error = messageOf(error);
      }
      this.changed();
    });
  }

  cycleThinking(cx) {
    const model = this.models.find((item) => item.id === this.modelId);
    const levels = model && Array.isArray(model.reasoning) && model.reasoning.length ? model.reasoning : ["low", "medium", "high"];
    const index = levels.indexOf(this.thinking);
    const next = levels[(index + 1 + levels.length) % levels.length];
    this.setControl("set_thinking", { level: next }, cx);
  }

  cyclePermission(cx) {
    const modes = ["auto", "read-only", "plan", "full"];
    const index = modes.indexOf(this.permission);
    const next = modes[(index + 1 + modes.length) % modes.length];
    this.setControl("set_permission_mode", { mode: next }, cx);
  }

  togglePlan(cx) {
    this.setControl("set_permission_mode", { mode: this.permission === "plan" ? "auto" : "plan" }, cx);
  }

  toggleGoal(cx) {
    this.goalOpen = !this.goalOpen;
    if (this.goalOpen && this.selected && this.ws) {
      const session = this.selected;
      this.request("session.control", {
        machine: session.machine || this.activeMachine,
        provider: session.provider,
        sessionId: session.id,
        op2: "goal",
        payload: { action: "get", objective: "" },
      })
        .then((out) => {
          if (this.selected !== session) return;
          this.goal = out?.goal ?? null;
          this.changed();
        })
        .catch(() => {});
    }
    this.changed();
  }

  goalObjective() {
    const goal = this.goal;
    if (!goal) return "";
    if (typeof goal === "object") {
      const inner = goal.goal && typeof goal.goal === "object" ? goal.goal : goal;
      return String(inner.objective ?? inner.text ?? inner.title ?? "");
    }
    return String(goal);
  }

  goalStatus() {
    const goal = this.goal;
    if (!goal || typeof goal !== "object") return "";
    const inner = goal.goal && typeof goal.goal === "object" ? goal.goal : goal;
    return String(inner.status ?? "");
  }

  filteredSessions() {
    const q = this.query.trim().toLowerCase();
    return this.sessions.filter((session) => {
      if (session.provider !== this.activeAgent) return false;
      if (!q) return true;
      return String(session.title || "").toLowerCase().includes(q) || String(session.projectName || "").toLowerCase().includes(q);
    });
  }

  groups() {
    const sessions = this.filteredSessions();
    const order = [];
    const map = new Map();
    for (const project of this.projects) {
      if (project.provider !== this.activeAgent) continue;
      const group = { key: project.key, name: project.name, pinnedCount: project.pinnedCount, sessions: [] };
      map.set(project.key, group);
      order.push(group);
    }
    for (const session of sessions) {
      let group = map.get(session.projectKey);
      if (!group) {
        group = { key: session.projectKey, name: session.projectName, pinnedCount: 0, sessions: [] };
        map.set(session.projectKey, group);
        order.push(group);
      }
      group.sessions.push(session);
    }
    return order.filter((group) => group.sessions.length > 0);
  }

  toggleGroup(key, cx) {
    const next = new Set(this.collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.collapsed = next;
    this.changed();
  }

  // ---- UI actions used by render/*.js --------------------------------

  copyText(key, text, cx) {
    try {
      cx.write_to_clipboard(String(text ?? ""));
    } catch {}
    this.copied = key;
    this.changed();
    this.viewCx.timer.after(1400, () => {
      if (this.copied !== key) return;
      this.copied = null;
      this.changed();
    });
  }

  toggleProcess(key, cx) {
    const next = new Set(this.expandedGroups);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.expandedGroups = next;
    this.changed();
  }

  toggleCode(key, cx) {
    const next = new Set(this.expandedCode);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.expandedCode = next;
    this.changed();
  }

  toggleTool(key, cx) {
    const next = new Set(this.expandedTools);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.expandedTools = next;
    this.changed();
  }

  toggleMsg(id, cx) {
    const next = new Set(this.expandedMsgs);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.expandedMsgs = next;
    this.changed();
  }

  togglePlanExpanded(cx) {
    this.planExpanded = !this.planExpanded;
    this.changed();
  }

  closeGoal(cx) {
    this.goalOpen = false;
    this.changed();
  }

  loadEarlier(cx) {
    if (this.items.length <= this.timelineLimit) return;
    this.timeline.prepended();
    this.timelineLimit += 30;
    this.changed();
  }

  implementPlan(cx) {
    if (!this.selected || !this.ws) return;
    const session = this.selected;
    cx.spawn(async (cx) => {
      try {
        await this.request("session.control", {
          machine: session.machine || this.activeMachine,
          provider: session.provider,
          sessionId: session.id,
          op2: "set_permission_mode",
          payload: { mode: "auto" },
        });
        this.permission = "auto";
        this.plan = null;
        this.composer.set_value("按上面的计划开始实施。");
        this.send(cx);
      } catch (error) {
        this.error = messageOf(error);
      }
      this.changed();
    });
  }

  sessionHeader(cx) {
    const session = this.selected;
    const key = this.selectedKey;
    const status = this.live[key];
    const title = String(session.title || "新对话");
    const statusNode =
      status === "working"
        ? h_flex().gap(5).items_center().child(dot(T.blue, 6)).child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child("生成中"))
        : status === "connecting"
          ? h_flex().gap(5).items_center().child(dot(T.caption, 6)).child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child("连接中…"))
          : status === "error"
            ? h_flex().gap(5).items_center().child(dot(T.red, 6)).child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.red).child("出错"))
            : null;
    const trigger = h_flex()
      .id("cip-more-trigger")
      .w(28)
      .h(28)
      .items_center()
      .justify_center()
      .rounded(R.sm)
      .cursor_pointer()
      .hover((s) => s.bg(T.hover))
      .child(icon("more", 16, T.ink3));
    const items = [menuItem("cip-menu-refresh", "刷新", false, (c) => { this.moreMenuOpen = false; this.refresh(c); })];
    if (status === "working") items.push(menuItem("cip-menu-stop", "停止", false, (c) => { this.moreMenuOpen = false; this.stopSelected(c); }));
    if (status === "error") items.push(menuItem("cip-menu-reconnect", "重新连接", false, (c) => { this.moreMenuOpen = false; this.connectSelected(c); }));
    return h_flex()
      .h(48)
      .px(20)
      .gap(10)
      .items_center()
      .border_b(1)
      .border_color(T.line1)
      .bg(T.bg)
      .child(div().flex_1().min_w(0).whitespace_nowrap().truncate().text_size(F.body).line_height("22px").font_semibold().text_color(T.ink).child(title))
      .when(Boolean(statusNode), (el) => el.child(statusNode))
      .child(
        popover("cip-more-menu", "top_right", this.moreMenuOpen, (open, c) => {
          this.moreMenuOpen = open;
          this.changed();
        }, trigger, menuShell(160).children(items)),
      );
  }

  rightPanel(cx) {
    if (!this.selected) {
      return h_flex()
        .flex_1()
        .min_w(0)
        .min_h(0)
        .h_full()
        .items_center()
        .justify_center()
        .child(
          v_flex()
            .gap(6)
            .items_center()
            .child(icon("message", 24, T.caption))
            .child(div().text_size(F.sm).text_color(T.ink3).child("从左侧选择一个对话")),
        );
    }
    const cards = renderCards(this, cx);
    return v_flex()
      .flex_1()
      .min_w(0)
      .min_h(0)
      .h_full()
      .bg(T.bg)
      .child(this.sessionHeader(cx))
      .child(
        v_flex()
          .relative()
          .flex_1()
          .min_h(0)
          .w_full()
          .child(timelineView(this))
          .when(this.items.length > 0 && !this.timeline.sticky, (el) =>
            el.child(
              h_flex()
                .id("cip-to-bottom")
                .absolute()
                .bottom(16)
                .right(24)
                .w(32)
                .h(32)
                .rounded_full()
                .bg(T.bg)
                .border_1()
                .border_color(T.line2)
                .shadow_sm()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .hover((s) => s.bg(T.hover))
                .on_click((_e, c) => {
                  this.timeline.toBottom();
                  this.changed();
                })
                .child(icon("arrow-down", 16, T.ink2)),
            ),
          ),
      )
      .when(Boolean(this.error), (el) =>
        el.child(
          h_flex().w_full().justify_center().child(
            h_flex()
              .w_full()
              .max_w(COLUMN)
              .px(24)
              .pb(4)
              .gap(6)
              .items_center()
              .child(icon("alert", 13, T.red))
              .child(div().flex_1().min_w(0).text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.red).child(prose("cip-error", String(this.error)))),
          ),
        ),
      )
      .when(Boolean(cards), (el) => el.child(cards))
      .child(renderComposer(this, cx));
  }

  render(cx) {
    return h_flex()
      .id("chat-in-herdr")
      .size_full()
      .min_h(0)
      .bg(T.bg)
      .text_color(T.ink)
      .child(this.sidebar)
      .child(this.panel);
  }
}
