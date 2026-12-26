// Chat in Herdr native page: DSH-style sidebar, timeline, composer and cards
// over one local Runtime (transport.js) that drives official agents via Herdr.
import { View, div, image } from "gpui-kit";
import { inPanelLayout, navigatePanel, publishAgents } from "./panel-hooks.js";
import { h_flex, v_flex, Input, InputState, TextareaState, TextView } from "gpui-base";
import { appHome, checking, hc, notify, pickFiles, pickFolder, readTextFile, terminals, window as herdrWindow } from "herdr";
import { T, F, R, columns, uiScale, applyTheme, applyFontSize } from "./render/tokens.js";
import { hasMath, mathParts, prose } from "./render/markdown.js";
import { renderSidebar, AGENTS } from "./render/sidebar.js";
import { timelineView } from "./render/timeline.js";
import { releaseEditors } from './render/code-view.js';
import { renderComposer, commandsFor, activity } from "./render/composer.js";
import { renderCards } from "./render/cards.js";
import { icon, iconBtn, linkBtn, menuShell, menuItem, popover, dot, primaryBtn, tabIndex, isActivationKey } from "./render/ui.js";
import { renderGallery } from "./render/components.js";
import { Timeline } from "./render/vlist.js";
import { DraftBook } from "./drafts.js";
import { copyToClipboard } from "./actions.js";
import { openLink } from "./transport.js";
import { applyOps, joinPages, mergeTimeline, phaseStatus, sessionLiveKey, friendlyError, messageOf, parseJson, wait } from "./store.js";
import { readConfig, readRecord as readRecordFile, connectWithin, stopOwnRuntime as stopRuntimeProcess } from "./connection.js";


