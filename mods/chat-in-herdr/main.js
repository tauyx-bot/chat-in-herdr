// Chat in Herdr native page: DSH-style sidebar, timeline, composer and cards
// over one local Runtime (transport.js) that drives official agents via Herdr.
import { View, div, image } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, TextareaState } from "gpui-base";
import { appHome, checking, hc, notify, pickFiles, pickFolder, readTextFile, terminals, window as herdrWindow } from "herdr";
import { T, F, R, COLUMN, uiScale, applyTheme, applyFontSize } from "./render/tokens.js";
import { hasMath, mathParts, prose } from "./render/markdown.js";
import { renderSidebar, AGENTS } from "./render/sidebar.js";
import { timelineView } from "./render/timeline.js";
import { renderComposer, commandsFor } from "./render/composer.js";
import { renderCards } from "./render/cards.js";
import { icon, iconBtn, linkBtn, menuShell, menuItem, popover, dot, primaryBtn, tabIndex, isActivationKey } from "./render/ui.js";
import { renderGallery } from "./render/components.js";
import { Timeline } from "./render/vlist.js";
import { DraftBook } from "./drafts.js";
import { copyToClipboard } from "./actions.js";
import { openLink } from "./transport.js";
import { applyOps, phaseStatus, sessionLiveKey, friendlyError, messageOf, parseJson, wait, stateDirFromHome } from "./store.js";
import { readConfig, readRecord as readRecordFile, connectRuntime, stopOwnRuntime as stopRuntimeProcess } from "./connection.js";

import { ensureProjectSpace, inPanelLayout, navigatePanel, publishAgents } from "./workspace.js";

