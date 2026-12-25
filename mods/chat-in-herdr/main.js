// Chat in Herdr native page: DSH-style sidebar, timeline, composer and cards
// over one local Runtime (WebSocket) that drives official agents via Herdr.
import { Buffer } from "buffer";
import { WebSocket } from "websocket";
import { View, div, image } from "gpui-kit";
import { h_flex, v_flex, InputState } from "gpui-base";
import { appHome, hc, pickFiles, pickFolder, readTextFile, terminals } from "herdr";
import { T, F, R, COLUMN, uiScale } from "./render/tokens.js";
import { hasMath, mathParts, prose } from "./render/markdown.js";
import { renderSidebar, AGENTS } from "./render/sidebar.js";
import { timelineView } from "./render/timeline.js";
import { renderComposer } from "./render/composer.js";
import { renderCards } from "./render/cards.js";
import { icon, iconBtn, linkBtn, menuShell, menuItem, popover, dot } from "./render/ui.js";
import { Timeline } from "./render/vlist.js";

const MOD = "chat-in-herdr";
const PROTOCOL = 1;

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

export default class ChatInHerdr extends View {
  init(_props, cx) {
    this.viewCx = cx;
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
    this.previewCache = new Map();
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
      cx.notify();
    });
    this.composer.on("submit", (_event, cx) => {
      this.send(cx);
    });
    this.composer.on("change", (_event, cx) => {
      this.onComposerChange();
      cx.notify();
    });
    this.askInput.on("change", () => {
      const question = this.currentAskQuestion();
      if (question) this.askCustom[question.id] = this.askInput.value();
    });
    cx.spawn(async (cx) => {
      await this.boot(cx);
    });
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

  async readMessage(ws) {
    const raw = await ws.read();
    return typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8");
  }

  async connect(record, expectedBuildId) {
    const ws = await WebSocket.connect(`ws://127.0.0.1:${record.port}/`);
    await ws.write(JSON.stringify({ t: "hello", v: PROTOCOL, token: record.token, client: "mod" }));
    const welcome = parseJson(await this.readMessage(ws));
    if (!welcome || welcome.t !== "welcome") {
      await ws.close();
      throw new Error("Runtime 拒绝了连接");
    }
    if (expectedBuildId && welcome.buildId !== expectedBuildId) {
      await ws.close().catch(() => {});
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
    this.pending = new Map();
    if (old) old.close().catch(() => {});
  }

  async request(op, extra = {}) {
    const ws = this.ws;
    if (!ws) throw new Error("Runtime 未连接");
    const id = `m${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      ws.write(JSON.stringify({ t: "req", id, op, ...extra })).catch((error) => {
        this.pending.delete(id);
        reject(error);
      });
    });
  }

  startReadLoop(ws, cx) {
    cx.spawn(async (cx) => {
      try {
        for (;;) {
          const raw = await this.readMessage(ws);
          if (this.ws !== ws) break;
          const msg = parseJson(raw);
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
      } catch (error) {
        if (this.ws === ws) {
          this.ws = null;
          this.state = "error";
          this.detail = "连接断开";
          this.error = messageOf(error);
          cx.notify();
        }
      }
    });
  }

  onRuntimeEvent(msg, cx) {
    if (msg.event === "session.status") {
      this.live = { ...this.live, [msg.key]: msg.status };
      if (msg.status === "error") this.liveErrors = { ...this.liveErrors, [msg.key]: msg.error || "Agent 错误" };
      if (msg.key === this.selectedKey && msg.status === "connected" && !this.models.length) this.loadModels(cx);
      cx.notify();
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
      cx.notify();
      return;
    }
    if (msg.event === "session.ask" && msg.key === this.selectedKey) {
      this.ask = msg.ask;
      this.askBusy = false;
      this.askIndex = 0;
      this.askAnswers = {};
      this.askCustom = {};
      this.askInput.set_value("");
      cx.notify();
      return;
    }
    if (msg.event === "session.ask-resolved" && this.ask && String(this.ask.id) === String(msg.requestId)) {
      this.ask = null;
      this.askBusy = false;
      this.askIndex = 0;
      cx.notify();
      return;
    }
    if (msg.event === "session.plan" && msg.key === this.selectedKey) {
      this.plan = { explanation: msg.explanation ?? "", steps: Array.isArray(msg.steps) ? msg.steps : [] };
      cx.notify();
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
      if (/[$\\]/.test(String(msg.delta ?? ""))) this.prefetchMath(cx);
      cx.notify();
    }
  }

  async boot(cx) {
    const tx = this.viewCx;
    this.state = "starting";
    this.error = null;
    this.detail = "正在连接本地 Runtime…";
    tx.notify();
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
        tx.notify();
        await this.stopOwnRuntime(cfg);
        await wait(tx, 250);
        record = null;
      }
      if (!connected) {
        this.detail = "正在启动本地 Runtime…";
        tx.notify();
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
          await wait(tx, 120);
        }
        if (!connected) {
          const reason = String(started?.stderr || started?.stdout || "").trim().slice(-200);
          throw new Error(reason || "Runtime 启动超时");
        }
      }
      this.runtime = record;
      this.ws = connected.ws;
      this.startReadLoop(connected.ws, tx);
      this.status = await this.request("status");
      await this.loadMachines(tx);
      await this.loadHistory(tx);
      if (this.error) throw new Error(this.error);
      this.state = "ready";
      this.detail = "已连接";
      if (!this.selectedKey) {
        const first = this.filteredSessions()[0];
        if (first) this.selectSession(first, tx);
      }
    } catch (error) {
      this.error = messageOf(error);
      this.state = "error";
      this.detail = "连接失败";
    }
    tx.notify();
  }

  async loadHistory(cx) {
    this.state = "loading";
    this.viewCx.notify();
    try {
      const out = await this.request("history.list", { machine: this.activeMachine });
      this.projects = out?.projects ?? [];
      this.sessions = out?.sessions ?? [];
      const live = await this.request("session.list");
      this.live = {};
      for (const row of live?.sessions ?? []) this.live[row.key] = row.status;
      if (!this.sessions.some((session) => session.provider === this.activeAgent)) {
        const first = AGENTS.find(([id]) => this.sessions.some((session) => session.provider === id));
        if (first) this.activeAgent = first[0];
      }
      this.error = null;
    } catch (error) {
      this.error = messageOf(error);
    }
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
    this.viewCx.notify();
  }

  selectMachine(name, cx) {
    if (name === this.activeMachine) return;
    this.activeMachine = name;
    this.selected = null;
    this.selectedKey = null;
    this.items = [];
    this.ask = null;
    this.plan = null;
    this.goal = null;
    cx.notify();
    cx.spawn(async (cx) => {
      await this.loadHistory(cx);
      const first = this.filteredSessions()[0];
      if (first) this.selectSession(first, cx);
      cx.notify();
    });
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      if (!this.ws) {
        await this.boot(cx);
        return;
      }
      try {
        await this.request("history.refresh");
        await this.loadHistory(cx);
      } catch (error) {
        this.error = messageOf(error);
      }
      cx.notify();
    });
  }

  selectAgent(id, cx) {
    this.activeAgent = id;
    cx.notify();
  }

  selectSession(session, cx) {
    const key = sessionLiveKey(session.provider, session.id, session.machine || this.activeMachine);
    if (this.selectedKey === key) return;
    const seq = ++this.previewSeq;
    this.selected = session;
    this.selectedKey = key;
    const cachedItems = this.previewCache.get(key);
    this.items = cachedItems ? cachedItems.slice() : [];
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
    this.previewLoading = !cachedItems;
    this.timeline.toBottom();
    this.error = null;
    this.settingDraft = true;
    this.composer.set_value(this.drafts[key] ?? "");
    this.settingDraft = false;
    this.viewCx.notify();

    this.request("draft.get", { key })
      .then((out) => {
        if (seq !== this.previewSeq) return;
        const text = typeof out?.text === "string" ? out.text : "";
        this.drafts[key] = text;
        this.settingDraft = true;
        this.composer.set_value(text);
        this.settingDraft = false;
        this.viewCx.notify();
      })
      .catch(() => {});
    if (session.fresh) {
      this.previewLoading = false;
      this.viewCx.notify();
    } else {
      this.request("preview.get", { machine: session.machine || this.activeMachine, provider: session.provider, sessionId: session.id })
        .then((out) => {
          if (seq !== this.previewSeq) return;
          this.items = Array.isArray(out?.items) ? out.items : [];
          this.previewCache.set(key, this.items);
          if (this.previewCache.size > 16) this.previewCache.delete(this.previewCache.keys().next().value);
          this.previewLoading = false;
          this.timeline.toBottom();
          this.prefetchMath(this.viewCx);
          this.viewCx.notify();
        })
        .catch((error) => {
          if (seq !== this.previewSeq) return;
          this.items = [];
          this.previewLoading = false;
          this.error = messageOf(error);
          this.viewCx.notify();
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
      cx.notify();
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
        this.viewCx.notify();
      })
      .catch(() => {
        for (const entry of missing) this.math.set(entry.key, null);
        this.viewCx.notify();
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
      cx.notify();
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
    cx.notify();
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
      cx.notify();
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
      cx.notify();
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
        cx.notify();
      } catch (error) {
        this.error = messageOf(error);
        cx.notify();
      }
    });
  }

  removeAttachment(index, cx) {
    const key = this.selectedKey;
    const next = (this.attachments || []).filter((_, i) => i !== index);
    this.attachments = next;
    this.attachmentDrafts[key] = next;
    cx.notify();
  }

  answerAsk(answer, cx) {
    if (!this.ask || !this.selected || this.askBusy) return;
    const session = this.selected;
    const ask = this.ask;
    this.askBusy = true;
    this.error = null;
    cx.notify();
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
      cx.notify();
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
    cx.notify();
  }

  askNavigate(delta, cx) {
    const questions = this.ask && Array.isArray(this.ask.questions) ? this.ask.questions : [];
    const next = Math.max(0, Math.min(questions.length - 1, this.askIndex + delta));
    if (next === this.askIndex) return;
    this.askIndex = next;
    const question = questions[next];
    this.askInput.set_value(question ? this.askCustom[question.id] ?? "" : "");
    cx.notify();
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
        this.viewCx.notify();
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
      cx.notify();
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
          this.viewCx.notify();
        })
        .catch(() => {});
    }
    this.viewCx.notify();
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
    cx.notify();
  }

  // ---- UI actions used by render/*.js --------------------------------

  copyText(key, text, cx) {
    try {
      cx.write_to_clipboard(String(text ?? ""));
    } catch {}
    this.copied = key;
    cx.notify();
    this.viewCx.timer.after(1400, () => {
      if (this.copied !== key) return;
      this.copied = null;
      this.viewCx.notify();
    });
  }

  toggleProcess(key, cx) {
    const next = new Set(this.expandedGroups);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.expandedGroups = next;
    cx.notify();
  }

  toggleCode(key, cx) {
    const next = new Set(this.expandedCode);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.expandedCode = next;
    cx.notify();
  }

  toggleTool(key, cx) {
    const next = new Set(this.expandedTools);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.expandedTools = next;
    cx.notify();
  }

  toggleMsg(id, cx) {
    const next = new Set(this.expandedMsgs);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    this.expandedMsgs = next;
    cx.notify();
  }

  togglePlanExpanded(cx) {
    this.planExpanded = !this.planExpanded;
    cx.notify();
  }

  closeGoal(cx) {
    this.goalOpen = false;
    cx.notify();
  }

  loadEarlier(cx) {
    if (this.items.length <= this.timelineLimit) return;
    this.timeline.prepended();
    this.timelineLimit += 30;
    cx.notify();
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
      cx.notify();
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
          c.notify();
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
                  c.notify();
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
      .child(renderSidebar(this, cx))
      .child(this.rightPanel(cx));
  }
}