const MOD = "chat-in-herdr";
const PROTOCOL = 2;
const PREVIEWS_KEPT = 40;
const PREFETCH = 4; // sessions at the top of the list read ahead of a click
const STATES_KEPT = 8; // live states of sessions left, shown at once when they are opened again
const IMAGE = /\.(?:png|jpe?g|gif|webp)$/i;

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
    this.sidebarMode = "project";
    this.agentFilter = null;
    this.agentMenu = false;
    this.workspaceMenu = false;
    this.filterMenu = false;
    this.sidebarSearch = false;
    this.archivedOnly = false;
    this.projectMenu = null;
    this.blankSessions = new Map();
    this.workspaceAgents = new Map();
    this.newWhileAway = false;
    this.sidebar = cx.new(pane((c) => { applyTheme(this.appearance); return renderSidebar(this, c); }));
    this.panel = cx.new(pane((c) => { applyTheme(this.appearance); return this.rightPanel(c); }));
    this.previewFocus = cx.focus_handle();
    this.previewLayer = cx.new(pane(() => this.imageOverlay()));
    this.state = "starting";
    this.detail = "正在连接本地 Runtime…";
    this.runtime = null;
    this.ws = null;
    this.windowWasVisible = true;
    this.pending = new Map();
    this.pendingSends = {};
    this.outbox = {}; // key → messages shown before the Runtime has them, or that never got there
    this.dismissedFailed = new Set();
    this.status = null;
    this.error = null;
    this.projects = [];
    this.projectLimits = {};
    this.projectRevision = 0;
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
    this.dirtyDrafts = new Set();
    this.lastSelection = {};
    this.pendingAnswers = new Set();
    this.answerDrafts = new Map();
    this.stopping = new Set();
    this.queueEdits = new Map();
    this.live = {};
    this.liveErrors = {};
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
    this.askFocus = cx.focus_handle();
    this.moreShown = {};
    this.askIndex = 0;
    this.askAnswers = {};
    this.askCustom = {};
    this.attachments = [];
    this.sentMedia = new Map();
    this.imageViewer = null;
    this.timelineCache = new Map();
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
    this.width = 1100;
    this.firstPrompts = {};
    this.sidebarCollapsed = false;
    this.sidebarWideCollapsed = false;
    this.height = 700;
    this.sidebarWidth = 264;
    this.sidebarDragging = false;
    this.hoverSession = null;
    this.sessionMenuKey = null;
    this.sessionLabels = {};
    this.renameKey = null;
    this.renameInput = InputState.new({ placeholder: "对话名称" });
    this.renameInput.on("submit", () => this.finishRename());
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
    this.models = [];
    this.modelSearch = InputState.new({ placeholder: '搜索模型…' });
    this.modelSearch.on('change', () => this.changed());
    this.modelsLoading = false;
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
    this.composer = TextareaState.new({ placeholder: "发消息或创建任务…" });
    this.composer.set_auto_grow(1, 10);
    this.scrollMemory = {};
    this.fileMenu = null;
    this.commandMenu = null;
    this.menuIndex = 0;
    this.search.on("change", () => this.filterSidebar(this.search.value()));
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
      if (this.previewFocusTransfer) { this.previewFocusTransfer = false; return; }
      this.changed();
    });
    this.composer.on("blur", () => {
      this.composerFocused = false;
      if (!this.imageViewer) this.changed();
    });
    // Enter sends, Shift+Enter is a newline, Alt+Enter queues while the agent works,
    // Only an open suggestion list intercepts vertical movement.
    cx.bind_keys([
      { keystroke:'left', action:'cih_photo_prev', context:'cih-photo' },
      { keystroke:'right', action:'cih_photo_next', context:'cih-photo' },
      { keystroke:'escape', action:'cih_photo_close', context:'cih-photo' },
      { keystroke: "enter", action: "cih_send", context: "cih-composer > Input" },
      { keystroke: "enter", action: "cih_send", context: "cih-empty > Input" },
      { keystroke: "shift-enter", action: "cih_newline", context: "cih-composer > Input" },
      { keystroke: "shift-enter", action: "cih_newline", context: "cih-empty > Input" },
      { keystroke: "alt-enter", action: "cih_queue", context: "cih-composer > Input" },
      { keystroke: "alt-enter", action: "cih_queue", context: "cih-empty > Input" },
      { keystroke: 'up', action: 'cih_menu_prev', context: 'cih-suggest > Input' },
      { keystroke: 'down', action: 'cih_menu_next', context: 'cih-suggest > Input' },
      { keystroke: 'enter', action: 'cih_menu_tab', context: 'cih-suggest > Input' },
      { keystroke: 'tab', action: 'cih_menu_tab', context: 'cih-suggest > Input' },
      { keystroke: 'shift-enter', action: 'cih_newline', context: 'cih-suggest > Input' },
      { keystroke: "tab", action: "cih_menu_tab", context: "cih-composer > Input" },
      { keystroke: "tab", action: "cih_menu_tab", context: "cih-empty > Input" },
      { keystroke: "ctrl-n", action: "cih_new_chat", context: "cih-root" },
      { keystroke: "ctrl-k", action: "cih_focus_search", context: "cih-root" },
      { keystroke: "ctrl-b", action: "cih_toggle_sidebar", context: "cih-root" },
      { keystroke: "ctrl-f", action: "cih_find", context: "cih-root" },
      { keystroke: "ctrl-up", action: "cih_turn_prev", context: "cih-transcript" },
      { keystroke: "ctrl-down", action: "cih_turn_next", context: "cih-transcript" },
      { keystroke: "escape", action: "cih_escape", context: "cih-root" },
      { keystroke: "escape", action: "cih_ask_deny", context: "cih-ask" },
      ...Array.from({ length: 9 }, (_, i) => ({ keystroke: String(i + 1), action: `cih_ask_${i + 1}`, context: "cih-empty > Input" })),
    ]);
    this.askInput.on("change", () => {
      const question = this.currentAskQuestion();
      if (question) this.askCustom[question.id] = this.askInput.value();
    });
    this.askInput.on("submit", () => this.askSubmitInput());
    cx.spawn(async (cx) => {
      // `herdr-app check` runs init() for real; it must not start or stop a Runtime.
      if (!checking()) await this.boot(cx);
    });
  }

  /** Redraws what changed: always the panel, the sidebar only when something it shows did. */
  syncThumbnails() {
    if (!this.ws) return;
    const cache = this.thumbnails ??= new Map();
    const paths = new Set(this.attachments || []);
    if (this.imageViewer) {
      const { sources, index } = this.imageViewer;
      for (const offset of [0,-1,1]) {
        const source = sources[(index + offset + sources.length) % sources.length];
        if (source) paths.add(source);
      }
    }
    for (const source of this.visibleMedia ?? []) paths.add(source);
    for (const [source, entry] of cache) {
      if (paths.has(source)) continue;
      cache.delete(source);
      if (entry.path) this.request("attach.release", { path: entry.path }).catch(() => {});
    }
    for (const path of paths) {
      if (cache.has(path) || (!path.startsWith('inline:') && !IMAGE.test(path))) continue;
      const entry = {};
      cache.set(path, entry);
      this.request("attach.preview", path.startsWith('inline:') ? { imageRef: path.slice(7) } : { path }).then(out => {
        if (cache.get(path) !== entry) return this.request("attach.release", { path: out.path });
        entry.path = out.path;
        if (this.imageViewer) this.viewCx.notify(this.previewLayer);
        this.changed();
      }).catch(() => { if (cache.get(path) === entry) { entry.failed = true; if (this.imageViewer) this.viewCx.notify(this.previewLayer); this.changed(); } });
    }
  }

  mediaSources(item) {
    const live = this.sentMedia.get(`${this.selectedKey}:${item.clientId || item.id}`);
    return item.imageRefs?.map((ref, i) => ref ? `inline:${ref}` : live?.[i] ?? null) ?? live ?? [];
  }

  openImage(sources, index) {
    if (!sources[index] || this.imageViewer) return;
    this.imageViewer = { sources: [...sources], index };
    this.syncThumbnails();
    this.viewCx.notify(this.previewLayer);
    this.previewFocus.focus();
  }

  closeImage(restore = true) {
    if (!this.imageViewer) return;
    this.imageViewer = null;
    this.viewCx.notify(this.previewLayer);
    this.syncThumbnails();
    if (restore) {
      this.previewFocusTransfer = true;
      this.focusComposer();
    }
  }

  stepImage(delta) {
    const current = this.imageViewer;
    if (!current) return;
    const n = current.sources.length;
    this.imageViewer = { ...current, index: (current.index + delta + n) % n };
    this.syncThumbnails();
    this.viewCx.notify(this.previewLayer);
  }

  imageOverlay() {
    if (!this.imageViewer) return div().absolute().w(0).h(0);
    const { sources, index } = this.imageViewer;
    const entry = this.thumbnails?.get(sources[index]);
    return v_flex().absolute().top(0).right(0).bottom(0).left(0).bg('#141923e8').items_center().justify_center().gap(14)
      .id('cip-preview-layer').key_context('cih-photo').track_focus(this.previewFocus)
      .on_action('cih_photo_prev', () => this.stepImage(-1)).on_action('cih_photo_next', () => this.stepImage(1))
      .on_action('cih_photo_close', () => this.closeImage())
      .on_click((e,c) => { c.stop_propagation(); if (!(e.click_count > 1)) this.closeImage(); })
      .on_scroll_wheel((_e,c) => c.stop_propagation())
      .child(div().id('cip-preview-content').on_click((_e,c) => c.stop_propagation())
        .child(entry?.path ? image(entry.path).max_w(Math.max(200, this.width - 110)).max_h(Math.max(140, this.height - 130)) :
          div().text_color(T.white).child(!sources[index] || entry?.failed ? '图片不可用' : '正在读取…')))
      .child(h_flex().id('cip-preview-controls').on_click((_e,c) => c.stop_propagation()).items_center().gap(12).bg(T.bg).px(10).py(4).rounded(R.sm)
        .when(sources.length > 1, el => el.child(iconBtn('image-prev','arrow-up', () => this.stepImage(-1), { tip:'上一张' }))
          .child(div().text_size(F.sm).text_color(T.ink2).child(`${index+1} / ${sources.length}`))
          .child(iconBtn('image-next','arrow-down', () => this.stepImage(1), { tip:'下一张' })))
        .child(iconBtn('image-close','x', () => this.closeImage(), { tip:'关闭预览' })));
  }

  changed() {
    const layout = `${this.narrow}:${this.sidebarCollapsed}`;
    if (layout !== this.rootLayout) {
      this.rootLayout = layout;
      this.viewCx.notify();
    }
    if (this.summaryRows !== this.summaries || this.summarySessions !== this.sessions) {
      this.summaryRows = this.summaries;
      this.summarySessions = this.sessions;
      publishAgents(this);
    }
    this.syncThumbnails();
    // Everything the sidebar reads. These are replaced, never mutated, so comparing references is enough.
    const seen = [
      this.machines, this.activeMachine, this.machineMenuOpen, this.activeAgent, this.query, this.projects, this.sessions,
      this.collapsed, this.selectedKey, this.live, this.state, this.error, this.detail, this.asksByKey, this.appearance, this.summaries, this.sidebarMode,
      this.sidebarWidth, this.sidebarDragging, this.hoverSession, this.sessionMenuKey, this.renameKey, this.sessionLabels, this.firstPrompts,
      this.agentFilter, this.sidebarSearch, this.filterMenu, this.hoverProject,
      this.archivedOnly, this.projectMenu,
      this.projectLimits, this.projectError,
    ];
    if (seen.some((value, i) => value !== this.sidebarSeen[i]) || !this.sidebarSeen.length) {
      this.sidebarSeen = seen;
      this.viewCx.notify(this.sidebar);
    }
    this.viewCx.notify(this.panel);
  }

  close() {
    for (const slot of this.editors?.values() ?? []) slot.state?.release();
    this.editors?.clear();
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
    if (this.syncing) return; // a second boot goes on with the same timers
    this.syncing = true;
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
    const token = JSON.stringify([this.selectedKey, id]);
    const draft = this.answerDrafts.get(token);
    this.askBusy = this.pendingAnswers.has(token);
    this.askIndex = draft?.index ?? 0;
    this.askAnswers = draft?.answers ?? {};
    this.askCustom = draft?.custom ?? {};
    this.askInput.set_value(draft?.input ?? "");
  }

  async config() {
    return readConfig({ appHome, readTextFile, mod: MOD });
  }

  async readRecord(stateDir) {
    return readRecordFile(stateDir, readTextFile);
  }

  async connect(record, expectedBuildId, ms = 2000) {
    return connectWithin({ record, expectedBuildId, protocol: PROTOCOL, openLink }, ms, (time) => wait(this.viewCx, time));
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

  /**
   * `onData` runs as soon as the answer is read, before the next message is:
   * a promise's then() would only see it after all that arrived together.
   */
  async request(op, extra = {}, onData = null) {
    const ws = this.ws;
    if (!ws) throw new Error("Runtime 未连接");
    const id = `m${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    return new Promise((resolve, reject) => {
      const done = (data) => {
        onData?.(data);
        resolve(data);
      };
      this.pending.set(id, { resolve: done, reject });
      ws.send({ ...extra, t: "req", id, op }).catch((error) => {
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

  /**
   * A connection to the Runtime, starting one when there is none (it ended, or is
   * another build). Resolves to {record, ws}; throws when that takes over 15 s.
   */
  async reachRuntime(tx, say = () => {}) {
    const cfg = await this.config();
    const known = await this.readRecord(cfg.stateDir);
    if (known) {
      try {
        return { record: known, ...(await this.connect(known, cfg.buildId, 700)) };
      } catch (error) {
        if (error?.stale || error?.protocol) {
          say("Runtime 版本过期，正在重启…");
          await this.stopOwnRuntime(cfg);
          await wait(tx, 250);
        }
      }
    }
    say("正在启动本地 Runtime…");
    // Harmless when it does run: the name is taken then, and the old record is tried again.
    const started = await hc([
      "run", "--bg", "--json", "--no-parent",
      "--name", cfg.name,
      "--label", "chat-in-herdr.role=runtime",
      "--", cfg.node, cfg.runtime, "serve", "--state-dir", cfg.stateDir, "--app-home", appHome(),
    ]).catch((error) => ({ stderr: messageOf(error) }));
    const output = String(started?.stderr || started?.stdout || "").trim();
    const deadline = Date.now() + 15000;
    let retryKnown = Date.now() + (/name_taken/.test(output) ? 0 : 4000);
    while (Date.now() < deadline) {
      const record = await this.readRecord(cfg.stateDir);
      if (record && (record.runtimeId !== known?.runtimeId || Date.now() >= retryKnown)) {
        try {
          return { record, ...(await this.connect(record, cfg.buildId)) };
        } catch {
          retryKnown = Date.now() + 1000;
        }
      }
      await wait(tx, 40);
    }
    throw new Error(output.slice(-200) || "Runtime 启动超时");
  }

  /** The link broke: tries at once, then less and less often; says so only after a second. */
  scheduleReconnect() {
    if (this.reconnecting) return;
    const attempt = (this.reconnecting = {});
    this.reconnectHint = false;
    this.viewCx.timer.after(1000, () => {
      if (this.reconnecting !== attempt) return;
      this.reconnectHint = true;
      this.changed();
    });
    this.viewCx.spawn(async (tx) => {
      for (let delay = 50; ; delay = Math.min(5000, delay * 4)) {
        await wait(tx, delay);
        if (this.reconnecting !== attempt) return;
        let reached;
        try {
          reached = await this.reachRuntime(tx);
        } catch {
          continue;
        }
        if (this.reconnecting !== attempt) {
          reached.ws.close(); // connected some other way meanwhile
          return;
        }
        this.adopt(reached, tx);
        this.state = "ready";
        this.detail = "已连接";
        this.error = null;
        this.changed();
        await this.loadSummaries(tx);
        await this.loadHistory(tx, { cached: true });
        this.changed();
        return;
      }
    });
  }

  /** Goes on with a new link. What was mirrored from the last one may be from a Runtime that is gone. */
  adopt({ record, ws }, tx) {
    this.reconnecting = false;
    this.reconnectHint = false;
    this.runtime = record;
    this.ws = ws;
    this.stateByKey = {};
    this.startReadLoop(ws, tx);
    for (const key of this.dirtyDrafts) this.saveDraft(key, this.drafts[key] ?? "", this.draftSeq[key]);
    if (this.selected && !this.selected.draft) {
      this.openState(this.selectedKey);
      this.loadPreview(this.selected);
      this.loadModels();
    }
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
        this.changed();
      }
      return;
    }
    if (msg.event === "models.changed") {
      const session = this.selected;
      if (!session || session.provider !== msg.provider || (session.machine || this.activeMachine) !== msg.machine) return;
      this.models = Array.isArray(msg.models) ? msg.models : [];
      this.changed();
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
    const request = this.openRequest = (this.openRequest || 0) + 1;
    this.request("session.open", { key }, (out) => {
      // Left meanwhile: the session.close sent then comes after this open.
      if (!out || !out.state || key !== this.selectedKey || request !== this.openRequest) return;
      const { [key]: _old, ...others } = this.stateByKey;
      const kept = Object.entries(others).slice(1 - STATES_KEPT);
      this.stateByKey = { ...Object.fromEntries(kept), [key]: out.state };
      this.bridgeState(key);
      if (!this.modelId && typeof out.historicalModel === "string") this.modelId = out.historicalModel;
      this.changed();
    }).catch(() => {});
  }

  applyPatch(msg, cx) {
    const key = msg.key;
    if (key !== this.selectedKey) return; // sent before the Runtime knew it was left
    const current = this.stateByKey[key];
    if (!current) return; // its snapshot is on the way
    if (msg.epoch !== current.epoch || msg.from !== current.rev) {
      // A missed patch or a restarted Runtime: never guess, re-open the snapshot.
      const rest = { ...this.stateByKey };
      delete rest[key];
      this.stateByKey = rest;
      this.openState(key);
      return;
    }
    const ops = Array.isArray(msg.ops) ? msg.ops : [];
    this.stateByKey = { ...this.stateByKey, [key]: applyOps(current, ops) };
    if (ops.some((op) => /[$\\]/.test(String((op.op === "append" ? op.text : op.op === "upsert" ? op.item.text : "") ?? "")))) this.prefetchMathSoon();
    if (!this.timeline.sticky && ops.some((op) => op.op === "append" || op.op === "upsert")) this.newWhileAway = true;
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
    if (key !== this.selectedKey) return;
    this.syncItems();
    const edit = this.queueEdits.get(key);
    if (edit && !edit.saving && !state.queue?.some(e => e.id === edit.id)) this.rescueQueued(key, edit);
    if ((this.asksByKey[key] || []).length || (state.asks || []).length) this.asksByKey = { ...this.asksByKey, [key]: state.asks || [] };
    const pending = (state.asks || [])[0] || null;
    if (pending) {
      if (this.askSeenId !== String(pending.id)) {
        this.askSeenId = null;
        this.resetAskUi(pending);
      }
    } else {
      this.askSeenId = null;
      this.askBusy = false;
      if (this.askFocus.is_focused()) this.focusComposer(); // answered somewhere else
    }
    if (state.settings) {
      if (state.settings.model) this.modelId = state.settings.model;
      if (state.settings.thinking) this.thinking = state.settings.thinking;
      if (state.settings.permission) this.permission = state.settings.permission;
    }
    this.progress = state.progress ?? null;
    this.usage = state.usage ?? null;
    // A finished plan waits for an answer; "keep revising" puts it away.
    this.plan = state.phase === "idle" && state.plan && state.plan.id !== this.planDismissed ? state.plan : null;
  }

  /** The one place this.items comes from: history pages, the live state, and what is still being sent. */
  syncItems() {
    const key = this.selectedKey;
    const live = this.stateByKey[key]?.items ?? [];
    const merged = mergeTimeline(this.previewBase[key] ?? [], live);
    const waiting = (this.outbox[key] ?? []).filter((entry) => !live.some((item) => item.id === entry.id));
    this.items = waiting.length ? [...merged, ...waiting] : merged;
  }

  setBase(key, items) {
    this.previewBase = { [key]: items }; // only the selected session's
    this.syncItems();
  }

  async boot(cx) {
    const tx = this.viewCx;
    this.state = "starting";
    this.error = null;
    this.detail = "正在连接本地 Runtime…";
    this.reconnecting = false;
    this.reconnectHint = false;
    this.changed();
    this.closeLink();
    try {
      const reached = await this.reachRuntime(tx, (detail) => {
        this.detail = detail;
        this.changed();
      });
      this.adopt(reached, tx);
      const machines = this.loadMachines(tx);
      this.status = await this.request("status");
      // Asking for the machines reaches herdr-core; this computer's list needn't wait for it.
      if (this.activeMachine !== "local") await machines;
      await this.loadSummaries(tx);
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
      const navigation = this.previewSeq;
      const last = this.request("pref.get", { key: "lastSession" }).catch(() => null);
      await this.loadHistory(tx);
      if (this.error) throw new Error(this.error);
      this.state = "ready";
      this.detail = "已连接";
      const saved = await last;
      if (!this.selectedKey && navigation === this.previewSeq) {
        const first = this.filteredSessions().find(s => this.keyOf(s) === saved?.value) ?? this.filteredSessions()[0];
        if (first) this.selectSession(first, tx);
        else this.newSession(null, tx);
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
    const request = this.historyRequest = (this.historyRequest || 0) + 1;
    if (!cached) {
      this.state = "loading";
      this.changed();
    }
    try {
      const revision = this.projectRevision;
      const [out, labels, registered] = await Promise.all([
        this.request("history.list", { machine, cached, workspace: inPanelLayout() }),
        this.request("pref.get", { key: `sessionLabels:${machine}` }).catch(() => null),
        machine === 'local' ? this.request('project.list') : null,
      ]);
      if (machine !== this.activeMachine || request !== this.historyRequest) return;
      if (labels?.value && typeof labels.value === "object" && !this.savingLabels) this.sessionLabels = labels.value;
      if (revision === this.projectRevision && registered) this.applyProjects(registered.projects);
      const sessions = out?.sessions ?? [];
      // A session just made has no file until its first answer.
      const listed = new Set(sessions.map((session) => this.keyOf(session)));
      const fresh = this.sessions.filter((session) => session.fresh && (session.machine || "local") === machine && !listed.has(this.keyOf(session)));
      this.sessions = [...fresh, ...sessions];
      // The open session's row may have a title or a file now.
      this.selected = sessions.find((session) => this.keyOf(session) === this.selectedKey) ?? this.selected;
      this.error = null;
    } catch (error) {
      if (request !== this.historyRequest) return;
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

  clearSelection() {
    this.timeline.detach();
    releaseEditors(this, true);
    this.closeImage(false);
    this.visibleMedia = new Set();
    this.projectMenu = null;
    this.queueMenu = this.sessionMenuKey = this.renameKey = null;
    this.askBusy = false;
    this.askSeenId = null;
    if (this.selectedKey) this.scrollMemory[this.selectedKey] = { sticky: this.timeline.sticky, top: this.timeline.top };
    if (this.selectedKey && this.ws && !this.selected?.draft) this.request("session.close", { key: this.selectedKey }).catch(() => {});
    this.previewSeq++;
    this.selected = null;
    this.selectedKey = null;
    this.setBase(null, []);
    this.setComposer("");
    this.attachments = [];
    this.error = null;
    this.previewLoading = false;
    this.permConfirm = null;
    this.modelMenuOpen = this.toolsOpen = this.moreMenuOpen = false;
    this.plan = null;
    this.goal = null;
  }

  preferredSession() {
    const saved = this.lastSelection[`${this.activeMachine}:${this.activeAgent}`];
    const rows = this.filteredSessions();
    return rows.find(s => this.keyOf(s) === saved) ?? rows[0];
  }

  selectMachine(name, cx) {
    if (name === this.activeMachine) return;
    this.clearSelection();
    this.activeMachine = name;
    this.archivedOnly = false;
    this.agentFilter = null;
    this.query = '';
    this.search.set_value('');
    this.sessionLabels = {};
    this.projects = [];
    this.sessions = [];
    this.changed();
    cx.spawn(async (cx) => {
      await this.loadHistory(cx);
      if (this.activeMachine !== name) return;
      const first = this.preferredSession();
      if (first && !this.selectedKey) this.selectSession(first, cx);
      else if (!this.selectedKey) this.newSession(null, cx);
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
    this.agentFilter = id;
    if (id) this.activeAgent = id;
    const next = this.preferredSession();
    if (next) return this.selectSession(next, cx);
    this.clearSelection();
    this.changed();
  }

  filterSidebar(text) {
    this.query = text;
    this.resetSidebarScroll();
    if (!this.query.trim() && !this.selectedKey) {
      const row = this.preferredSession();
      if (row) this.selectSession(row, this.viewCx);
    }
    this.changed();
  }

  keyOf(session) {
    if (session.draft) return session.id;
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
    if (!session.draft && this.sessionLabels[key]?.unread) this.updateLabel(key, { unread:false, readAt:Date.now() });
    if (this.selectedKey === key) {
      if (this.narrow) { this.sidebarCollapsed = true; this.changed(); }
      return;
    }
    if (this.selectedKey) {
      this.scrollMemory = { ...this.scrollMemory, [this.selectedKey]: { sticky: this.timeline.sticky, top: this.timeline.top } };
      if (this.ws && !this.selected?.draft) this.request("session.close", { key: this.selectedKey }).catch(() => {});
      // From here on the summary says whether something waits there.
      const { [this.selectedKey]: _asks, ...asks } = this.asksByKey;
      this.asksByKey = asks;
    }
    this.closeImage(false);
    this.answerMenu = this.projectMenu = null;
    this.selectedText = null;
    this.stopArmedAt = 0;
    this.visibleMedia = new Set();
    const previousViewport = this.timeline.viewPt;
    this.timeline.detach();
    releaseEditors(this, true);
    if (this.selectedKey && !this.selected?.draft) {
      this.timeline.savedLimit = this.timelineLimit;
      this.timeline.savedBase = this.previewBase[this.selectedKey];
      this.timelineCache.set(this.selectedKey, this.timeline);
    }
    this.timeline = this.timelineCache.get(key) || new Timeline('cip-timeline', uiScale);
    if (!this.timeline.viewPt) this.timeline.viewPt = previousViewport;
    this.timelineCache.delete(key);
    if (this.timelineCache.size > 8) this.timelineCache.delete(this.timelineCache.keys().next().value);
    const seq = ++this.previewSeq;
    this.selected = session;
    this.queueMenu = this.sessionMenuKey = this.renameKey = null;
    this.selectedKey = key;
    this.activeAgent = session.provider;
    this.workspaceMenu = this.agentMenu = false;
    this.modelSearch.set_value('');
    this.modelPending = null;
    if (!session.draft) {
      this.lastSelection[`${this.activeMachine}:${session.provider}`] = key;
      if (this.ws) this.request("pref.set", { key: "lastSession", value: key }).catch(() => {});
    }
    this.fullToolOutputs = {};
    this.permConfirm = null;
    this.toolsOpen = this.modelListOpen = this.rejectMenuOpen = false;
    this.toolsPage = null;
    const cached = this.previewCache.get(key);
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
    this.timelineLimit = this.timeline.savedLimit || 30;
    this.hoverItem = null;
    this.copied = null;
    this.previewLoading = !cached;
    this.newWhileAway = false;
    this.usage = null;
    this.moreShown = {};
    this.errorDetail = false;
    this.fileMenu = null;
    this.commandMenu = null;
    this.fileSeq = 0;
    this.progress = null;
    this.pageMore = true;
    this.pageBusy = false;
    this.pageFailed = false;
    this.gallery = false;
    this.galleryOpen = true;
    this.progressOpen = false;
    this.stopArmedAt = 0;
    this.escHint = "";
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
    // What was here last time shows at once; the Runtime's answers then correct it.
    this.setBase(key, this.timeline.savedBase || (cached ? cached.items : []));
    this.timeline.savedBase = null;
    this.bridgeState(key);
    this.prefetchMath(this.viewCx);
    if (session.draft) {
      this.previewLoading = this.pageMore = false;
      this.modelId = session.model ?? null;
      this.thinking = session.thinking ?? null;
      this.permission = session.permission ?? null;
    } else this.openState(key);
    this.loadModels();
    this.changed();
    this.focusComposer();

    const typed = this.draftSeq[key];
    this.request("draft.get", { key })
      .then((out) => {
        // Typing since the switch wins over what was stored.
        if (seq !== this.previewSeq || this.draftSeq[key] !== typed || this.dirtyDrafts.has(key)) return;
        const text = typeof out?.text === "string" ? out.text : "";
        if (text === (this.drafts[key] ?? "")) return;
        this.drafts[key] = text;
        this.settingDraft = true;
        this.composer.set_value(text);
        this.settingDraft = false;
        this.changed();
      })
      .catch(() => {});
    if (!session.draft) this.loadPreview(session, cached?.rev);
  }

  /** Reads the selected session's history (again); older pages already loaded stay. */
  loadPreview(session, known) {
    const key = this.keyOf(session);
    const seq = this.previewSeq;
    if (session.fresh) {
      this.previewLoading = false;
      this.pageMore = false;
      this.changed();
      return;
    }
    const show = (preview) => {
      // null: what's on screen is current, so there is nothing to redraw.
      if (seq !== this.previewSeq || !preview) return null;
      this.setBase(key, joinPages(this.previewBase[key] ?? [], preview.items));
      this.previewLoading = false;
      this.prefetchMath(this.viewCx);
      this.changed();
      return preview;
    };
    this.readPreview(session, known)
      .then(show)
      // Shown from the Runtime's memory: now check it against the remote file.
      .then((preview) => (preview?.stale ? this.readPreview(session, preview.rev).then(show) : null))
      .catch((error) => {
        if (seq !== this.previewSeq) return;
        this.previewLoading = false;
        if (this.ws) this.error = messageOf(error); // a broken link has its own line
        this.changed();
      });
  }

  focusComposer() {
    try {
      this.composer.focus();
    } catch {}
  }

  newSession(projectKey, cx) {
    if (!this.ws) return;
    const project = this.projects.find(p => p.workspaceId === (projectKey || this.selected?.workspaceId));
    if (project?.available === false) { this.projectError = '文件夹不可用，请重新选择目录'; this.changed(); return; }
    const row = project ? { workspaceId:project.workspaceId, projectName:project.name } : projectKey ? this.sessions.find(s => s.workspaceId === projectKey || s.projectKey === projectKey) : this.selected;
    if (projectKey && !row?.workspaceId) {
      this.error = '项目没有可用的工作目录，请重新选择';
      this.changed();
      return;
    }
    const machine = this.activeMachine;
    const workspaceId = row?.workspaceId;
    const id = `draft:${machine}:${workspaceId || 'unassigned'}`;
    let draft = this.blankSessions.get(id);
    if (!draft) {
      draft = { id, machine, workspaceId, projectId:project?.id, provider: this.workspaceAgents.get(workspaceId) || 'codex',
        title: '新会话', projectName: workspaceId ? row.projectName : '', cwd: workspaceId ? row.cwd : undefined, fresh: true, draft: true };
      this.blankSessions.set(id, draft);
      this.restoreWorkspaceAgent(draft);
    }
    this.agentFilter = null;
    this.archivedOnly = false;
    this.selectSession(draft, cx);
    this.focusComposer();
  }

  restoreWorkspaceAgent(draft) {
    const id = draft.workspaceId;
    if (!id || this.workspaceAgents.has(id)) return;
    draft.preference = this.request('workspace.agent', { workspaceId: id }).then(out => {
      if (draft.workspaceId !== id || draft.explicit || !AGENTS.some(([p]) => p === out.provider)) return;
      this.workspaceAgents.set(id, out.provider);
      if (draft.provider === out.provider) return;
      draft.provider = out.provider;
      if (this.selected === draft) {
        this.activeAgent = draft.provider;
        this.models = [];
        this.loadModels();
        this.changed();
      }
    }).catch(() => {});
  }

  chooseAgent(provider) {
    const draft = this.selected;
    if (!draft?.draft || draft.creating || draft.created) return;
    this.agentMenu = false;
    draft.explicit = true;
    if (provider !== draft.provider) {
      draft.provider = this.activeAgent = provider;
      this.modelId = draft.model = this.thinking = draft.thinking = this.permission = draft.permission = null;
      this.models = [];
      this.permConfirm = this.commandMenu = this.fileMenu = null;
      this.loadModels();
    }
    if (draft.workspaceId) this.rememberAgent(draft);
    this.changed();
  }

  rememberAgent(draft) {
    const { workspaceId, provider } = draft;
    this.workspaceAgents.set(workspaceId, provider);
    this.request('workspace.agent', { workspaceId, provider }).catch(() => {});
  }

  async pickWorkspace() {
    const draft = this.selected;
    if (!draft?.draft || draft.machine !== 'local') return false;
    const cwd = await this.pickDirectory();
    if (!cwd || this.selected !== draft) return false;
    const { workspaceId } = await this.request('workspace.identify', { machine: draft.machine, cwd });
    if (this.selected !== draft) return false;
    return this.changeWorkspace({ cwd, workspaceId, projectName: cwd.split(/[\\/]/).filter(Boolean).pop() || cwd });
  }

  pickDirectory() {
    return pickFolder({ prompt: '选择工作目录' });
  }

  async changeWorkspace(row) {
    const draft = this.selected;
    if (!draft?.draft || draft.creating || draft.created || !row.workspaceId) return false;
    this.workspaceMenu = false;
    const keep = !draft.workspaceId && draft.explicit;
    if (draft.workspaceId !== row.workspaceId) {
      const source = draft.id;
      const target = `draft:${draft.machine}:${row.workspaceId}`;
      const attempt = draft.moving = {};
      let saved;
      try {
        saved = await this.request('draft.get', { key: target });
      } catch (error) {
        if (this.selected === draft && draft.moving === attempt) { this.error = messageOf(error); this.changed(); }
        return false;
      } finally {
        if (draft.moving === attempt) draft.moving = null;
      }
      if (this.selected !== draft || draft.id !== source || draft.creating || draft.moving) return false;
      const other = this.blankSessions.get(target);
      if (saved?.text || other?.creating || other?.created || this.drafts[target] || this.attachmentDrafts[target]?.length) {
        this.error = '目标工作区已有草稿，请从该项目的新会话入口继续';
        this.changed();
        return false;
      }
      // Moving the composer must also move its lookup key and invalidate the old draft.get.
      this.previewSeq++;
      this.blankSessions.delete(source);
      draft.id = this.selectedKey = target;
      this.blankSessions.set(target, draft);
      this.draftBook.setText(source, '');
      this.draftBook.setAttachments(source, []);
      this.saveDraft(source, '', this.draftBook.nextSeq(source));
      this.draftBook.setText(target, this.composer.value());
      this.draftBook.setAttachments(target, this.attachments);
      this.saveDraft(target, this.composer.value(), this.draftBook.nextSeq(target));
      this.error = null;
      Object.assign(draft, { workspaceId: row.workspaceId, projectName: row.projectName, cwd: row.cwd, projectId:this.projects.find(p => p.workspaceId === row.workspaceId)?.id });
      if (keep) this.rememberAgent(draft);
      else {
        draft.explicit = false;
        draft.provider = this.activeAgent = this.workspaceAgents.get(row.workspaceId) || 'codex';
        this.modelId = draft.model = this.thinking = draft.thinking = this.permission = draft.permission = null;
        this.permConfirm = null;
        this.models = [];
        this.loadModels();
        this.restoreWorkspaceAgent(draft);
      }
    }
    this.changed();
    return true;
  }

  async sendFirst(draft, cx) {
    if (draft.picking || draft.moving) return;
    if (!draft.workspaceId && draft.machine === 'local') {
      draft.picking = true;
      try { if (!await this.pickWorkspace()) return; }
      catch (err) { if (this.selected === draft) this.error = messageOf(err); this.changed(); return; }
      finally { draft.picking = false; }
    }
    if (this.selected !== draft) return;
    const text = this.composer.value().trim();
    const attachments = [...this.attachments];
    if (!text && !attachments.length) return;
    const key = draft.id;
    const message = { text, attachments };
    this.setComposer('');
    this.attachments = [];
    this.draftBook.setText(key, '');
    this.draftBook.nextSeq(key);
    this.draftBook.setAttachments(key, []);
    if (draft.creating) { draft.creating.push(message); this.changed(); return; }
    const pending = draft.creating = [message];
    this.live = { ...this.live, [key]: 'connecting' };
    this.error = null;
    this.changed();
    try {
      await draft.preference;
      const { machine, provider, workspaceId, cwd, projectName } = draft;
      const out = draft.created ??= await this.request('session.new', { machine, provider, workspaceId, cwd, projectId:draft.projectId });
      const session = { id: out.id, machine, provider, workspaceId: out.workspaceId || workspaceId, cwd: out.cwd,
        projectName: projectName || out.cwd?.split(/[\\/]/).pop(), fresh: true, updatedAt: Date.now(), title: '新会话' };
      for (const [op2, payload] of [['set_model', draft.model && { modelId: draft.model }], ['set_thinking', draft.thinking && { level: draft.thinking }], ['set_permission_mode', draft.permission && { mode: draft.permission }]]) {
        if (payload) await this.request('session.control', { machine, provider, sessionId: out.id, op2, payload });
      }
      if (this.activeMachine === machine) this.sessions = [session, ...this.sessions.filter(s => this.keyOf(s) !== this.keyOf(session))];
      const realKey = this.keyOf(session);
      this.blankSessions.delete(key);
      this.draftBook.setText(realKey, this.draftBook.text(key));
      this.draftBook.setAttachments(realKey, this.draftBook.attachmentsFor(key));
      this.saveDraft(realKey, this.draftBook.text(realKey), this.draftBook.nextSeq(realKey));
      this.draftBook.setText(key, '');
      this.draftBook.setAttachments(key, []);
      this.saveDraft(key, '', this.draftBook.nextSeq(key));
      if (this.selected === draft) this.selectSession(session, cx);
      for (const m of pending) this.dispatch(session, m.text, m.attachments);
    } catch (error) {
      this.putBack(key, pending.map(m => m.text).join('\n\n'), pending.flatMap(m => m.attachments));
      if (this.selected === draft) this.error = messageOf(error);
    } finally {
      draft.creating = null;
      this.live = { ...this.live, [key]: 'idle' };
      this.changed();
    }
  }

  onComposerChange() {
    if (this.settingDraft || !this.selectedKey) return;
    const key = this.selectedKey;
    const text = this.composer.value();
    this.drafts[key] = text;
    this.dirtyDrafts.add(key);
    const seq = (this.draftSeq[key] ?? 0) + 1;
    this.draftSeq[key] = seq;
    const cx = this.viewCx;
    cx.timer.after(350, () => {
      if (this.draftSeq[key] !== seq) return;
      this.saveDraft(key, text, seq);
    });
  }

  saveDraft(key, text, seq) {
    this.dirtyDrafts.add(key);
    this.request("draft.set", { key, text }).then(() => {
      if (this.draftSeq[key] === seq) this.dirtyDrafts.delete(key);
    }).catch(() => {}); // keep the in-memory version authoritative until saved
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
    if (!this.selected || this.selected.draft || !this.ws) return;
    const session = this.selected;
    const key = this.selectedKey;
    cx.spawn(async (cx) => {
      try {
        await this.request("session.connect", { machine: session.machine || this.activeMachine, provider: session.provider, sessionId: session.id });
        if (key !== this.selectedKey) return;
        this.error = null;
      } catch (error) {
        if (key !== this.selectedKey) return;
        this.error = messageOf(error);
      }
      this.changed();
    });
  }

  setOutbox(key, change) {
    const next = change(this.outbox[key] ?? []);
    const { [key]: _old, ...others } = this.outbox;
    this.outbox = next.length ? { ...others, [key]: next } : others;
    if (this.selectedKey === key) this.syncItems();
  }

  /**
   * Shows a message at once and hands it to the Runtime. If that fails its bubble
   * stays, with "retry" and "put back": the composer may hold something new by then.
   */
  dispatch(session, text, attachments) {
    const key = this.keyOf(session);
    if (session.fresh && !this.firstPrompts[key] && text.trim()) {
      this.firstPrompts = { ...this.firstPrompts, [key]: text.trim().split(/\r?\n/)[0].slice(0, 80) };
    }
    const id = `c-${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    this.pendingSends[id] = { text, attachments };
    if (attachments.length) {
      this.sentMedia.set(`${key}:${id}`, [...attachments]);
      if (this.sentMedia.size > 100) this.sentMedia.delete(this.sentMedia.keys().next().value);
    }
    this.setOutbox(key, (list) => [...list, { id, clientId: id, kind: "user", text, images: attachments.length, time: Date.now(), pending: true }]);
    if (this.selectedKey === key) this.timeline.toBottom();
    if (this.selectedKey === key) this.error = null;
    this.changed();
    this.viewCx.spawn(async () => {
      try {
        await this.request("session.send", {
          machine: session.machine || this.activeMachine,
          provider: session.provider,
          sessionId: session.id,
          text,
          attachments: attachments.map((path) => ({ path })),
          clientId: id,
        });
        delete this.pendingSends[id];
        // The Runtime's own copy (a message, or a queue entry) came before this answer.
        this.setOutbox(key, (list) => list.filter((entry) => entry.id !== id));
      } catch (error) {
        this.setOutbox(key, (list) => list.map((entry) => (entry.id === id ? { ...entry, pending: false, failed: true } : entry)));
        if (this.selectedKey === key) this.error = messageOf(error);
      }
      this.changed();
    });
  }

  retryText(text, cx) {
    if (this.selected && this.ws) this.dispatch(this.selected, String(text ?? ""), []);
  }

  queueAction(action, id, text, cx) {
    if (!this.selectedKey || !this.ws) return Promise.resolve(null);
    const extra = { key: this.selectedKey, action, queueId: id };
    if (text !== undefined) extra.text = text;
    return this.request("session.queue", extra).catch((error) => {
      if (this.selectedKey !== extra.key) return null;
      this.error = messageOf(error);
      this.changed();
      return null;
    });
  }

  beginQueueEdit(entry) {
    const key = this.selectedKey;
    if (this.queueEdits.has(key)) return;
    const input = TextareaState.new({ placeholder: "编辑排队消息…" });
    input.set_auto_grow(1, 5);
    input.set_value(entry.text);
    this.queueEdits.set(key, { id: entry.id, original: entry.text, input, saving: false });
    this.changed();
    this.viewCx.timer.after(20, () => { if (this.selectedKey === key && this.queueEdits.get(key)?.input === input) input.focus(); });
  }

  rescueQueued(key, edit) {
    this.queueEdits.delete(key);
    const text = edit.input.value();
    if (text === edit.original || !text.trim()) return;
    this.putBack(key, text, []);
    if (this.selectedKey === key) this.error = "该消息已离开队列，修改已放回输入框";
  }

  async finishQueueEdit(save) {
    const key = this.selectedKey;
    const edit = this.queueEdits.get(key);
    if (!edit || edit.saving) return;
    if (save) {
      edit.saving = true;
      this.changed();
      const submitted = edit.input.value();
      const out = await this.queueAction("update", edit.id, submitted, this.viewCx);
      edit.saving = false;
      if (out?.updated && edit.input.value() !== submitted) {
        edit.original = submitted;
        if (!this.stateByKey[key]?.queue?.some(e => e.id === edit.id)) this.rescueQueued(key, edit);
        this.changed();
        return;
      }
      if (!out && this.stateByKey[key]?.queue?.some(e => e.id === edit.id)) { this.changed(); return; }
      if (!out?.updated) this.rescueQueued(key, edit);
    }
    this.queueEdits.delete(key);
    this.changed();
  }

  /** Takes a message out of the queue and into the composer, unless it has been sent by then. */
  editQueued(id, cx) {
    const key = this.selectedKey;
    this.queueAction("remove", id, undefined, cx).then((out) => {
      if (!out?.removed) return;
      this.putBack(key, out.removed.text, (out.removed.attachments ?? []).map((item) => item.path).filter(Boolean));
      if (this.selectedKey === key) this.focusComposer();
      this.changed();
    });
  }

  /** Puts a message in front of whatever its session's composer holds now. */
  putBack(key, text, attachments) {
    const selected = this.selectedKey === key;
    const draft = String((selected ? this.composer.value() : this.drafts[key]) ?? "");
    const next = [String(text ?? ""), draft].filter((part) => part.trim()).join("\n\n");
    this.draftBook.setText(key, next);
    this.draftBook.nextSeq(key);
    this.draftBook.setAttachments(key, [...new Set([...attachments, ...this.draftBook.attachmentsFor(key)])]);
    this.saveDraft(key, next, this.draftSeq[key]);
    if (!selected) return;
    this.setComposer(next);
    this.attachments = this.draftBook.attachmentsFor(key);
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
      const items = commandsFor(this.activeAgent, slash[1]).filter(item => !this.selected?.draft || item.action !== 'goal');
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

  /** Images are attached. Agents take no other files, but one on this computer can be named in the text. */
  addDroppedFiles(paths, cx) {
    const key = this.selectedKey;
    if (!key || !Array.isArray(paths) || !paths.length) return;
    const images = paths.filter((path) => IMAGE.test(path));
    const others = paths.filter((path) => !IMAGE.test(path));
    if (images.length) {
      this.attachments = [...(this.attachments || []), ...images];
      this.draftBook.setAttachments(key, this.attachments);
    }
    if (others.length) {
      const machine = this.selected.machine || this.activeMachine;
      if (machine === "local") {
        const text = String(this.composer.value() ?? "");
        this.composer.set_value(text + (text && !/\s$/.test(text) ? " " : "") + others.map((path) => `\`${path}\``).join(" ") + " ");
        this.onComposerChange();
      } else {
        this.error = `只有图片能附加到 ${machine} 的对话。其他文件请先放到那台机器上，再写出它的路径`;
      }
    }
    this.focusComposer();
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

  /** What an approval is about, so far as the agent said. Without any of it nobody can judge the request. */
  hasAskDetails(ask) {
    return Boolean(ask.command || ask.cwd || ask.changes?.length || ask.permissions?.length);
  }

  /**
   * Enter in the empty composer. Questions go on to the next one or are submitted;
   * an approval only gets the keyboard, so the Enter that was meant for a message
   * can't approve anything.
   */
  askEnter(cx) {
    const ask = this.ask;
    if (!ask) return;
    if (!ask.questions?.length) {
      this.askFocus.focus();
      this.askFocusedAt = Date.now();
      this.changed();
      return;
    }
    if (Date.now() - (this.askShownAt || 0) < 500) return;
    if (this.askIndex === ask.questions.length - 1) this.askSubmit(cx);
    else this.askNavigate(1, cx);
  }

  /** Enter on the card itself: the one-time approval. Not while held, not in the card's first 500 ms, not blindly. */
  askKey(event, cx) {
    if (!isActivationKey(event) || event.key === " " || event.key === "space") return;
    const ask = this.ask;
    if (!ask || !this.askFocus.is_focused()) return;
    // A double press in the composer is one press too many, not an approval.
    if (Date.now() - Math.max(this.askShownAt || 0, this.askFocusedAt || 0) < 500) return;
    cx.stop_propagation();
    if (ask.questions?.length) this.askEnter(cx);
    else if (ask.choices?.length) {
      const allow = ask.choices.find((choice) => choice.kind === "allow");
      if (allow && (ask.kind !== "permission" || this.hasAskDetails(ask))) this.answerAsk({ choice: allow.id }, cx);
    } else if (ask.kind === "confirm") this.answerAsk({ confirmed: true }, cx);
  }

  /** Esc on the card: says no to an approval; half-filled answers are only left, not thrown away. */
  askDeny(cx) {
    const ask = this.ask;
    if (!ask || this.askBusy) return;
    if (!ask.choices?.length && ask.kind !== "confirm") {
      this.focusComposer();
      return;
    }
    const deny = this.denyChoice(ask);
    this.answerAsk(deny ? { choice: deny.id } : { cancelled: true }, cx);
  }

  /** Enter in the card's text box. */
  askSubmitInput() {
    const ask = this.ask;
    if (!ask) return;
    if (ask.questions?.length) this.askEnter(this.viewCx);
    else if (!ask.choices?.length && !ask.options?.length && ask.kind !== "confirm") this.answerAsk({ value: this.askInput.value() }, this.viewCx);
  }

  toggleSidebar(cx) {
    this.sidebarCollapsed = !this.sidebarCollapsed;
    if (!this.narrow) this.sidebarWideCollapsed = this.sidebarCollapsed;
    this.changed();
  }

  handleEscape(cx) {
    if (this.imageViewer) { this.closeImage(); return; }
    if (this.answerMenu || this.machineMenuOpen || this.rejectMenuOpen) {
      this.answerMenu = null;
      this.machineMenuOpen = this.rejectMenuOpen = false;
      this.changed();
      return;
    }
    if (this.projectMenu) { this.projectMenu = null; this.changed(); return; }
    if (this.filterMenu || this.workspaceMenu || this.agentMenu || this.permMenuOpen) {
      this.filterMenu = this.workspaceMenu = this.agentMenu = this.permMenuOpen = false;
      this.changed();
      return;
    }
    if (this.queueMenu || this.toolsOpen || this.moreMenuOpen) {
      this.queueMenu = this.toolsPage = null;
      this.toolsOpen = this.moreMenuOpen = false;
      this.changed();
      return;
    }
    if (this.renameKey || this.sessionMenuKey) {
      this.renameKey = this.sessionMenuKey = null;
      this.changed();
      return;
    }
    if (this.modelMenuOpen) {
      this.modelMenuOpen = false;
      this.modelListOpen = false;
      this.modelSearch.set_value('');
      this.changed();
      return;
    }
    if (this.queueEdits.has(this.selectedKey)) {
      this.finishQueueEdit(false);
      return;
    }
    if (this.searchOpen) {
      this.closeTimelineSearch(cx);
      return;
    }
    if (this.sidebarSearch) { this.toggleSearch(false); return; }
    if (this.selectedText) { this.selectedText = null; this.changed(); return; }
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
    if (this.narrow && !this.sidebarCollapsed) {
      this.toggleSidebar(cx);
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
    if (this.menuItems().length) return 'cih-suggest';
    return this.composer.value() ? "cih-composer" : "cih-empty";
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

  send(cx) {
    if (!this.selected || !this.ws) return;
    const text = this.composer.value().trim();
    const attachments = [...(this.attachments || [])];
    if (!text && !attachments.length) return;
    if (this.selected.draft) {
      const draft = this.selected;
      if (draft.moving) return;
      this.viewCx.spawn(() => this.sendFirst(draft, this.viewCx));
      return;
    }
    const key = this.selectedKey;
    this.draftBook.setText(key, "");
    this.draftBook.nextSeq(key);
    this.draftBook.setAttachments(key, []);
    this.setComposer("");
    this.attachments = [];
    this.saveDraft(key, "", this.draftSeq[key]);
    this.dispatch(this.selected, text, attachments);
    this.focusComposer();
  }

  /** What a bubble that wasn't sent held. Its files are only known where it was written. */
  takeFailed(item) {
    const payload = this.pendingSends[item.id] ?? { text: String(item.text ?? ""), attachments: [] };
    delete this.pendingSends[item.id];
    this.setOutbox(this.selectedKey, (list) => list.filter((entry) => entry.id !== item.id));
    this.dismissedFailed = new Set(this.dismissedFailed).add(item.id);
    return payload;
  }

  retryItem(item, cx) {
    if (!this.selected || !this.ws) return;
    const { text, attachments } = this.takeFailed(item);
    if (item.images > attachments.length) {
      this.putBack(this.selectedKey, text, attachments);
      this.error = "图片没有保留下来，请重新添加";
      this.changed();
      return;
    }
    this.dispatch(this.selected, text, attachments);
  }

  restoreItem(item, cx) {
    if (!this.selectedKey) return;
    const { text, attachments } = this.takeFailed(item);
    this.putBack(this.selectedKey, text, attachments);
    this.error = null;
    this.focusComposer();
    this.changed();
  }

  loadToolOutput(item, cx) {
    if (!this.selected || !this.ws) return;
    const navigation = this.previewSeq;
    const session = this.selected;
    const id = String(item.id);
    this.request("tool.output", {
      machine: session.machine || this.activeMachine,
      provider: session.provider,
      sessionId: session.id,
      itemId: id,
    })
      .then((out) => {
        if (navigation !== this.previewSeq) return;
        this.fullToolOutputs = { ...this.fullToolOutputs, [id]: String(out?.output ?? "") };
        this.changed();
      })
      .catch((error) => {
        if (navigation !== this.previewSeq) return;
        this.error = messageOf(error);
        this.changed();
      });
  }

  stopSelected(cx) {
    const key = this.selectedKey;
    const turnId = this.stateByKey[key]?.turn?.id;
    if (!this.selected || !this.ws || this.stopping.has(key)) return;
    this.stopping.add(key);
    this.changed();
    const session = this.selected;
    cx.spawn(async (cx) => {
      try {
        await this.request("session.interrupt", {
          turnId,
          machine: session.machine || this.activeMachine,
          provider: session.provider,
          sessionId: session.id,
        });
      } catch (error) {
        if (this.selectedKey === key) this.error = messageOf(error);
      }
      this.stopping.delete(key);
      this.changed();
    });
  }

  pickAttachments(cx) {
    if (!this.selected) return;
    const key = this.selectedKey;
    cx.spawn(async (cx) => {
      try {
        const paths = await pickFiles({ prompt: "选择图片附件", multiple: true });
        if (this.selectedKey === key) this.addDroppedFiles(paths, cx);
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
    const token = JSON.stringify([key, String(ask.id)]);
    if (this.pendingAnswers.has(token)) return;
    this.pendingAnswers.add(token);
    this.answerDrafts.set(token, { index: this.askIndex, answers: this.askAnswers, custom: { ...this.askCustom }, input: this.askInput.value() });
    if (this.answerDrafts.size > 32) this.answerDrafts.delete(this.answerDrafts.keys().next().value);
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
        this.answerDrafts.delete(token);
        const list = this.asksByKey[key] || [];
        this.asksByKey = { ...this.asksByKey, [key]: list.filter((a) => String(a.id) !== String(ask.id)) };
      } catch (error) {
        if (this.selectedKey === key && this.askSeenId === String(ask.id)) this.error = messageOf(error);
      }
      this.pendingAnswers.delete(token);
      if (this.selectedKey === key) {
        if (this.askSeenId === String(ask.id)) this.askBusy = false;
        if (!this.ask) this.focusComposer();
      }
      this.changed();
    });
  }

  confirmFullAccess(cx) {
    if (!this.permConfirm || this.permConfirm !== this.selectedKey) return;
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
    return (ask?.choices ?? []).find((choice) => choice.kind === "deny") ?? null;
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

  /** What the Runtime knows about models. It doesn't start an agent; later news come as models.changed. */
  loadModels(refresh = false) {
    if (!this.selected || !this.ws) return;
    const session = this.selected;
    const key = this.selectedKey;
    const request = this.modelRequest = (this.modelRequest || 0) + 1;
    this.modelsLoading = true;
    this.modelsError = null;
    this.request("models.list", { machine: session.machine || this.activeMachine, provider: session.provider, discover: session.provider !== 'cursor', refresh })
      .then((out) => {
        if (this.selectedKey === key && request === this.modelRequest) this.models = out?.models || [];
      })
      .catch((error) => {
        if (this.selectedKey === key && request === this.modelRequest) this.modelsError = messageOf(error);
      })
      .finally(() => {
        if (request !== this.modelRequest) return;
        this.modelsLoading = false;
        this.changed();
      });
  }

  setControl(op2, payload, cx) {
    if (!this.selected || !this.ws) return;
    const session = this.selected;
    const key = this.selectedKey;
    const selecting = op2 === 'set_model' || op2 === 'set_thinking';
    if (selecting && this.modelPending) return;
    const pending = selecting ? {} : null;
    if (selecting) { this.modelPending = pending; this.changed(); }
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        const out = session.draft ? null : await this.request("session.control", {
          machine: session.machine || this.activeMachine,
          provider: session.provider,
          sessionId: session.id,
          op2,
          payload,
        });
        if (this.selectedKey !== key || (selecting && this.modelPending !== pending)) return;
        if (op2 === "set_model") {
          this.modelId = payload.modelId;
          this.modelListOpen = false;
          const model = this.models.find(entry => entry.id === this.modelId);
          if (!model?.reasoning?.includes(this.thinking)) this.thinking = model?.defaultReasoning ?? null;
        }
        else if (op2 === "set_thinking") this.thinking = payload.level;
        else if (op2 === "set_permission_mode") this.permission = payload.mode;
        if (session.draft) Object.assign(session, { model: this.modelId, thinking: this.thinking, permission: this.permission });
        if (op2 === "goal") this.goal = out?.goal ?? null;
        if (op2 !== "set_model" && op2 !== "set_thinking") this.modelMenuOpen = false;
        this.thinkMenuOpen = false;
        this.permMenuOpen = false;
      } catch (error) {
        if (this.selectedKey !== key || (selecting && this.modelPending !== pending)) return;
        this.error = messageOf(error);
      } finally {
        if (selecting && this.modelPending === pending) this.modelPending = null;
      }
      this.changed();
    });
  }

  cycleThinking(cx) {
    const model = this.models.find((item) => item.id === this.modelId);
    const levels = model && Array.isArray(model.reasoning) && model.reasoning.length ? model.reasoning : [];
    if (!levels.length) return;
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
    if (this.selected?.draft) return;
    this.goalOpen = !this.goalOpen;
    if (this.goalOpen && this.selected && this.ws) {
      const session = this.selected;
      const key = this.selectedKey;
      this.request("session.control", {
        machine: session.machine || this.activeMachine,
        provider: session.provider,
        sessionId: session.id,
        op2: "goal",
        payload: { action: "get", objective: "" },
      })
        .then((out) => {
          if (this.selectedKey !== key) return;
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

  sessionTitle(session) {
    const key = this.keyOf(session);
    return this.sessionLabels[key]?.title || (session.fresh && this.firstPrompts[key]) || session.title || "新对话";
  }

  isPinned(session) {
    return this.sessionLabels[this.keyOf(session)]?.pinned ?? Boolean(session.pinned);
  }

  canArchive(session) {
    const key = this.keyOf(session), state = this.stateByKey[key], summary = this.summaries[key];
    return !session.draft && !this.askFor(key) && !summary?.asks && !state?.queue?.length && !this.outbox[key]?.length &&
      ![summary?.phase, state?.phase, this.live[key]].some(phase => ['starting','connecting','working','waiting'].includes(phase));
  }

  isUnread(session) {
    const key = this.keyOf(session), label = this.sessionLabels[key], summary = this.summaries[key];
    return Boolean(label?.unread || (summary?.unread && (!label?.readAt || summary.updatedAt > label.readAt)));
  }

  toggleUnread(session) {
    this.sessionMenuKey = null;
    this.updateLabel(this.keyOf(session), { unread: !this.isUnread(session), readAt:Date.now() });
  }

  async toggleArchive(session) {
    const key = this.keyOf(session);
    const archived = !this.sessionLabels[key]?.archived;
    this.sessionMenuKey = null;
    if (archived && !this.canArchive(session)) { this.changed(); return; }
    await this.updateLabel(key, { archived });
    if (this.selectedKey !== key || this.filteredSessions().some(s => this.keyOf(s) === key)) return;
    const next = this.filteredSessions()[0];
    if (next) this.selectSession(next, this.viewCx);
    else { this.clearSelection(); this.changed(); }
  }

  beginProjectRename(group) {
    this.headerRename = false;
    this.projectMenu = null;
    this.renameKey = group.labelKey;
    this.renameInput.set_value(group.name);
    this.changed();
    this.viewCx.timer.after(20, () => { if (this.renameKey === group.labelKey) this.renameInput.focus(); });
  }

  beginRename(session) {
    this.headerRename = false;
    this.sessionMenuKey = null;
    this.moreMenuOpen = false;
    this.renameKey = this.keyOf(session);
    this.renameInput.set_value(this.sessionTitle(session));
    this.changed();
    this.viewCx.timer.after(20, () => { if (this.renameKey) this.renameInput.focus(); });
  }

  finishRename() {
    const key = this.renameKey;
    const title = this.renameInput.value().trim();
    if (!key || !title) return;
    this.renameKey = null;
    if (key.startsWith('project:')) {
      this.editProject('update', key.slice(8), { name:title });
      return;
    }
    this.updateLabel(key, { title });
  }

  togglePinned(session) {
    this.sessionMenuKey = null;
    this.moreMenuOpen = false;
    this.updateLabel(this.keyOf(session), { pinned: !this.isPinned(session) });
  }

  updateLabel(key, change) {
    const machine = this.activeMachine;
    const previous = this.sessionLabels;
    const value = { ...previous, [key]: { ...previous[key], ...change } };
    this.sessionLabels = value;
    this.savingLabels = value;
    this.changed();
    return this.request("session.label", { machine, key, ...change }).then(out => {
      if (this.sessionLabels[key] !== value[key] || !out?.label) return;
      this.sessionLabels = { ...this.sessionLabels, [key]: out.label };
      this.changed();
    }).catch(error => {
      if (this.sessionLabels[key] !== value[key]) return;
      this.sessionLabels = { ...this.sessionLabels, [key]:previous[key] };
      this.error = messageOf(error);
      this.changed();
    }).finally(() => { if (this.savingLabels === value) this.savingLabels = null; });
  }

  filteredSessions() {
    const q = this.query.trim().toLowerCase();
    return this.sessions.filter((session) => {
      if (Boolean(this.sessionLabels[this.keyOf(session)]?.archived && this.canArchive(session)) !== this.archivedOnly) return false;
      if (this.agentFilter && session.provider !== this.agentFilter) return false;
      if (!q) return true;
      return [this.sessionTitle(session), session.projectName, this.projectLabel(session)?.title, session.parentLabel].some(s => String(s || '').toLowerCase().includes(q));
    });
  }

  toggleSearch(open = !this.sidebarSearch) {
    this.sidebarSearch = open;
    if (open) {
      this.sidebarCollapsed = false;
      this.viewCx.timer.after(20, () => this.search.focus());
    } else {
      this.search.set_value('');
      this.filterSidebar('');
      this.focusComposer();
    }
    this.changed();
  }

  projectLabel(session) {
    if ((session.machine || this.activeMachine) !== 'local') return;
    const project = this.projectIndex?.get(session.workspaceId);
    return project && { title: project.name };
  }

  applyProjects(projects) {
    this.projects = projects || [];
    this.projectIndex = new Map(this.projects.map(p => [p.workspaceId, p]));
    this.collapsed = new Set(this.projects.filter(p => p.collapsed).map(p => p.id));
    for (const draft of this.blankSessions.values()) {
      if (draft.machine !== 'local') continue;
      const project = this.projectIndex.get(draft.workspaceId);
      if (project) { draft.projectId = project.id; draft.projectName = project.name; }
      else if (draft.projectId) {
        draft.projectId = undefined;
        draft.projectName = draft.cwd?.split(/[\\/]/).filter(Boolean).pop() || this.sessions.find(s => s.workspaceId === draft.workspaceId)?.projectName || '';
        if (!draft.cwd && !draft.projectName) draft.workspaceId = undefined;
      }
    }
  }

  async editProject(action, projectId, fields = {}) {
    this.projectMenu = null;
    if (this.activeMachine !== 'local' || !this.ws) return;
    try {
      if (action === 'add' || action === 'rebind') {
        const cwd = await this.pickDirectory();
        if (!cwd || this.activeMachine !== 'local') return;
        fields = { cwd };
        if (action === 'rebind') action = 'update';
      }
      const op = `project.${action}`;
      const revision = ++this.projectRevision;
      const out = await this.request(op, { machine:'local', projectId, ...fields });
      if (this.activeMachine !== 'local' || revision !== this.projectRevision) return;
      this.applyProjects(out.projects);
      this.projectError = null;
      if (action === 'add') {
        this.locatedProject = out.projectId;
        this.agentFilter = null; this.archivedOnly = false;
        this.query = ''; this.search.set_value('');
        this.resetSidebarScroll();
        const project = this.projects.find(p => p.id === out.projectId);
        if (project) this.newSession(project.workspaceId, this.viewCx);
      }
    } catch (e) { this.projectError = messageOf(e); }
    this.changed();
  }

  moreSessions(key) {
    this.projectLimits = { ...this.projectLimits, [key]:(this.projectLimits[key] || 10) + 10 };
    this.changed();
  }

  groups(sessions = this.filteredSessions()) {
    const map = new Map();
    const recent = { key:'recent', recent:true, name:'最近', sessions:[] };
    if (this.activeMachine === 'local') for (const project of this.projects) {
      map.set(project.workspaceId, { ...project, key:project.id, labelKey:`project:${project.id}`, updatedAt:0, sessions:[] });
    }
    for (const session of sessions) {
      const group = (session.machine || this.activeMachine) === 'local' && map.get(session.workspaceId);
      if (!group) { recent.sessions.push(session); continue; }
      group.updatedAt = Math.max(group.updatedAt, session.updatedAt || 0);
      group.sessions.push(session);
    }
    const priority = s => this.askFor(this.keyOf(s)) || this.summaries[this.keyOf(s)]?.asks ? 2 : Number(this.isPinned(s));
    for (const group of map.values()) group.sessions.sort((a,b) => priority(b) - priority(a) || b.updatedAt - a.updatedAt);
    const counts = new Map();
    for (const g of map.values()) counts.set(g.name, (counts.get(g.name) || 0) + 1);
    for (const g of map.values()) {
      if (counts.get(g.name) > 1) g.alias = g.parentLabel || g.key.slice(-5);
    }
    const q = this.query.trim().toLowerCase();
    const groups = [...map.values()].filter(g => g.sessions.length || (!this.archivedOnly && !this.agentFilter && g.name.toLowerCase().includes(q)))
      .sort((a,b) => Number(b.id === this.locatedProject) - Number(a.id === this.locatedProject) || Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt);
    recent.sessions.sort((a,b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    if (recent.sessions.length) groups.push(recent);
    return groups;
  }

  toggleGroup(key, cx) {
    const next = new Set(this.collapsed);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.collapsed = next;
    this.changed();
    return this.editProject('update', key, { collapsed: next.has(key) });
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

  closeGoal(cx) {
    this.goalOpen = false;
    this.changed();
  }

  scheduleEarlier(retry = false) {
    if (!this.selected || this.selected.draft || this.previewLoading || this.pageBusy || this.pageScheduled ||
        (!retry && this.pageFailed) || (this.items.length <= this.timelineLimit && (!this.pageMore || !this.ws))) return;
    const seq = this.previewSeq;
    this.pageScheduled = true;
    this.viewCx.timer.after(0, () => {
      this.pageScheduled = false;
      if (seq !== this.previewSeq || this.timeline.top >= 300 || (this.timeline.sticky && this.timeline.total > this.timeline.viewH)) return;
      this.loadEarlier(this.viewCx);
    });
  }

  loadEarlier(cx) {
    if (!this.selected || this.selected.draft || this.previewLoading || this.pageBusy) return;
    if (this.pageFailed && this.error === this.pageFailed) this.error = null;
    this.pageFailed = false;
    if (this.items.length > this.timelineLimit) {
      this.timeline.prepended();
      this.timelineLimit += 30;
      this.changed();
      return;
    }
    if (!this.ws || this.pageMore === false) return;
    const session = this.selected;
    const key = this.selectedKey;
    const seq = this.previewSeq;
    // Pages go on from the file's items; a live item's id means nothing there.
    const before = this.previewBase[key]?.[0]?.id;
    if (!before) {
      this.pageMore = false;
      this.changed();
      return;
    }
    this.timeline.prepended();
    this.pageBusy = true;
    this.changed();
    return this.request("history.page", {
      machine: session.machine || this.activeMachine,
      provider: session.provider,
      sessionId: session.id,
      before,
      limit: 50,
    })
      .then((out) => {
        if (seq !== this.previewSeq || this.selectedKey !== key) return;
        const ids = new Set((this.previewBase[key] ?? []).map(item => item.id));
        const older = (Array.isArray(out?.items) ? out.items : []).filter(item => {
          if (!item?.id || ids.has(item.id)) return false;
          ids.add(item.id);
          return true;
        });
        this.timeline.prepended();
        if (older.length) {
          this.setBase(key, [...older, ...(this.previewBase[key] ?? [])]);
          this.timelineLimit += older.length;
          this.prefetchMath(this.viewCx);
        }
        this.pageMore = older.length > 0 && Boolean(out?.more);
        this.pageBusy = false;
        this.changed();
      })
      .catch((error) => {
        if (seq !== this.previewSeq || this.selectedKey !== key) return;
        this.timeline.prepended();
        this.pageBusy = false;
        this.pageFailed = this.error = messageOf(error);
        this.changed();
      });
  }

  implementPlan(cx) {
    if (!this.selected || !this.ws) return;
    const session = this.selected;
    const key = this.selectedKey;
    const plan = this.plan;
    this.plan = null;
    this.changed();
    cx.spawn(async () => {
      try {
        await this.request("session.control", {
          machine: session.machine || this.activeMachine,
          provider: session.provider,
          sessionId: session.id,
          op2: "set_permission_mode",
          payload: { mode: "auto" },
        });
        this.dispatch(session, "按上面的计划开始实施。", []);
      } catch (error) {
        if (this.selectedKey !== key) return;
        this.plan = plan;
        this.error = messageOf(error);
        this.changed();
      }
    });
  }

  /** The plan stays in the conversation; what to change is typed as the next message. */
  revisePlan(cx) {
    this.planDismissed = this.plan?.id;
    this.plan = null;
    this.focusComposer();
    this.changed();
  }

  /** Shows `step` more lines or files of something that is cut. */
  showMore(key, step) {
    this.moreShown = { ...this.moreShown, [key]: (this.moreShown[key] ?? 0) + step };
    this.changed();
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
    const title = this.sessionTitle(session);
    const label = activity(this) || (status === "error" ? "出错" : "");
    const statusNode = label ? h_flex().gap(5).items_center()
      .child(dot(this.ask ? T.amber : status === "error" ? T.red : T.blue, 6))
      .child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(label)) : null;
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
      menuItem("cip-menu-pin", this.isPinned(session) ? "取消收藏" : "收藏", false, () => this.togglePinned(session)),
      menuItem("cip-menu-rename", "重命名", false, () => { this.sidebarCollapsed = false; this.beginRename(session); }),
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
      .when(this.sidebarCollapsed && !this.searchOpen, el => el.child(icon(`providers/${session.provider}`, 15, T.ink2)))
      .child(div().flex_1().min_w(0).overflow_hidden().child(
        this.headerRename && this.renameKey === key ? h_flex().items_center().gap(6)
          .child(Input.new(this.renameInput).flex_1().min_w(0).h(30).px(8).text_size(15).rounded(R.sm).border_1().border_color(T.blue).bg(T.bg).text_color(T.ink))
          .child(iconBtn('header-confirm-rename', 'check', () => this.finishRename(), { tip:'保存名称', color:T.blue })) :
          h_flex().id('cip-title').gap(6).cursor_pointer().items_center().tooltip('重命名会话')
            .on_click(() => { this.beginRename(session); this.headerRename = true; this.changed(); })
            .child(div().min_w(0).truncate().text_size(15).line_height('22px').font_medium().text_color(T.ink).child(title))
            .when(this.sidebarCollapsed, el => el.child(div().text_size(F.cap).text_color(T.ink3).child(session.projectName || ''))),
      ))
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
      .when(Boolean(statusNode) && !this.searchOpen, (el) => el.child(statusNode))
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
      const agent = AGENTS.find(([id]) => id === this.activeAgent)?.[1] ?? this.activeAgent;
      const recent = this.projects.filter(p => p.available).slice(0, 3).map(p => ({ ...p, key:p.workspaceId }));
      return v_flex()
        .flex_1()
        .min_w(0)
        .min_h(0)
        .h_full()
        .bg(T.bg)
        .child(h_flex().h(48).px(20).gap(10).items_center()
          .child(iconBtn('cip-empty-sidebar', 'panel', c => this.toggleSidebar(c), { tip: this.sidebarCollapsed ? '展开侧栏' : '收起侧栏' }))
          .child(icon(`providers/${this.activeAgent}`, 15, T.ink2))
          .child(div().text_size(F.sm).text_color(T.ink2).child(`${agent} · ${machineLabel}`)))
        .child(h_flex().flex_1().min_h(0).items_center().justify_center().child(
          v_flex()
            .w_full()
            .max_w(460)
            .px(24)
            .gap(12)
            .items_start()
            .child(div().text_size(21).line_height("32px").font_semibold().text_color(T.ink).child(`与 ${agent} 开始新对话`))
            .child(primaryBtn("cip-empty-new", this.activeMachine === 'local' ? '选择工作目录' : '在远端新建对话', (c) => this.newSession(null, c)))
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
        ));
    }
    const cards = renderCards(this, cx);
    if (this.selected.draft && !cards && !this.reconnecting) {
      return v_flex().flex_1().min_w(0).min_h(0).h_full().bg(T.bg)
        .when(this.sidebarCollapsed, el => el.child(h_flex().h(48).px(20).items_center().child(iconBtn('empty-show-sidebar', 'panel', c => this.toggleSidebar(c), { tip: '展开侧栏' }))))
        .child(v_flex().flex_1().w_full().min_h(0).items_center().justify_center()
          .child(div().text_size(26).line_height('36px').font_semibold().text_color(T.ink).child(this.selected.creating ? '正在连接…' : '今天想完成什么？'))
          .when(Boolean(this.error), el => el.child(div().max_w(columns(this).body).pt(8).text_size(F.sm).text_color(T.red).child(friendlyError(this.error))))
          .child(renderComposer(this, cx)));
    }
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
          .key_context('cih-transcript').child(timelineView(this))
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
              .max_w(columns(this).dock)
              .pb(4)
              .gap(2)
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .child(icon("alert", 13, T.red))
                  .child(div().flex_1().min_w(0).text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.red).child(friendlyError(this.error)))
                  .when(this.live[this.selectedKey] === 'error' && !this.reconnecting, el => el.child(linkBtn('error-reconnect','重新连接', c => this.connectSelected(c), T.blue)))
                  .child(iconBtn('error-dismiss','x', () => { this.error = null; this.errorDetail = false; this.changed(); }, { tip:'关闭提示', size:13 }))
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
              .max_w(columns(this).dock)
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
              .max_w(columns(this).dock)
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
      .on_action('cih_focus_search', () => this.toggleSearch(true))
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
        const width = Math.round(size.width / uiScale());
        const narrow = width < 760;
        if (this.width !== width) {
          this.width = width;
          cx.timer.after(0, () => this.changed());
        }
        const height = Math.round(size.height / uiScale());
        if (height !== this.height) {
          this.height = height;
          if (this.ask) cx.timer.after(0, () => this.changed()); // its card is as high as fits
        }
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
        el.child(div().id("cip-sidebar-dismiss").absolute().left(0).top(0).right(0).bottom(0).bg("#00000024")
          .on_click((_e, c) => this.toggleSidebar(c)))
          .child(div().absolute().left(0).top(0).bottom(0).shadow_md().child(this.sidebar)),
      )
      .child(this.previewLayer);
  }
}