const MOD = "chat-in-herdr";
const PROTOCOL = 2;
const PREVIEWS_KEPT = 40;
const PREFETCH = 4; // sessions at the top of the list read ahead of a click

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
    this.appearance = "auto";
    this.sidebarMode = "time";
    this.newWhileAway = false;
    this.sidebar = cx.new(pane((c) => { applyTheme(this.appearance); return renderSidebar(this, c); }));
    this.panel = cx.new(pane((c) => { applyTheme(this.appearance); return this.rightPanel(c); }));
    this.state = "starting";
    this.detail = "正在连接本地 Runtime…";
    this.runtime = null;
    this.ws = null;
    this.windowWasVisible = true;
    this.pending = new Map();
    this.pendingSends = {};
    this.dismissedFailed = new Set();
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
    this.draftBook = new DraftBook();
    this.drafts = this.draftBook.texts;
    this.draftSeq = this.draftBook.seq;
    this.live = {};
    this.liveErrors = {};
    this.sending = false;
    this.query = "";
    this.expandedGroups = new Set();
    this.settingDraft = false;
    this.math = new Map();
    this.asksByKey = {};
    this.summaries = {};
    this.stateByKey = {};
    this.previewBase = {};
    this.reconnecting = false;
    this.reconnectHint = false;
    this.askSeenId = null;
    this.expandedAskDiff = new Set();
    this.rejectMenuOpen = false;
    this.askBusy = false;
    this.permConfirm = null;
    this.askInput = InputState.new({ placeholder: "输入回答…" });
    this.askIndex = 0;
    this.askAnswers = {};
    this.askCustom = {};
    this.attachments = [];
    this.attachmentDrafts = this.draftBook.attachments;
    this.timelineLimit = 30;
    this.previewCache = new Map(); // key → {items, rev}
    this.prefetching = new Set();
    this.mathWaiting = false;
    this.timeline = new Timeline("cip-timeline", uiScale);
    this.sidebarTimeline = new Timeline("cip-sidebar-list-v", uiScale);
    this.sidebarTimeline.sticky = false;
    this.sidebarTimeline.top = 0;
    this.hoverItem = null;
    this.narrow = false;
    this.sidebarCollapsed = false;
    this.sidebarWideCollapsed = false;
    this.hoverSession = null;
    this.processDetail = "standard";
    this.fontSize = 14;
    this.codeWrap = false;
    this.fullToolOutputs = {};
    this.prefetchTimers = {};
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
    this.timelineSearchInput = InputState.new({ placeholder: "在对话中查找…" });
    this.searchOpen = false;
    this.searchHits = [];
    this.searchIndex = 0;
    this.searchCurrentId = null;
    this.timelineSearchInput.on("change", () => {
      this.applyTimelineSearch(this.timelineSearchInput.value());
      this.changed();
    });
    this.composer = TextareaState.new({ placeholder: "询问 Agent，或描述你想完成的任务…" });
    this.composer.set_auto_grow(1, 10);
    this.sentHistory = {};
    this.recall = null;
    this.recallDraft = "";
    this.scrollMemory = {};
    this.fileMenu = null;
    this.commandMenu = null;
    this.menuIndex = 0;
    this.search.on("change", () => {
      this.query = this.search.value();
      this.resetSidebarScroll();
      this.changed();
    });
    this.search.on("submit", () => {
      const first = this.filteredSessions()[0];
      if (!first) return;
      this.selectSession(first, this.viewCx);
      try {
        this.composer.focus();
      } catch {}
    });
    this.composer.on("change", (_event, cx) => {
      this.onComposerChange();
      this.checkTrigger();
      this.changed();
    });
    this.composer.on("paste_other", (_event, cx) => this.pasteClipboardImage(cx));
    this.composer.on("focus", () => {
      this.composerFocused = true;
      this.changed();
    });
    this.composer.on("blur", () => {
      this.composerFocused = false;
      this.changed();
    });
    // Enter sends, Shift+Enter is a newline, Alt+Enter queues while the agent works,
    // and on an empty composer ↑ walks the prompts already sent in this session.
    cx.bind_keys([
      { keystroke: "enter", action: "cih_send", context: "cih-composer > Input" },
      { keystroke: "enter", action: "cih_send", context: "cih-empty > Input" },
      { keystroke: "shift-enter", action: "cih_newline", context: "cih-composer > Input" },
      { keystroke: "shift-enter", action: "cih_newline", context: "cih-empty > Input" },
      { keystroke: "alt-enter", action: "cih_queue", context: "cih-composer > Input" },
      { keystroke: "alt-enter", action: "cih_queue", context: "cih-empty > Input" },
      { keystroke: "up", action: "cih_recall_prev", context: "cih-empty > Input" },
      { keystroke: "down", action: "cih_recall_next", context: "cih-empty > Input" },
      { keystroke: "up", action: "cih_recall_prev", context: "cih-composer > Input" },
      { keystroke: "down", action: "cih_recall_next", context: "cih-composer > Input" },
      { keystroke: "tab", action: "cih_menu_tab", context: "cih-composer > Input" },
      { keystroke: "tab", action: "cih_menu_tab", context: "cih-empty > Input" },
      { keystroke: "ctrl-n", action: "cih_new_chat", context: "cih-root" },
      { keystroke: "ctrl-k", action: "cih_focus_search", context: "cih-root" },
      { keystroke: "ctrl-b", action: "cih_toggle_sidebar", context: "cih-root" },
      { keystroke: "ctrl-f", action: "cih_find", context: "cih-root" },
      { keystroke: "ctrl-up", action: "cih_turn_prev", context: "cih-root" },
      { keystroke: "ctrl-down", action: "cih_turn_next", context: "cih-root" },
      { keystroke: "escape", action: "cih_escape", context: "cih-root" },
      ...Array.from({ length: 9 }, (_, i) => ({ keystroke: String(i + 1), action: `cih_ask_${i + 1}`, context: "cih-empty > Input" })),
    ]);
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
    if (this.summaryRows !== this.summaries || this.summarySessions !== this.sessions) {
      this.summaryRows = this.summaries;
      this.summarySessions = this.sessions;
      publishAgents(this);
    }
    // Everything the sidebar reads. These are replaced, never mutated, so comparing references is enough.
    const seen = [
      this.machines, this.activeMachine, this.machineMenuOpen, this.activeAgent, this.query, this.projects, this.sessions,
      this.collapsed, this.selectedKey, this.live, this.state, this.error, this.detail, this.asksByKey, this.appearance, this.summaries, this.sidebarMode,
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

  toggleSidebarMode(cx) {
    this.resetSidebarScroll();
    this.sidebarMode = this.sidebarMode === "project" ? "time" : "project";
    this.request("pref.set", { key: "sidebarMode", value: this.sidebarMode }).catch(() => {});
    this.changed();
  }

  /** Every 30 s (and when the window comes back) look for sessions created in a terminal. */
  scheduleHistorySync() {
    const presenceTick = () => {
      const visible = !herdrWindow || herdrWindow()?.visible !== false;
      if (visible && !this.windowWasVisible && this.ws && this.state === "ready") {
        this.viewCx.spawn(async (tx) => {
          try {
            await this.request("history.refresh", { machine: this.activeMachine });
            await this.loadHistory(tx, { cached: true });
            this.changed();
          } catch {}
        });
      }
      this.windowWasVisible = visible;
      if (this.ws && this.state === "ready") {
        this.request("client.presence", { visible }).catch(() => {});
      }
      this.viewCx.timer.after(2000, presenceTick);
    };
    this.viewCx.timer.after(2000, presenceTick);
    const tick = () => {
      const visible = !herdrWindow || herdrWindow()?.visible !== false;
      if (visible && this.ws && this.state === "ready") {
        this.request("history.refresh", { machine: this.activeMachine })
          .then(() => this.loadHistory(this.viewCx, { cached: true }))
          .then(() => this.changed())
          .catch(() => {});
      }
      this.viewCx.timer.after(30000, tick);
    };
    this.viewCx.timer.after(30000, tick);
  }

  /** The ask waiting in front of a session (default: the selected one). */
  askFor(key) {
    const list = this.asksByKey[key || this.selectedKey];
    return list && list.length ? list[0] : null;
  }

  get ask() {
    return this.askFor(this.selectedKey);
  }

  resetAskUi(ask) {
    const id = ask ? String(ask.id) : null;
    if (id && this.askSeenId === id) return;
    this.askSeenId = id;
    this.askShownAt = Date.now();
    this.askBusy = false;
    this.askIndex = 0;
    this.askAnswers = {};
    this.askCustom = {};
    this.askInput.set_value("");
  }

  async config() {
    return readConfig({ appHome, readTextFile, mod: MOD });
  }

  async readRecord(stateDir) {
    return readRecordFile(stateDir, readTextFile);
  }

  async connect(record, expectedBuildId) {
    return connectRuntime({ record, expectedBuildId, protocol: PROTOCOL, openLink });
  }

  async stopOwnRuntime(cfg) {
    return stopRuntimeProcess(cfg, { terminals, hc });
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

  panelDelay(ms) {
    return new Promise(resolve => this.viewCx.timer.after(ms, resolve));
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
          this.scheduleReconnect();
        }
      }
    });
  }

  /** Retries 0.3 s, 1 s, 2 s, 5 s, then every 5 s; says so only after a second of trying. */
  scheduleReconnect() {
    if (this.reconnecting) return;
    this.reconnecting = true;
    this.reconnectHint = false;
    const started = Date.now();
    this.viewCx.spawn(async (tx) => {
      const delays = [300, 1000, 2000, 5000];
      let attempt = 0;
      while (this.reconnecting) {
        await wait(tx, delays[Math.min(attempt, delays.length - 1)]);
        attempt++;
        if (Date.now() - started > 1000 && !this.reconnectHint) {
          this.reconnectHint = true;
          this.changed();
        }
        try {
          const cfg = await this.config();
          const record = await this.readRecord(cfg.stateDir);
          if (!record) continue;
          const connected = await this.connect(record, cfg.buildId);
          this.ws = connected.ws;
          this.reconnecting = false;
          this.reconnectHint = false;
          this.state = "ready";
          this.detail = "已连接";
          this.error = null;
          this.startReadLoop(connected.ws, tx);
          tx.notify(this.panel);
          await this.loadSummaries(tx);
          if (this.selectedKey) this.openState(this.selectedKey);
          this.changed();
          return;
        } catch {}
      }
    });
  }

  async loadSummaries(cx) {
    try {
      const out = await this.request("state.list");
      const map = {};
      for (const summary of out?.summaries ?? []) map[summary.key] = summary;
      this.summaries = map;
      const live = {};
      for (const [key, summary] of Object.entries(map)) live[key] = phaseStatus(summary.phase);
      this.live = live;
      this.changed();
    } catch {}
  }

  onRuntimeEvent(msg, cx) {
    if (msg.event === "session.summary") {
      const summary = msg.summary;
      if (summary && summary.key) {
        const previous = this.summaries[summary.key];
        this.summaries = { ...this.summaries, [summary.key]: summary };
        this.notifySummary(previous, summary);
        const status = phaseStatus(summary.phase);
        if (this.live[summary.key] !== status) this.live = { ...this.live, [summary.key]: status };
        if (summary.key === this.selectedKey && summary.phase !== "idle" && !this.stateByKey[summary.key]) this.openState(summary.key);
        this.changed();
      }
      return;
    }
    if (msg.event === "session.patch") {
      this.applyPatch(msg, cx);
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
    }
  }

  /** Asks the Runtime for a session's full state and mirrors it into the view. */
  openState(key) {
    if (!key || !this.ws) return;
    this.request("session.open", { key })
      .then((out) => {
        if (!out || !out.state) return;
        this.stateByKey = { ...this.stateByKey, [key]: out.state };
        this.bridgeState(key);
        this.changed();
      })
      .catch(() => {});
  }

  applyPatch(msg, cx) {
    const key = msg.key;
    const current = this.stateByKey[key];
    if (!current) {
      this.openState(key);
      return;
    }
    if (msg.epoch !== current.epoch || msg.from !== current.rev) {
      // A missed patch or a restarted Runtime: never guess, re-open the snapshot.
      const rest = { ...this.stateByKey };
      delete rest[key];
      this.stateByKey = rest;
      this.openState(key);
      return;
    }
    const next = applyOps(current, Array.isArray(msg.ops) ? msg.ops : []);
    this.stateByKey = { ...this.stateByKey, [key]: next };
    if (Array.isArray(msg.ops) && msg.ops.some((op) => op.op === "append" && /[$\\]/.test(String(op.text ?? "")))) this.prefetchMathSoon();
    this.bridgeState(key, cx);
    this.changed();
  }

  /** Mirrors the Runtime's state of one session into the fields the render code reads. */
  bridgeState(key, cx) {
    const state = this.stateByKey[key];
    if (!state) return;
    const status = phaseStatus(state.phase);
    if (this.live[key] !== status) this.live = { ...this.live, [key]: status };
    if (state.error) this.liveErrors = { ...this.liveErrors, [key]: state.error.message };
    if (key !== this.selectedKey) {
      this.asksByKey = { ...this.asksByKey, [key]: state.asks || [] };
      return;
    }
    if (state.items.length || state.phase !== "idle") {
      if (!this.timeline.sticky) this.newWhileAway = true;
      // History page + live items, deduplicated by native id (live wins on a shared id).
      const liveIds = new Set(state.items.map((item) => item.id));
      const base = (this.previewBase[key] || []).filter((item) => !liveIds.has(item.id));
      this.items = base.length ? [...base, ...state.items] : state.items;
    }
    this.asksByKey = { ...this.asksByKey, [key]: state.asks || [] };
    const pending = (state.asks || [])[0] || null;
    if (pending) {
      if (this.askSeenId !== String(pending.id)) {
        this.askSeenId = null;
        this.resetAskUi(pending);
      }
    }
    if (state.settings) {
      if (state.settings.model) this.modelId = state.settings.model;
      if (state.settings.thinking) this.thinking = state.settings.thinking;
      if (state.settings.permission) this.permission = state.settings.permission;
    }
    this.progress = state.progress ?? null;
    this.usage = state.usage ?? null;
    if ((state.phase === "idle" || state.phase === "working") && !this.models.length && state.items.length) this.loadModels(this.viewCx);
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
      await this.loadSummaries(tx);
      this.request("pref.get", { key: "sidebarMode" })
        .then((out) => {
          if (out && (out.value === "time" || out.value === "project")) {
            this.sidebarMode = out.value;
            this.changed();
          }
        })
        .catch(() => {});
      this.request("pref.get", { key: "fontSize" })
        .then((out) => {
          const size = applyFontSize(out && out.value);
          if (size !== this.fontSize) {
            this.fontSize = size;
            this.changed();
          }
        })
        .catch(() => {});
      this.request("pref.get", { key: "processDetail" })
        .then((out) => {
          if (out && ["minimal", "standard", "complete"].includes(out.value)) {
            this.processDetail = out.value;
            this.changed();
          }
        })
        .catch(() => {});
      this.request("pref.get", { key: "sidebarWidth" })
        .then((out) => {
          const width = Number(out?.value);
          if (Number.isFinite(width) && width >= 220 && width <= 400) {
            this.sidebarWidth = Math.round(width);
            this.changed();
          }
        })
        .catch(() => {});
      this.scheduleHistorySync();
      this.request("pref.get", { key: "appearance" })
        .then((out) => {
          if (out && (out.value === "light" || out.value === "dark")) {
            this.appearance = out.value;
            this.changed();
          }
        })
        .catch(() => {});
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
      const [out, live] = await Promise.all([this.request("history.list", { machine, cached, workspace: inPanelLayout() }), this.request("session.list")]);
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

  cycleFontSize(cx) {
    const next = this.fontSize >= 18 ? 13 : this.fontSize + 1;
    this.fontSize = applyFontSize(next);
    this.request("pref.set", { key: "fontSize", value: this.fontSize }).catch(() => {});
    this.changed();
  }

  setHoverItem(key, cx) {
    if (this.hoverItem === key) return;
    this.hoverItem = key;
    this.changed();
  }

  toggleCodeWrap(cx) {
    this.codeWrap = !this.codeWrap;
    this.changed();
  }

  cycleProcessDetail(cx) {
    const order = ["minimal", "standard", "complete"];
    const next = order[(order.indexOf(this.processDetail) + 1) % order.length];
    this.processDetail = next;
    this.request("pref.set", { key: "processDetail", value: next }).catch(() => {});
    this.changed();
  }

  setHoverSession(key, cx) {
    if (this.hoverSession === key) return;
    this.hoverSession = key;
    this.changed();
  }

  /** Hover prefetch waits 120 ms so sweeping the pointer doesn't start a burst of reads. */
  schedulePrefetch(session, hovered) {
    const key = this.keyOf(session);
    const token = (this.prefetchTimers[key] || 0) + 1;
    this.prefetchTimers[key] = token;
    if (!hovered) return;
    this.viewCx.timer.after(120, () => {
      if (this.prefetchTimers[key] === token) this.prefetch(session);
    });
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
    if (this.selectedKey) {
      this.scrollMemory = { ...this.scrollMemory, [this.selectedKey]: { sticky: this.timeline.sticky, top: this.timeline.top } };
    }
    const seq = ++this.previewSeq;
    this.selected = session;
    this.selectedKey = key;
    const cached = this.previewCache.get(key);
    this.items = cached ? cached.items : [];
    this.askBusy = false;
    this.askSeenId = null;
    this.askIndex = 0;
    this.askAnswers = {};
    this.askCustom = {};
    this.askInput.set_value("");
    const pendingAsk = this.askFor(key);
    if (pendingAsk) this.resetAskUi(pendingAsk);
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
    this.newWhileAway = false;
    this.usage = null;
    this.sidebarWidth = 272;
    this.sidebarDragging = false;
    this.narrow = false;
    this.errorDetail = false;
    this.fileMenu = null;
    this.commandMenu = null;
    this.fileSeq = 0;
    this.progress = null;
    this.progressOpen = false;
    this.askShownAt = 0;
    this.sidebarCollapsed = false;
    this.stopArmedAt = 0;
    this.escHint = "";
    this.pageMore = true;
    this.pageBusy = false;
    this.fileMenu = null;
    this.usage = null;
    this.progress = null;
    this.gallery = false;
    this.galleryOpen = true;
    this.progressOpen = false;
    this.stopArmedAt = 0;
    this.escHint = "";
    this.recall = null;
    this.searchOpen = false;
    this.searchHits = [];
    this.searchIndex = 0;
    this.searchCurrentId = null;
    if (this.narrow) this.sidebarCollapsed = true;
    const remembered = this.scrollMemory[key];
    if (remembered && !remembered.sticky) {
      this.timeline.sticky = false;
      this.timeline.top = remembered.top;
    } else {
      this.timeline.toBottom();
    }
    this.error = null;
    this.settingDraft = true;
    this.composer.set_value(this.drafts[key] ?? "");
    this.settingDraft = false;
    if (cached) this.prefetchMath(this.viewCx);
    if (this.summaries[key] && this.summaries[key].phase !== "idle") this.openState(key);
    this.changed();
    try {
      this.composer.focus();
    } catch {}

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
        this.previewBase = { ...this.previewBase, [key]: preview.items };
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
          session = { id: out.id, provider, machine, cwd: out.cwd ?? extra.cwd, title: "新对话", projectKey: project || "", projectName: "", fresh: true };
          this.sessions = [session, ...this.sessions];
        }
        this.selectSession(session, cx);
        await ensureProjectSpace(this, { ...session, cwd: out.cwd ?? session.cwd });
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
        await ensureProjectSpace(this, session);
        await this.request("session.connect", { machine: session.machine || this.activeMachine, provider: session.provider, sessionId: session.id });
        this.error = null;
      } catch (error) {
        this.error = messageOf(error);
      }
      this.changed();
    });
  }

  async sendInWorkspace(session, payload) {
    await ensureProjectSpace(this, session);
    return this.request("session.send", payload);
  }

  retryText(text, cx) {
    if (!this.selected || !this.ws) return;
    const session = this.selected;
    const clientId = `r-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    this.timeline.toBottom();
    this.sendInWorkspace(session, {
      machine: session.machine || this.activeMachine,
      provider: session.provider,
      sessionId: session.id,
      text: String(text ?? ""),
      attachments: [],
      clientId,
    })
      .then(() => this.changed())
      .catch((error) => {
        this.error = messageOf(error);
        this.changed();
      });
  }

  queueAction(action, id, text, cx) {
    if (!this.selectedKey || !this.ws) return;
    const extra = { key: this.selectedKey, action, id };
    if (text !== undefined) extra.text = text;
    this.request("session.queue", extra)
      .then(() => this.changed())
      .catch((error) => {
        this.error = messageOf(error);
        this.changed();
      });
  }

  editQueued(id, text, cx) {
    this.setComposer(text);
    this.queueAction("remove", id, undefined, cx);
  }

  notifySummary(previous, summary) {
    const w = herdrWindow ? herdrWindow() : null;
    const away = Boolean(w) && (w.visible === false || w.active === false);
    if (!away) return;
    const session = this.sessions.find((entry) => this.keyOf(entry) === summary.key);
    const title = session ? String(session.title || "对话") : "对话";
    if (summary.asks > 0 && (!previous || previous.asks === 0)) {
      try {
        notify({ title: "需要你处理", body: title, level: "warning" });
      } catch {}
    } else if (previous && previous.phase === "working" && summary.phase !== "working" && summary.phase !== "error") {
      try {
        notify({ title: "回复完成", body: title, level: "info" });
      } catch {}
    }
  }

  /** "@query" opens the project file picker; a leading "/" opens the agent command menu. */
  checkTrigger() {
    const range = this.composer.selected_range ? this.composer.selected_range() : null;
    const text = String(this.composer.value() ?? "");
    const at = range && Number(range.end) > 0 ? Number(range.end) : text.length;
    const beforeCursor = text.slice(0, at);
    const slash = /^\/([^\s]*)$/.exec(beforeCursor);
    if (slash) {
      if (this.fileMenu) this.fileMenu = null;
      const items = commandsFor(this.activeAgent, slash[1]);
      this.commandMenu = items.length ? { query: slash[1], start: 0, items } : null;
      this.menuIndex = 0;
      this.changed();
      return;
    }
    if (this.commandMenu) this.commandMenu = null;
    const match = /(^|\s)@([^\s@]*)$/.exec(beforeCursor);
    if (!match) {
      if (this.fileMenu) {
        this.fileMenu = null;
        this.changed();
      }
      return;
    }
    const query = match[2];
    const start = match.index + match[1].length;
    if (this.fileMenu && this.fileMenu.query === query) return;
    this.fileMenu = { query, start, items: [] };
    this.menuIndex = 0;
    const seq = ++this.fileSeq;
    const session = this.selected;
    if (!session || !this.ws) return;
    this.request("files.search", {
      machine: session.machine || this.activeMachine,
      provider: session.provider,
      sessionId: session.id,
      query,
    })
      .then((out) => {
        if (seq !== this.fileSeq || !this.fileMenu) return;
        const items = Array.isArray(out?.files) ? out.files : [];
        this.fileMenu = { ...this.fileMenu, items };
        this.menuIndex = Math.min(this.menuIndex || 0, Math.max(0, items.length - 1));
        this.changed();
      })
      .catch(() => {
        if (seq !== this.fileSeq || !this.fileMenu) return;
        this.fileMenu = { ...this.fileMenu, items: [] };
        this.changed();
      });
  }

  menuItems() {
    if (this.commandMenu) return this.commandMenu.items || [];
    if (this.fileMenu) return this.fileMenu.items || [];
    return [];
  }

  moveMenu(delta, cx) {
    const items = this.menuItems();
    if (!items.length) return;
    const next = ((this.menuIndex || 0) + delta + items.length) % items.length;
    this.menuIndex = next;
    this.changed();
  }

  pickActiveMenu(cx) {
    const items = this.menuItems();
    if (!items.length) return;
    const index = Math.max(0, Math.min(items.length - 1, this.menuIndex || 0));
    if (this.commandMenu) this.pickCommandMenuItem(items[index], cx);
    else if (this.fileMenu) this.pickFileMenuItem(String(items[index]), cx);
  }

  pickCommandMenuItem(item, cx) {
    this.commandMenu = null;
    this.menuIndex = 0;
    this.setComposer("");
    if (item.action === "plan") this.togglePlan(cx);
    else if (item.action === "goal") this.toggleGoal(cx);
    else if (item.action === "model") {
      this.modelMenuOpen = true;
      if (!this.models.length) this.loadModels(cx);
    } else {
      this.setComposer("/" + item.name + " ");
    }
    this.changed();
  }

  pasteClipboardImage(cx) {
    const key = this.selectedKey;
    if (!key || !this.ws) return;
    this.request("attach.fromClipboard", {})
      .then((out) => {
        const path = out && out.path ? String(out.path) : "";
        if (!path) throw new Error("剪贴板中没有图片");
        const next = [...(this.attachmentDrafts[key] || []), path];
        this.draftBook.setAttachments(key, next);
        if (this.selectedKey === key) this.attachments = next;
        this.error = null;
        this.changed();
      })
      .catch((error) => {
        this.error = messageOf(error);
        this.changed();
      });
  }

  pickFileMenuItem(relPath, cx) {
    const menu = this.fileMenu;
    if (!menu) return;
    this.menuIndex = 0;
    const text = String(this.composer.value() ?? "");
    const insert = "@" + relPath + " ";
    const next = text.slice(0, menu.start) + insert + text.slice(menu.start + 1 + menu.query.length);
    this.fileMenu = null;
    this.setComposer(next);
    this.changed();
  }

  sidebarDragStart(cx) {
    this.sidebarDragging = true;
    this.changed();
  }

  sidebarDragMove(event, cx) {
    if (!this.sidebarDragging) return;
    const x = Number(event?.position?.x ?? 0) / uiScale();
    const next = Math.max(220, Math.min(400, Math.round(x)));
    if (next !== this.sidebarWidth) {
      this.sidebarWidth = next;
      this.changed();
    }
  }

  sidebarDragEnd(cx) {
    if (!this.sidebarDragging) return;
    this.sidebarDragging = false;
    this.request("pref.set", { key: "sidebarWidth", value: this.sidebarWidth }).catch(() => {});
    this.changed();
  }

  addDroppedFiles(paths, cx) {
    const key = this.selectedKey;
    if (!key || !Array.isArray(paths) || !paths.length) return;
    const next = [...(this.attachments || []), ...paths];
    this.attachments = next;
    this.draftBook.setAttachments(key, next);
    this.changed();
  }

  toggleProgress(cx) {
    this.progressOpen = !this.progressOpen;
    this.changed();
  }

  /** Number keys pick an option of the question card (only while the box is empty). */
  askPick(index, cx) {
    const question = this.currentAskQuestion();
    const options = question && Array.isArray(question.options) ? question.options : [];
    const option = options[index];
    if (option) this.toggleAskOption(question, String(option.label), cx);
  }

  /** Enter on the card: next / submit for questions, the allow choice for approvals. Never in the first 500 ms. */
  askEnter(cx) {
    const ask = this.ask;
    if (!ask) return;
    if (Date.now() - (this.askShownAt || 0) < 500) return;
    if (Array.isArray(ask.questions) && ask.questions.length) {
      if (this.askIndex === ask.questions.length - 1) this.askSubmit(cx);
      else this.askNavigate(1, cx);
      return;
    }
    if (Array.isArray(ask.choices) && ask.choices.length) {
      const hasDetails = Boolean(ask.command) || Boolean(ask.cwd) || (Array.isArray(ask.changes) && ask.changes.length > 0);
      if (ask.kind === "permission" && !hasDetails) {
        const deny = this.denyChoice(ask);
        this.answerAsk({ choice: deny ? deny.id : "decline" }, cx);
        return;
      }
      const allow = ask.choices.find((choice) => choice.kind === "allow") || ask.choices[0];
      this.answerAsk({ choice: allow.id }, cx);
      return;
    }
    if (Array.isArray(ask.options) && ask.options.length) {
      this.answerAsk({ choice: String(ask.options[0]) }, cx);
      return;
    }
    if (ask.kind === "confirm") this.answerAsk({ confirmed: true }, cx);
  }

  toggleSidebar(cx) {
    this.sidebarCollapsed = !this.sidebarCollapsed;
    if (!this.narrow) this.sidebarWideCollapsed = this.sidebarCollapsed;
    this.changed();
  }

  handleEscape(cx) {
    if (this.searchOpen) {
      this.closeTimelineSearch(cx);
      return;
    }
    if (this.commandMenu || this.fileMenu) {
      this.commandMenu = null;
      this.fileMenu = null;
      this.changed();
      return;
    }
    if (this.permConfirm) {
      this.permConfirm = null;
      this.changed();
      return;
    }
    if (this.ask && !this.askBusy && (Array.isArray(this.ask.choices) || this.ask.kind === "confirm")) {
      const deny = this.denyChoice(this.ask);
      this.answerAsk(deny ? { choice: deny.id } : { cancelled: true }, cx);
      return;
    }
    const working = this.live[this.selectedKey] === "working";
    if (!working) return;
    const now = Date.now();
    if (this.stopArmedAt && now - this.stopArmedAt < 2500) {
      this.stopArmedAt = 0;
      this.escHint = "";
      this.stopSelected(cx);
      return;
    }
    this.stopArmedAt = now;
    this.escHint = "再按一次停止";
    this.changed();
    this.viewCx.timer.after(2500, () => {
      if (this.stopArmedAt && Date.now() - this.stopArmedAt >= 2500) {
        this.stopArmedAt = 0;
        this.escHint = "";
        this.changed();
      }
    });
  }

  composerContext() {
    return String(this.composer.value() ?? "").trim() ? "cih-composer" : "cih-empty";
  }

  insertNewline(cx) {
    this.composer.replace("\n");
    this.changed();
  }

  queueCurrent(cx) {
    // The Runtime queues a message sent while the session is working.
    this.send(cx);
  }

  setComposer(text) {
    this.settingDraft = true;
    this.composer.set_value(String(text ?? ""));
    this.settingDraft = false;
  }

  recallHistory(dir, cx) {
    if (this.fileMenu || this.commandMenu) {
      this.moveMenu(dir, cx);
      return;
    }
    const list = (this.sentHistory && this.sentHistory[this.selectedKey]) || [];
    if (!list.length) return;
    if (dir < 0) {
      if (this.recall == null) this.recallDraft = String(this.composer.value() ?? "");
      const next = this.recall == null ? list.length - 1 : Math.max(0, this.recall - 1);
      this.recall = next;
      this.setComposer(list[next]);
    } else {
      if (this.recall == null) return;
      const next = this.recall + 1;
      if (next >= list.length) {
        this.recall = null;
        this.setComposer(this.recallDraft ?? "");
      } else {
        this.recall = next;
        this.setComposer(list[next]);
      }
    }
    this.changed();
  }

  send(cx) {
    if (!this.selected || !this.ws || this.sending) return;
    const text = this.composer.value().trim();
    const attachments = (this.attachments || []).map((path) => ({ path }));
    if (!text && !attachments.length) return;
    const session = this.selected;
    const key = this.selectedKey;
    const clientId = `c-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const keptAttachments = this.attachments || [];
    this.pendingSends[clientId] = { key, text, attachments: attachments.map((a) => ({ ...a })) };
    // The message leaves this session's composer at once, whatever happens to the request.
    this.drafts[key] = "";
    this.attachmentDrafts[key] = [];
    this.settingDraft = true;
    if (this.selectedKey === key) {
      this.composer.set_value("");
      this.attachments = [];
    }
    this.settingDraft = false;
    if (text) {
      const list = (this.sentHistory[key] || []).filter((entry) => entry !== text);
      list.push(text);
      this.sentHistory = { ...this.sentHistory, [key]: list.slice(-50) };
    }
    this.recall = null;
    this.timeline.toBottom();
    this.sending = true;
    this.error = null;
    this.changed();
    this.request("draft.set", { key, text: "" }).catch(() => {});
    cx.spawn(async (cx) => {
      try {
        await this.sendInWorkspace(session, {
          machine: session.machine || this.activeMachine,
          provider: session.provider,
          sessionId: session.id,
          text,
          attachments,
          clientId,
        });
        delete this.pendingSends[clientId];
      } catch (error) {
        this.error = messageOf(error);
        // Hand the text back to the session it was typed in; never overwrite what is typed elsewhere.
        if (!this.drafts[key]) {
          this.drafts[key] = text;
          this.attachmentDrafts[key] = keptAttachments;
          if (this.selectedKey === key) {
            this.settingDraft = true;
            this.composer.set_value(text);
            this.attachments = [...keptAttachments];
            this.settingDraft = false;
          }
        }
      }
      this.sending = false;
      this.changed();
    });
  }

  retryItem(item, cx) {
    if (!this.selected || !this.ws || this.sending) return;
    const payload = this.pendingSends[item.clientId] || { text: String(item.text ?? ""), attachments: [] };
    const session = this.selected;
    const key = this.selectedKey;
    const clientId = `r-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    this.pendingSends[clientId] = { key, text: payload.text, attachments: payload.attachments || [] };
    const dismissed = new Set(this.dismissedFailed || []);
    dismissed.add(item.id);
    this.dismissedFailed = dismissed;
    this.timeline.toBottom();
    this.sending = true;
    this.changed();
    cx.spawn(async (cx) => {
      try {
        await this.sendInWorkspace(session, {
          machine: session.machine || this.activeMachine,
          provider: session.provider,
          sessionId: session.id,
          text: String(payload.text ?? ""),
          attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
          clientId,
        });
        delete this.pendingSends[clientId];
      } catch (error) {
        this.error = messageOf(error);
      }
      this.sending = false;
      this.changed();
    });
  }

  restoreItem(item, cx) {
    const key = this.selectedKey;
    if (!key) return;
    const payload = this.pendingSends[item.clientId] || { text: String(item.text ?? ""), attachments: [] };
    const text = String(payload.text ?? item.text ?? "");
    this.draftBook.setText(key, text);
    this.draftBook.setAttachments(key, payload.attachments || []);
    if (this.selectedKey === key) {
      this.settingDraft = true;
      this.composer.set_value(text);
      this.attachments = (payload.attachments || []).map((a) => (typeof a === "string" ? a : a.path)).filter(Boolean);
      this.settingDraft = false;
    }
    this.changed();
  }

  loadToolOutput(item, cx) {
    if (!this.selected || !this.ws) return;
    const session = this.selected;
    const id = String(item.id);
    this.request("tool.output", {
      machine: session.machine || this.activeMachine,
      provider: session.provider,
      sessionId: session.id,
      itemId: id,
    })
      .then((out) => {
        this.fullToolOutputs = { ...this.fullToolOutputs, [id]: String(out?.output ?? "") };
        this.changed();
      })
      .catch((error) => {
        this.error = messageOf(error);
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
    const ask = this.ask;
    if (!ask || !this.selected || this.askBusy) return;
    const session = this.selected;
    const key = this.selectedKey;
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
          askId: String(ask.id),
          answer,
        });
        const list = this.asksByKey[key] || [];
        this.asksByKey = { ...this.asksByKey, [key]: list.filter((a) => String(a.id) !== String(ask.id)) };
      } catch (error) {
        this.error = messageOf(error);
      }
      this.askBusy = false;
      this.changed();
    });
  }

  confirmFullAccess(cx) {
    this.permConfirm = null;
    this.setControl("set_permission_mode", { mode: "full" }, cx);
    this.changed();
  }

  cancelFullAccess(cx) {
    this.permConfirm = null;
    this.changed();
  }

  askListMeta(ask) {
    const list = (this.asksByKey && this.asksByKey[this.selectedKey]) || [];
    if (list.length <= 1) return "";
    const index = list.findIndex((entry) => String(entry.id) === String(ask && ask.id));
    return `${index >= 0 ? index + 1 : 1} / ${list.length}`;
  }

  toggleAskDiff(key, cx) {
    const next = new Set(this.expandedAskDiff || []);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.expandedAskDiff = next;
    this.changed();
  }

  denyChoice(ask) {
    const choices = ask && Array.isArray(ask.choices) ? ask.choices : [];
    return choices.find((choice) => choice.kind === "deny") || choices.find((choice) => choice.kind !== "allow" && choice.kind !== "allow_always") || null;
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
    const key = this.selectedKey;
    // Prefer the Runtime's cache: opening a model menu must not launch an agent.
    this.request("models.list", { provider: session.provider })
      .then((out) => {
        if (this.selectedKey !== key) return;
        const cached = Array.isArray(out?.models) ? out.models : [];
        if (cached.length) {
          this.models = cached;
          this.changed();
          return;
        }
        // A live session can report models without an extra launch.
        if (this.live[key] === "working" || this.live[key] === "connecting" || this.live[key] === "ask") {
          return this.request("session.control", {
            machine: session.machine || this.activeMachine,
            provider: session.provider,
            sessionId: session.id,
            op2: "models",
            payload: {},
          }).then((res) => {
            if (this.selectedKey !== key) return;
            this.models = Array.isArray(res?.models) ? res.models : [];
            this.changed();
          });
        }
        this.models = [];
        this.changed();
      })
      .catch(() => {
        if (this.selectedKey === key) this.changed();
      });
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

  resetSidebarScroll() {
    if (!this.sidebarTimeline) return;
    this.sidebarTimeline.sticky = false;
    this.sidebarTimeline.top = 0;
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
    copyToClipboard(cx, text);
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
    if (this.items.length > this.timelineLimit) {
      this.timeline.prepended();
      this.timelineLimit += 30;
      this.changed();
      return;
    }
    if (!this.selected || !this.ws || this.pageBusy || this.pageMore === false) return;
    const session = this.selected;
    const key = this.selectedKey;
    const before = this.items.length ? String(this.items[0].id) : "";
    this.pageBusy = true;
    this.request("history.page", {
      machine: session.machine || this.activeMachine,
      provider: session.provider,
      sessionId: session.id,
      before,
      limit: 50,
    })
      .then((out) => {
        if (this.selectedKey !== key) return;
        const older = Array.isArray(out?.items) ? out.items : [];
        if (older.length) {
          this.timeline.prepended();
          this.items = [...older, ...this.items];
          this.timelineLimit += older.length;
        }
        this.pageMore = Boolean(out?.more);
        this.pageBusy = false;
        this.changed();
      })
      .catch((error) => {
        this.pageBusy = false;
        this.error = messageOf(error);
        this.changed();
      });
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

  openTimelineSearch(cx) {
    this.searchOpen = true;
    this.changed();
    try {
      this.timelineSearchInput.focus();
    } catch {}
  }

  closeTimelineSearch(cx) {
    this.searchOpen = false;
    this.searchHits = [];
    this.searchIndex = 0;
    this.searchCurrentId = null;
    this.changed();
  }

  applyTimelineSearch(query) {
    const q = String(query || "").trim().toLowerCase();
    const hits = [];
    if (q) {
      for (const item of this.items) {
        const hay = [item.text, item.name, item.detail, item.output].filter(Boolean).join("\n").toLowerCase();
        if (hay.includes(q)) hits.push(item.id);
      }
    }
    this.searchHits = hits;
    this.searchHitIds = new Set(hits);
    this.searchIndex = 0;
    this.searchCurrentId = hits[0] ?? null;
    if (this.searchCurrentId) this.timeline.revealItem(this.searchCurrentId);
  }

  searchStep(delta, cx) {
    this.applyTimelineSearch(this.timelineSearchInput.value());
    if (!this.searchHits.length) return;
    const next = (this.searchIndex + delta + this.searchHits.length) % this.searchHits.length;
    this.searchIndex = next;
    this.searchCurrentId = this.searchHits[next];
    this.timeline.revealItem(this.searchCurrentId);
    this.changed();
  }

  navigateTurn(delta, cx) {
    const users = this.items.filter((item) => item.kind === "user");
    if (!users.length) return;
    const currentId = this.searchCurrentId;
    const currentIndex = currentId ? users.findIndex((item) => item.id === currentId) : -1;
    let next;
    if (currentIndex >= 0) next = Math.max(0, Math.min(users.length - 1, currentIndex + delta));
    else next = delta > 0 ? users.length - 1 : 0;
    this.searchCurrentId = users[next].id;
    this.timeline.revealItem(this.searchCurrentId);
    this.changed();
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
      .tooltip("更多操作")
      .w(28)
      .h(28)
      .items_center()
      .justify_center()
      .rounded(R.sm)
      .cursor_pointer()
      .hover((s) => s.bg(T.hover))
      .child(icon("more", 16, T.ink3));
    const detailLabel = { minimal: "简洁", standard: "标准", complete: "完整" }[this.processDetail] || "标准";
    const items = [
      menuItem("cip-menu-refresh", "刷新", false, (c) => { this.moreMenuOpen = false; this.refresh(c); }),
      menuItem("cip-menu-detail", `过程详细程度：${detailLabel}`, false, (c) => { this.moreMenuOpen = false; this.cycleProcessDetail(c); }),
      menuItem("cip-menu-font", `字体大小：${this.fontSize}`, false, (c) => { this.moreMenuOpen = false; this.cycleFontSize(c); }),
    ];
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
      .child(iconBtn("cip-sidebar-toggle", "panel", (c) => this.toggleSidebar(c), { color: T.ink3, box: 28, size: 15, tip: this.sidebarCollapsed ? "展开侧栏" : "收起侧栏" }))
      .child(div().flex_1().min_w(0).whitespace_nowrap().truncate().text_size(F.body).line_height("22px").font_semibold().text_color(T.ink).child(title))
      .when(this.searchOpen, (el) =>
        el.child(
          h_flex()
            .id("cip-timeline-search")
            .h(30)
            .px(8)
            .gap(4)
            .items_center()
            .rounded(R.sm)
            .bg(T.control)
            .child(icon("search", 13, T.caption))
            .child(Input.new(this.timelineSearchInput).w(150).h(24).text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink).bg(T.control).border_1().border_color(T.control))
            .child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(this.searchHits.length ? `${this.searchIndex + 1}/${this.searchHits.length}` : "无匹配"))
            .child(iconBtn("cip-find-prev", "arrow-up", (c) => this.searchStep(-1, c), { color: T.ink3, box: 22, size: 12, tip: "上一处" }))
            .child(iconBtn("cip-find-next", "arrow-down", (c) => this.searchStep(1, c), { color: T.ink3, box: 22, size: 12, tip: "下一处" }))
            .child(iconBtn("cip-find-close", "x", (c) => this.closeTimelineSearch(c), { color: T.ink3, box: 22, size: 12, tip: "关闭查找" })),
        ),
      )
      .when(Boolean(statusNode), (el) => el.child(statusNode))
      .child(
        popover("cip-more-menu", "top_right", this.moreMenuOpen, (open, c) => {
          this.moreMenuOpen = open;
          this.changed();
        }, trigger, menuShell(160).children(items)),
      );
  }

  rightPanel(cx) {
    if (this.gallery) return renderGallery(this, cx);
    if (!this.selected) {
      const machine = this.machines.find((m) => m.name === this.activeMachine);
      const machineLabel = String((machine && (machine.label || machine.name)) || this.activeMachine || "本机");
      const recent = (this.projects || []).filter((p) => p.provider === this.activeAgent).slice(0, 3);
      return h_flex()
        .flex_1()
        .min_w(0)
        .min_h(0)
        .h_full()
        .justify_center()
        .bg(T.bg)
        .child(
          v_flex()
            .w_full()
            .max_w(420)
            .px(24)
            .gap(12)
            .items_center()
            .child(icon("message", 28, T.caption))
            .child(div().text_size(F.body).line_height("22px").font_semibold().text_color(T.ink).child("开始新对话"))
            .child(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink3).child(`当前机器：${machineLabel}`))
            .child(primaryBtn("cip-empty-new", "选择目录开始", (c) => this.newSession(null, c)))
            .when(recent.length > 0, (el) =>
              el.child(
                v_flex().w_full().gap(4).pt(8).children(
                  [div().px(4).text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child("最近项目")].concat(
                    recent.map((project) =>
                      h_flex().id(`cip-empty-project-${project.key}`).tab_index(tabIndex(`cip-empty-project-${project.key}`)).h(32).px(8).gap(6).items_center().rounded(R.sm).cursor_pointer()
                        .hover((s) => s.bg(T.hover))
                        .on_click((_e, c) => this.newSession(project.key, c))
                        .focus((el) => el.border_2().border_color(T.blue))
                        .on_key_down((e, c) => { if (isActivationKey(e)) { this.newSession(project.key, c); c.stop_propagation(); } })
                        .child(icon("folder", 14, T.ink3))
                        .child(div().flex_1().min_w(0).truncate().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(String(project.name || "未命名项目"))),
                    ),
                  ),
                ),
              ),
            ),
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
                .h(32)
                .when(this.newWhileAway, (x) => x.px(12))
                .when(!this.newWhileAway, (x) => x.w(32))
                .rounded_full()
                .gap(4)
                .bg(T.bg)
                .border_1()
                .border_color(this.newWhileAway ? T.blue : T.line2)
                .shadow_sm()
                .items_center()
                .justify_center()
                .cursor_pointer()
                .hover((s) => s.bg(T.hover))
                .on_click((_e, c) => {
                  this.newWhileAway = false;
                  this.timeline.toBottom();
                  this.changed();
                })
                .child(icon("arrow-down", this.newWhileAway ? 13 : 16, this.newWhileAway ? T.blue : T.ink2))
                .when(this.newWhileAway, (x) => x.child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.blue).child("新内容"))),
            ),
          ),
      )
      .when(Boolean(this.error), (el) =>
        el.child(
          h_flex().w_full().justify_center().child(
            v_flex()
              .w_full()
              .max_w(COLUMN)
              .px(24)
              .pb(4)
              .gap(2)
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .child(icon("alert", 13, T.red))
                  .child(div().flex_1().min_w(0).text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.red).child(friendlyError(this.error)))
                  .child(
                    linkBtn("cip-error-detail", this.errorDetail ? "收起" : "详情", (c) => {
                      this.errorDetail = !this.errorDetail;
                      this.changed();
                    }, T.ink3),
                  ),
              )
              .when(Boolean(this.errorDetail), (child) =>
                child
                  .child(div().pl(19).text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(prose("cip-error-raw", String(this.error), T.ink3)))
                  .child(h_flex().pl(19).child(linkBtn("cip-error-copy", this.copied === "err-raw" ? "已复制" : "复制详情", (c) => this.copyText("err-raw", String(this.error ?? ""), c), T.ink3))),
              ),
          ),
        ),
      )
      .when(Boolean(this.escHint), (el) =>
        el.child(
          h_flex().w_full().justify_center().child(
            h_flex()
              .w_full()
              .max_w(COLUMN)
              .px(24)
              .pb(4)
              .items_center()
              .child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(String(this.escHint))),
          ),
        ),
      )
      .when(Boolean(this.reconnectHint), (el) =>
        el.child(
          h_flex().w_full().justify_center().child(
            h_flex()
              .w_full()
              .max_w(COLUMN)
              .px(24)
              .pb(4)
              .gap(6)
              .items_center()
              .child(icon("rotate", 13, T.ink3))
              .child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child("正在重新连接…")),
          ),
        ),
      )
      .when(Boolean(cards), (el) => el.child(cards))
      .child(renderComposer(this, cx));
  }

  render(cx) {
    navigatePanel(this, cx);
    applyTheme(this.appearance);
    return h_flex()
      .id("chat-in-herdr")
      .key_context("cih-root")
      .on_action("cih_toggle_sidebar", (_e, c) => this.toggleSidebar(c))
      .on_action("cih_new_chat", (_e, c) => this.newSession(null, c))
      .on_action("cih_focus_search", () => this.search.focus())
      .on_action("cih_find", (_e, c) => this.openTimelineSearch(c))
      .on_action("cih_turn_prev", (_e, c) => this.navigateTurn(-1, c))
      .on_action("cih_turn_next", (_e, c) => this.navigateTurn(1, c))
      .on_action("cih_escape", (_e, c) => this.handleEscape(c))
      .relative()
      .size_full()
      .min_h(0)
      .bg(T.bg)
      .text_color(T.ink)
      .on_size_change((size, cx) => {
        const narrow = size.width / uiScale() < 760;
        if (narrow !== this.narrow) {
          this.narrow = narrow;
          if (narrow) {
            this.sidebarWideCollapsed = this.sidebarCollapsed;
            this.sidebarCollapsed = true;
          } else {
            this.sidebarCollapsed = this.sidebarWideCollapsed;
          }
          cx.timer.after(0, () => this.changed());
        }
      })
      .when(!this.sidebarCollapsed && !this.narrow, (el) => el.child(this.sidebar))
      .child(this.panel)
      .when(this.narrow && !this.sidebarCollapsed, (el) =>
        el.child(div().absolute().left(0).top(0).bottom(0).shadow_md().child(this.sidebar)),
      );
  }
}
