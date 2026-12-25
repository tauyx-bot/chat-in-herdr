// Chat in Herdr native page (P4): sidebar project tree + read-only preview +
// on-demand connection + drafts + live session events from the single Runtime.
import { Buffer } from "buffer";
import { WebSocket } from "websocket";
import { View, div, image, list } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, Scrollbar, VirtualListScrollHandle } from "gpui-base";
import { appHome, hc, pickFiles, pickFolder, readTextFile, terminals, theme } from "herdr";
import { fileName, isLight, normalizeInk, statusLabel } from "./render/theme.js";
import { createMarkdown, hasMath, mathParts } from "./render/markdown.js";

const MOD = "chat-in-herdr";
const PROTOCOL = 1;
const AGENTS = [
  ["codex", "Codex"],
  ["pi", "Pi"],
  ["cursor", "Cursor"],
];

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
    this.timelineScroll = VirtualListScrollHandle.new();
    this.selectedItemId = null;
    this.models = [];
    this.modelId = null;
    this.thinking = null;
    this.permission = null;
    this.modelMenu = false;
    this.plan = null;
    this.goal = null;
    this.goalOpen = false;
    this.timelineLimit = 30;
    this.goalInput = InputState.new({ placeholder: "输入目标…" });
    this.search = InputState.new({ placeholder: "搜索标题或项目…" });
    this.composer = InputState.new({ placeholder: "询问 Agent，输入消息开始实时对话…" });
    this.search.on("change", () => {
      this.query = this.search.value();
      cx.notify();
    });
    this.composer.on("submit", (_event, cx) => {
      this.send(cx);
    });
    this.composer.on("change", () => {
      this.onComposerChange();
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
      if (!this.items.some((item) => item.id === msg.item.id)) {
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
      cx.notify();
    }
  }

  async boot(cx) {
    this.state = "starting";
    this.error = null;
    this.detail = "正在连接本地 Runtime…";
    cx.notify();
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
        cx.notify();
        await this.stopOwnRuntime(cfg);
        await wait(cx, 250);
        record = null;
      }
      if (!connected) {
        this.detail = "正在启动本地 Runtime…";
        cx.notify();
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
          await wait(cx, 120);
        }
        if (!connected) {
          const reason = String(started?.stderr || started?.stdout || "").trim().slice(-200);
          throw new Error(reason || "Runtime 启动超时");
        }
      }
      this.runtime = record;
      this.ws = connected.ws;
      this.startReadLoop(connected.ws, cx);
      this.status = await this.request("status");
      await this.loadMachines(cx);
      await this.loadHistory(cx);
      if (this.error) throw new Error(this.error);
      this.state = "ready";
      this.detail = "已连接";
      if (!this.selectedKey) {
        const first = this.filteredSessions()[0];
        if (first) this.selectSession(first, cx);
      }
    } catch (error) {
      this.error = messageOf(error);
      this.state = "error";
      this.detail = "连接失败";
    }
    cx.notify();
  }

  async loadHistory(cx) {
    this.state = "loading";
    cx.notify();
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
    cx.notify();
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
    this.modelMenu = false;
    this.plan = null;
    this.goal = null;
    this.goalOpen = false;
    this.attachments = this.attachmentDrafts[key] ? [...this.attachmentDrafts[key]] : [];
    this.timelineLimit = 30;
    this.selectedItemId = null;
    this.previewLoading = !cachedItems;
    this.error = null;
    this.settingDraft = true;
    this.composer.set_value(this.drafts[key] ?? "");
    this.settingDraft = false;
    cx.notify();

    this.request("draft.get", { key })
      .then((out) => {
        if (seq !== this.previewSeq) return;
        const text = typeof out?.text === "string" ? out.text : "";
        this.drafts[key] = text;
        this.settingDraft = true;
        this.composer.set_value(text);
        this.settingDraft = false;
        cx.notify();
      })
      .catch(() => {});
    if (session.fresh) {
      this.previewLoading = false;
      cx.notify();
    } else {
      this.request("preview.get", { machine: session.machine || this.activeMachine, provider: session.provider, sessionId: session.id })
        .then((out) => {
          if (seq !== this.previewSeq) return;
          this.items = Array.isArray(out?.items) ? out.items : [];
          this.previewCache.set(key, this.items);
          if (this.previewCache.size > 16) this.previewCache.delete(this.previewCache.keys().next().value);
          this.previewLoading = false;
          this.timelineScroll.scroll_to_bottom();
          this.prefetchMath(cx);
          cx.notify();
        })
        .catch((error) => {
          if (seq !== this.previewSeq) return;
          this.items = [];
          this.previewLoading = false;
          this.error = messageOf(error);
          cx.notify();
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

  prefetchMath(cx) {
    const t = theme();
    const ink = normalizeInk(t.foreground);
    const missing = [];
    const seen = new Set();
    for (const item of this.items.slice(-this.timelineLimit)) {
      if (item.kind !== "assistant" && item.kind !== "user") continue;
      const text = String(item.text ?? "");
      if (!hasMath(text)) continue;
      for (const part of mathParts(text)) {
        if (part.kind !== "math") continue;
        const key = `${part.display ? 1 : 0}:${part.display ? "d" : "i"}:${part.source}:${ink}`;
        if (seen.has(key) || this.math.has(key)) continue;
        seen.add(key);
        missing.push({ key, source: part.source, display: part.display });
      }
    }
    if (!missing.length) return;
    this.request("render.math", {
      items: missing.map((entry) => ({ source: entry.source, display: entry.display, ink })),
    })
      .then((out) => {
        const svgs = Array.isArray(out?.svgs) ? out.svgs : [];
        missing.forEach((entry, index) => {
          this.math.set(entry.key, svgs[index] ?? null);
        });
        cx.notify();
      })
      .catch(() => {
        for (const entry of missing) this.math.set(entry.key, null);
        cx.notify();
      });
  }

  mathImageNode(part, t) {
    const ink = normalizeInk(t.foreground);
    const key = `${part.display ? 1 : 0}:${part.display ? "d" : "i"}:${part.source}:${ink}`;
    const res = this.math.get(key);
    if (res) {
      const scale = Math.min(1, 680 / res.w);
      return image(res.path)
        .w(Math.max(8, res.w * scale))
        .h(Math.max(8, res.h * scale));
    }
    if (res === null) return div().text_size(12).text_color(t.dim).child(part.source);
    return div().text_size(12).text_color(t.dim).child("…");
  }

  richText(item, t) {
    const text = String(item.text ?? "");
    if (!hasMath(text)) return this.markdown(`cip-md-${item.id}`, text);
    const parts = mathParts(text);
    if (!parts.some((part) => part.kind === "math")) return this.markdown(`cip-md-${item.id}`, text);
    let n = 0;
    return v_flex().w_full().min_w(0).gap(6).children(
      parts.map((part) => {
        if (part.kind === "math") {
          return div()
            .w_full()
            .child(
              h_flex()
                .w_full()
                .when(part.display, (el) => el.justify_center())
                .py(part.display ? 6 : 0)
                .child(this.mathImageNode(part, t)),
            );
        }
        if (!String(part.text || "").trim()) return div();
        return div().min_w(0).child(this.markdown(`cip-md-${item.id}-${n++}`, part.text));
      }),
    );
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
        cx.notify();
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
        this.modelMenu = false;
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
          cx.notify();
        })
        .catch(() => {});
    }
    cx.notify();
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

  renderPlan(cx, t) {
    if (!this.plan) return null;
    const statusGlyph = (status) => (status === "completed" ? "✓" : status === "inProgress" ? "●" : "○");
    return v_flex()
      .id("cip-plan")
      .mx(12)
      .mb(8)
      .p(12)
      .gap(6)
      .rounded(12)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .child(div().text_size(13).font_medium().child("计划"))
      .when(Boolean(this.plan.explanation), (el) => el.child(div().text_size(12).text_color(t.muted).child(String(this.plan.explanation))))
      .children(
        this.plan.steps.map((step, index) =>
          h_flex()
            .gap(8)
            .items_start()
            .child(div().w(14).text_size(12).text_color(step.status === "completed" ? t.accent : t.dim).child(statusGlyph(step.status)))
            .child(div().flex_1().text_size(12.5).text_color(t.foreground).child(String(step.text ?? ""))),
        ),
      );
  }

  renderGoal(cx, t) {
    if (!this.goalOpen) return null;
    const objective = this.goalObjective();
    const status = this.goalStatus();
    return v_flex()
      .id("cip-goal")
      .mx(12)
      .mb(8)
      .p(12)
      .gap(8)
      .rounded(12)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .child(h_flex().gap(8).items_center().child(div().flex_1().text_size(13).font_medium().child("目标")).when(Boolean(status), (el) => el.child(div().text_size(11).text_color(t.dim).child(status))).child(div().text_size(11).text_color(t.dim).cursor_pointer().on_click(() => { this.goalOpen = false; cx.notify(); }).child("关闭")))
      .when(Boolean(objective), (el) => el.child(div().text_size(12.5).text_color(t.foreground).child(objective)))
      .child(h_flex().gap(6).items_center().child(div().flex_1().min_w(0).child(Input.new(this.goalInput).h(30).px(9).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12))).child(this.button("cip-goal-set", "创建/更新", () => this.setControl("goal", { action: "create", objective: this.goalInput.value() }, cx), true, t)))
      .child(h_flex().gap(6).child(this.button("cip-goal-pause", "暂停", () => this.setControl("goal", { action: "paused", objective: "" }, cx), false, t)).child(this.button("cip-goal-resume", "继续", () => this.setControl("goal", { action: "active", objective: "" }, cx), false, t)).child(this.button("cip-goal-clear", "清除", () => this.setControl("goal", { action: "clear", objective: "" }, cx), false, t)));
  }

  renderAsk(cx, t) {
    if (!this.ask) return null;
    const ask = this.ask;
    const rows = [];
    if (Array.isArray(ask.choices) && ask.choices.length) {
      rows.push(
        h_flex()
          .gap(8)
          .flex_wrap()
          .children(
            ask.choices.map((choice, index) =>
              this.button(
                `cip-ask-choice-${index}`,
                String(choice.label ?? choice.id),
                () => this.answerAsk({ choice: choice.id }, cx),
                choice.kind === "allow" || choice.kind === "allow_always",
                t,
              ),
            ),
          ),
      );
    } else if (Array.isArray(ask.questions) && ask.questions.length) {
      const question = this.currentAskQuestion();
      const selected = question && Array.isArray(this.askAnswers[question.id]) ? this.askAnswers[question.id] : [];
      rows.push(div().text_size(11).text_color(t.dim).child(`问题 ${this.askIndex + 1} / ${ask.questions.length}${question?.multiSelect ? " · 多选" : ""}`));
      if (question) {
        rows.push(div().text_size(13).font_medium().child(String(question.question || question.header || "")));
        if (Array.isArray(question.options) && question.options.length) {
          rows.push(
            h_flex()
              .gap(6)
              .flex_wrap()
              .children(
                question.options.map((option, index) => {
                  const label = String(option.label);
                  return this.button(
                    `cip-ask-q-${this.askIndex}-${index}`,
                    label + (selected.includes(label) ? " ✓" : ""),
                    () => this.toggleAskOption(question, label, cx),
                    selected.includes(label),
                    t,
                  );
                }),
              ),
          );
        }
        if (question.allowOther || !Array.isArray(question.options) || !question.options.length) {
          rows.push(
            h_flex()
              .gap(6)
              .items_center()
              .child(div().flex_1().min_w(0).child(Input.new(this.askInput).h(30).px(9).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12))),
          );
        }
        const last = this.askIndex === ask.questions.length - 1;
        rows.push(
          h_flex()
            .gap(8)
            .items_center()
            .child(div().flex_1())
            .when(this.askIndex > 0, (el) => el.child(this.button("cip-ask-prev", "上一题", () => this.askNavigate(-1, cx), false, t)))
            .when(!last, (el) => el.child(this.button("cip-ask-next", "下一题", () => this.askNavigate(1, cx), false, t)))
            .when(last, (el) => el.child(this.button("cip-ask-submit", "提交", () => this.askSubmit(cx), true, t))),
        );
      }
    } else if (Array.isArray(ask.options) && ask.options.length) {
      rows.push(
        h_flex()
          .gap(8)
          .flex_wrap()
          .children(
            ask.options.map((option, index) =>
              this.button(`cip-ask-opt-${index}`, String(option), () => this.answerAsk({ choice: String(option) }, cx), false, t),
            ),
          ),
      );
    } else if (ask.kind === "confirm") {
      rows.push(
        h_flex()
          .gap(8)
          .child(this.button("cip-ask-yes", "确认", () => this.answerAsk({ confirmed: true }, cx), true, t))
          .child(this.button("cip-ask-no", "取消", () => this.answerAsk({ confirmed: false }, cx), false, t)),
      );
    } else if (ask.kind === "input" || ask.kind === "editor") {
      rows.push(
        h_flex()
          .gap(6)
          .items_center()
          .child(div().flex_1().min_w(0).child(Input.new(this.askInput).h(30).px(9).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12)))
          .child(this.button("cip-ask-text-submit", "提交", () => this.answerAsk({ value: this.askInput.value() }, cx), true, t)),
      );
    }
    return v_flex()
      .id("cip-ask")
      .mx(12)
      .mb(8)
      .p(12)
      .gap(8)
      .rounded(12)
      .border_1()
      .border_color(t.accent)
      .bg(t.popover)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(div().flex_1().text_size(13).font_medium().child(String(ask.title || "需要你的确认")))
          .child(
            div()
              .text_size(11)
              .text_color(t.dim)
              .cursor_pointer()
              .on_click(() => this.answerAsk({ cancelled: true }, cx))
              .child("取消"),
          ),
      )
      .when(Boolean(ask.message), (el) => el.child(div().text_size(12).text_color(t.muted).child(String(ask.message))))
      .children(rows);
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

  button(id, label, onClick, active = false, t) {
    return h_flex()
      .id(id)
      .h(28)
      .px(10)
      .items_center()
      .rounded(7)
      .border_1()
      .border_color(active ? t.accent : t.border)
      .bg(active ? t.accent : t.raised)
      .text_color(active ? t.accent_foreground : t.foreground)
      .text_size(12)
      .cursor_pointer()
      .hover((style) => style.opacity(0.86))
      .on_click(onClick)
      .child(label);
  }

  connectionGlyph(key, t) {
    const status = this.live[key];
    if (status === "connected") return { glyph: "●", color: t.done ?? "#22a06b", title: "已连接" };
    if (status === "working") return { glyph: "●", color: t.accent, title: "生成中" };
    if (status === "connecting") return { glyph: "◌", color: t.muted, title: "连接中" };
    if (status === "error") return { glyph: "○", color: t.blocked ?? "#d14343", title: "错误" };
    return { glyph: "○", color: t.dim, title: "未连接" };
  }

  sidebar(cx, t) {
    const tabs = AGENTS.map(([id, label]) => {
      const on = id === this.activeAgent;
      return h_flex()
        .id(`cip-agent-${id}`)
        .h(32)
        .px(9)
        .items_center()
        .cursor_pointer()
        .text_size(12.5)
        .font_medium()
        .text_color(on ? t.foreground : t.dim)
        .when(on, (el) => el.border_b(2).border_color(t.foreground))
        .hover((style) => style.text_color(t.foreground))
        .on_click((_event, cx) => this.selectAgent(id, cx))
        .child(label);
    });

    const rows = [];
    for (const group of this.groups()) {
      const collapsed = this.collapsed.has(group.key);
      rows.push(
        h_flex()
          .id(`cip-project-${group.key}`)
          .h(30)
          .px(8)
          .gap(6)
          .items_center()
          .cursor_pointer()
          .rounded(6)
          .hover((style) => style.bg(t.hover))
          .on_click((_event, cx) => this.toggleGroup(group.key, cx))
          .child(div().text_size(11).text_color(t.dim).child(collapsed ? "▸" : "▾"))
          .child(div().min_w(0).overflow_hidden().whitespace_nowrap().truncate().text_size(12.5).font_medium().child(group.name))
          .child(div().flex_1())
          .when(group.pinnedCount > 0, (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`★ ${group.pinnedCount}`)))
          .child(div().text_size(10.5).text_color(t.dim).child(String(group.sessions.length))),
      );
      if (collapsed) continue;
      for (const session of group.sessions) {
        const key = sessionLiveKey(session.provider, session.id, session.machine || this.activeMachine);
        const selected = key === this.selectedKey;
        const mark = this.connectionGlyph(key, t);
        rows.push(
          h_flex()
            .id(`cip-session-${session.provider}-${session.id}`)
            .h(32)
            .pl(22)
            .pr(8)
            .gap(6)
            .items_center()
            .rounded(6)
            .cursor_pointer()
            .bg(selected ? t.raised : t.popover)
            .hover((style) => style.bg(t.hover))
            .on_click((_event, cx) => this.selectSession(session, cx))
            .when(session.pinned, (el) => el.child(div().text_size(11).text_color(t.muted).child("★")))
            .child(div().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().truncate().text_size(12.5).text_color(selected ? t.foreground : t.muted).child(String(session.title || session.id)))
            .child(div().w(14).text_size(11).text_color(mark.color).child(mark.glyph)),
        );
      }
    }

    return v_flex()
      .id("cip-sidebar")
      .w(284)
      .h_full()
      .min_h(0)
      .bg(t.popover)
      .child(h_flex().h(38).px(8).gap(2).items_center().children(tabs))
      .child(
        h_flex()
          .h(28)
          .px(8)
          .gap(4)
          .items_center()
          .children(
            this.machines.map((machine) =>
              h_flex()
                .id(`cip-machine-${machine.name}`)
                .h(22)
                .px(7)
                .items_center()
                .rounded(6)
                .cursor_pointer()
                .bg(machine.name === this.activeMachine ? t.raised : t.popover)
                .text_color(machine.name === this.activeMachine ? t.foreground : t.muted)
                .text_size(11)
                .hover((style) => style.bg(t.hover))
                .on_click((_event, cx) => this.selectMachine(machine.name, cx))
                .child(String(machine.label || machine.name)),
            ),
          ),
      )
      .child(
        h_flex()
          .px(8)
          .py(4)
          .child(this.button("cip-new-chat", "＋ 新对话", () => this.newSession(null, cx), false, t)),
      )
      .child(div().px(8).py(6).child(Input.new(this.search).h(30).px(9).rounded(7).border_1().border_color(t.input).bg(t.background).text_size(12)))
      .child(div().flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(8).children(rows.length ? rows : [div().p(12).text_size(12).text_color(t.dim).child(this.state === "loading" ? "正在读取历史…" : "没有匹配的对话")]));
  }

  renderItem(item, t, cx, interactive = true) {
    if (item.kind === "user") {
      const light = isLight(t.background);
      return h_flex()
        .w_full()
        .min_w(0)
        .justify_end()
        .child(
          div()
            .max_w(620)
            .min_w(0)
            .px(14)
            .py(9)
            .rounded(16)
            .bg(light ? "#edf3fe" : "#24324a")
            .text_color(light ? "#0f1115" : "#eef2f7")
            .text_size(14)
            .min_w(0)
            .child(this.richText(item, t))
            .when(Boolean(item.images), (el) => el.child(div().pt(4).text_size(11).text_color(t.muted).child(`图片 ${item.images} 张`))),
        );
    }
    if (item.kind === "thinking") {
      return h_flex()
        .gap(8)
        .items_start()
        .child(div().text_size(11).text_color(t.dim).child("思考"))
        .child(div().flex_1().text_size(12.5).line_height("20px").text_color(t.muted).child(String(item.text ?? "")));
    }
    if (item.kind === "tool") {
      return h_flex()
        .gap(8)
        .items_center()
        .child(div().text_size(12).text_color(t.dim).child(`▸ ${item.name || "tool"}`))
        .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.dim).child(String(item.text ?? "").slice(0, 240)));
    }
    const body = v_flex()
      .w_full()
      .min_w(0)
      .gap(4)
      .text_size(14)
      .text_color(t.foreground)
      .child(this.richText(item, t));
    if (!interactive) return body;
    return body.child(
        h_flex()
          .gap(10)
          .opacity(0.55)
          .child(
            div()
              .text_size(10.5)
              .cursor_pointer()
              .hover((style) => style.opacity(0.8))
              .on_click((_event, cx) => cx.write_to_clipboard(String(item.text ?? "")))
              .child("复制"),
          )
          .child(
            div()
              .text_size(10.5)
              .cursor_pointer()
              .hover((style) => style.opacity(0.8))
              .on_click((_event, cx) => cx.write_to_clipboard(String(item.text ?? "")))
              .child("复制 Markdown"),
          ),
      );
  }

  markdown(id, text) {
    return createMarkdown(id, text) || div().text_size(14).line_height("23px").child(text);
  }

  toggleProcess(key, cx) {
    const next = new Set(this.expandedGroups);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    this.expandedGroups = next;
    cx.notify();
  }

  buildTimelineRows() {
    const rows = [];
    const hidden = Math.max(0, this.items.length - this.timelineLimit);
    if (hidden > 0) rows.push({ type: "earlier", key: "e", count: hidden });
    const visible = hidden > 0 ? this.items.slice(-this.timelineLimit) : this.items;
    let i = 0;
    while (i < visible.length) {
      const item = visible[i];
      if (item.kind === "thinking" || item.kind === "tool") {
        const start = i;
        const group = [];
        while (i < visible.length && (visible[i].kind === "thinking" || visible[i].kind === "tool")) {
          group.push(visible[i]);
          i++;
        }
        const key = `p:${hidden + start}`;
        const open = this.expandedGroups.has(key);
        rows.push({ type: "process", key, group, open });
        if (open) {
          for (let j = 0; j < group.length; j++) {
            rows.push({ type: "item", key: `i:${hidden + start + j}`, item: group[j], child: true });
          }
        }
        continue;
      }
      rows.push({ type: "item", key: `i:${hidden + i}`, item });
      i++;
    }
    return rows;
  }

  renderTimelineRow(row, t) {
    if (row.type === "earlier") {
      return h_flex()
        .h(28)
        .justify_center()
        .items_center()
        .rounded(6)
        .text_size(11.5)
        .text_color(t.dim)
        .child(`显示更早的 ${row.count} 条`);
    }
    if (row.type === "process") {
      const tools = row.group.filter((item) => item.kind === "tool").length;
      const summary = tools > 0 ? `已运行 ${tools} 条命令${row.group.length > tools ? " · 含思考" : ""}` : "思考过程";
      return h_flex()
        .h(30)
        .px(8)
        .gap(6)
        .items_center()
        .rounded(6)
        .child(div().text_size(11).text_color(t.dim).child(row.open ? "▾" : "▸"))
        .child(div().text_size(12).text_color(t.muted).child(summary));
    }
    const inner = this.renderItem(row.item, t, null, false);
    return row.child ? v_flex().pl(22).child(inner) : inner;
  }

  onTimelineItemClick(key, cx) {
    if (key === "e") {
      this.timelineLimit += 30;
      this.timelineScroll.scroll_to_item(0);
      cx.notify();
      return;
    }
    if (String(key).startsWith("p:")) {
      this.toggleProcess(String(key), cx);
      return;
    }
    if (String(key).startsWith("i:")) {
      const item = this.items[Number(String(key).slice(2))];
      if (item) {
        this.selectedItemId = item.id;
        cx.notify();
      }
    }
  }

  timelineView(cx, t) {
    if (this.previewLoading) {
      return v_flex().flex_1().min_h(0).px(20).py(14).child(div().text_size(12).text_color(t.dim).child("正在读取预览…"));
    }
    if (!this.items.length) {
      return v_flex().flex_1().min_h(0).px(20).py(14).child(div().text_size(12).text_color(t.dim).child("暂无可用预览；可以点击连接，让 Agent 恢复该会话。"));
    }
    const rows = this.buildTimelineRows();
    return v_flex()
      .relative()
      .flex_1()
      .w_full()
      .min_h(0)
      .child(
        list("cip-timeline-list", rows.length, (index) => rows[index].key, (index) => this.renderTimelineRow(rows[index], t))
          .track_scroll(this.timelineScroll)
          .on_item_click((key, cx) => this.onTimelineItemClick(key, cx)),
      )
      .child(Scrollbar.vertical("cip-timeline-list").absolute().inset_0());
  }

  rightPanel(cx, t) {
    if (!this.selected) {
      return v_flex()
        .flex_1()
        .h_full()
        .items_center()
        .justify_center()
        .gap(8)
        .child(div().text_size(16).font_medium().child("Chat in Herdr"))
        .child(div().text_size(12.5).text_color(t.dim).child("从左侧选择一个对话查看预览；发送消息或点击连接后才会启动 Agent。"));
    }
    const session = this.selected;
    const key = this.selectedKey;
    const status = this.live[key];
    const connected = status === "connected" || status === "working" || status === "connecting";
    const badgeColor = status === "connected" ? (t.done ?? "#22a06b") : status === "working" ? t.accent : status === "error" ? (t.blocked ?? "#d14343") : t.muted;
    const selectedItem = this.selectedItemId ? this.items.find((item) => item.id === this.selectedItemId) : null;

    return v_flex()
      .flex_1()
      .min_w(0)
      .min_h(0)
      .h_full()
      .child(
        h_flex()
          .h(48)
          .px(16)
          .gap(10)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(div().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().truncate().text_size(14).font_medium().child(String(session.title || session.id)))
          .child(div().text_size(11).text_color(badgeColor).child(statusLabel(status)))
          .when(!connected, (el) => el.child(this.button("cip-connect", "连接", () => this.connectSelected(cx), false, t)))
          .child(this.button("cip-refresh", "刷新", () => this.refresh(cx), false, t)),
      )
      .when(Boolean(selectedItem), (el) =>
        el.child(
          h_flex()
            .h(28)
            .px(16)
            .gap(10)
            .items_center()
            .border_b(1)
            .border_color(t.border)
            .child(div().flex_1().text_size(11).text_color(t.dim).child("已选消息"))
            .child(div().text_size(11).cursor_pointer().on_click((_event, cx) => cx.write_to_clipboard(String(selectedItem.text ?? ""))).child("复制"))
            .child(div().text_size(11).cursor_pointer().on_click((_event, cx) => cx.write_to_clipboard(String(selectedItem.text ?? ""))).child("复制 Markdown"))
            .child(div().text_size(11).text_color(t.dim).cursor_pointer().on_click((_event, cx) => { this.selectedItemId = null; cx.notify(); }).child("取消")),
        ),
      )
      .child(this.timelineView(cx, t))
      .when(Boolean(this.error), (el) => el.child(div().px(16).pb(6).text_size(11.5).text_color(t.blocked ?? "#d14343").child(this.error)))
      .when(Boolean(this.ask), (el) => el.child(this.renderAsk(cx, t)))
      .when(Boolean(this.plan), (el) => el.child(this.renderPlan(cx, t)))
      .when(Boolean(this.goalOpen), (el) => el.child(this.renderGoal(cx, t)))
      .child(
        v_flex()
          .p(12)
          .gap(6)
          .child(
            v_flex()
              .p(8)
              .gap(6)
              .rounded(12)
              .border_1()
              .border_color(t.border)
              .bg(t.popover)
              .child(Input.new(this.composer).min_h(40).text_size(14).line_height("22px"))
              .when(this.attachments.length > 0, (el) =>
                el.child(
                  h_flex()
                    .gap(6)
                    .flex_wrap()
                    .children(
                      this.attachments.map((path, index) =>
                        h_flex()
                          .id(`cip-att-${index}`)
                          .h(22)
                          .px(7)
                          .gap(4)
                          .items_center()
                          .rounded(6)
                          .bg(t.raised)
                          .text_size(11)
                          .cursor_pointer()
                          .on_click(() => this.removeAttachment(index, cx))
                          .child(`${fileName(path)} ×`),
                      ),
                    ),
                ),
              )
              .when(this.modelMenu, (el) =>
                el.child(
                  v_flex()
                    .max_h(180)
                    .overflow_y_scrollbar()
                    .gap(2)
                    .children(
                      this.models.length
                        ? this.models.slice(0, 30).map((model, index) =>
                            this.button(
                              `cip-model-${index}`,
                              String(model.name || model.id),
                              () => this.setControl("set_model", { modelId: model.id }, cx),
                              model.id === this.modelId,
                              t,
                            ),
                          )
                        : [div().text_size(11).text_color(t.dim).child("正在读取模型…")],
                    ),
                ),
              )
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .child(this.button("cip-attach-btn", "＋", () => this.pickAttachments(cx), false, t))
                  .child(
                    this.button(
                      "cip-model-btn",
                      `模型 ${this.modelId ? String((this.models.find((m) => m.id === this.modelId) || {}).name || this.modelId) : "默认"} ▾`,
                      () => {
                        this.modelMenu = !this.modelMenu;
                        if (!this.models.length) this.loadModels(cx);
                        cx.notify();
                      },
                      false,
                      t,
                    ),
                  )
                  .child(this.button("cip-thinking-btn", `推理 ${this.thinking || "默认"}`, () => this.cycleThinking(cx), false, t))
                  .child(this.button("cip-perm-btn", `权限 ${this.permission || "默认"}`, () => this.cyclePermission(cx), false, t))
                  .child(this.button("cip-plan-btn", "计划", () => this.togglePlan(cx), this.permission === "plan", t))
                  .child(this.button("cip-goal-btn", "目标", () => this.toggleGoal(cx), this.goalOpen, t))
                  .child(div().flex_1().text_size(11).text_color(t.dim).child(`本机 · ${session.projectName || ""}`))
                  .child(
                    h_flex()
                      .id("cip-send")
                      .w(30)
                      .h(30)
                      .rounded(15)
                      .items_center()
                      .justify_center()
                      .bg(this.live[key] === "working" ? t.blocked ?? "#d14343" : this.composer.value().trim() && !this.sending ? t.foreground : t.raised)
                      .text_color(this.live[key] === "working" ? t.background : this.composer.value().trim() && !this.sending ? t.background : t.dim)
                      .cursor_pointer()
                      .on_click((_event, cx) => (this.live[key] === "working" ? this.stopSelected(cx) : this.send(cx)))
                      .child(this.live[key] === "working" ? "■" : this.sending ? "…" : "↑"),
                  ),
              ),
          ),
      );
  }

  render(cx) {
    const t = theme();
    const ready = this.state === "ready" || this.state === "loading";
    return v_flex()
      .id("chat-in-herdr")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .child(
        h_flex()
          .h(42)
          .px(14)
          .gap(10)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(div().text_size(14).font_semibold().child("Chat in Herdr"))
          .when(this.runtime, (el) => el.child(div().text_size(11).text_color(t.dim).child(`PID ${this.runtime.pid} · 端口 ${this.runtime.port}`)))
          .child(div().flex_1())
          .when(this.state === "error", (el) => el.child(this.button("cip-reconnect", "重新连接", () => this.boot(cx), false, t)))
          .child(div().text_size(11).text_color(ready ? t.muted : this.state === "error" ? (t.blocked ?? "#d14343") : t.dim).child(ready ? "已连接" : this.detail)),
      )
      .when(this.state === "error", (el) => el.child(div().px(16).py(10).text_size(12).text_color(t.blocked ?? "#d14343").child(this.error || "Runtime 连接失败")))
      .child(h_flex().flex_1().min_w(0).min_h(0).child(this.sidebar(cx, t)).child(this.rightPanel(cx, t)));
  }
}
