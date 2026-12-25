// P1 minimal native page: connects to the single chat-in-herdr Runtime and
// starts it through Herdr Core when no valid instance exists yet.
import { Buffer } from "buffer";
import { WebSocket } from "websocket";
import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { appHome, hc, readTextFile, theme } from "herdr";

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

export default class ChatInHerdr extends View {
  init(_props, cx) {
    this.state = "starting";
    this.detail = "正在连接本地 Runtime…";
    this.runtime = null;
    this.ws = null;
    this.status = null;
    this.error = null;
    this.pinging = false;
    this.cx = cx;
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
    };
  }

  async readRecord(stateDir) {
    return parseJson(await readTextFile(`${stateDir}/runtime.json`));
  }

  async connect(record) {
    const ws = await WebSocket.connect(`ws://127.0.0.1:${record.port}/`);
    await ws.write(JSON.stringify({ t: "hello", v: PROTOCOL, token: record.token, client: "mod" }));
    const welcome = parseJson(await this.readMessage(ws));
    if (!welcome || welcome.t !== "welcome") {
      await ws.close();
      throw new Error("Runtime 拒绝了连接");
    }
    return { ws, welcome };
  }

  async readMessage(ws) {
    const raw = await ws.read();
    return typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8");
  }

  async request(op, extra = {}) {
    if (!this.ws) throw new Error("Runtime 未连接");
    const id = `m${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    await this.ws.write(JSON.stringify({ t: "req", id, op, ...extra }));
    for (;;) {
      const msg = parseJson(await this.readMessage(this.ws));
      if (!msg || msg.t !== "res" || msg.id !== id) continue;
      if (!msg.ok) throw new Error(msg.error?.message ?? `${op} 失败`);
      return msg.data;
    }
  }

  async boot(cx) {
    this.state = "starting";
    this.error = null;
    this.detail = "正在连接本地 Runtime…";
    cx.notify();
    const cfg = await this.config();
    try {
      let record = await this.readRecord(cfg.stateDir);
      let connected = null;
      if (record) {
        try {
          connected = await this.connect(record);
        } catch {
          connected = null;
        }
      }
      if (!connected) {
        this.detail = "正在启动本地 Runtime…";
        cx.notify();
        const started = await hc([
          "run", "--bg", "--json", "--no-parent",
          "--name", cfg.name,
          "--label", "chat-in-herdr.role=runtime",
          "--", cfg.node, cfg.runtime, "serve", "--state-dir", cfg.stateDir,
        ]);
        const deadline = Date.now() + 15000;
        while (Date.now() < deadline) {
          record = await this.readRecord(cfg.stateDir);
          if (record) {
            try {
              connected = await this.connect(record);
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
      this.welcome = connected.welcome;
      this.status = await this.request("status");
      this.state = "ready";
      this.detail = "已连接";
    } catch (error) {
      this.error = messageOf(error);
      this.state = "error";
      this.detail = "连接失败";
    }
    cx.notify();
  }

  refresh(cx) {
    cx.spawn(async (cx) => {
      await this.boot(cx);
    });
  }

  ping(cx) {
    if (this.pinging || !this.ws) return;
    this.pinging = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const out = await this.request("ping");
        this.status = { ...(this.status ?? {}), lastPing: out?.now ?? null };
        this.error = null;
      } catch (error) {
        this.error = messageOf(error);
      }
      this.pinging = false;
      cx.notify();
    });
  }

  render(cx) {
    const t = theme();
    const ready = this.state === "ready";
    const button = (id, label, onClick) =>
      h_flex()
        .id(id)
        .h(30)
        .px(12)
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(t.border)
        .bg(t.raised)
        .text_color(t.foreground)
        .text_size(12)
        .cursor_pointer()
        .hover((s) => s.opacity(0.86))
        .on_click(onClick)
        .child(label);

    return v_flex()
      .id("chat-in-herdr")
      .size_full()
      .min_h(0)
      .bg(t.background)
      .text_color(t.foreground)
      .p(28)
      .gap(14)
      .child(
        h_flex()
          .items_center()
          .gap(10)
          .child(div().text_size(22).font_semibold().child("Chat in Herdr"))
          .child(div().px(8).py(2).rounded(6).bg(ready ? t.solid : t.raised).text_color(ready ? t.solid_foreground : t.muted).text_size(11).child(ready ? "已连接" : this.detail)),
      )
      .child(div().text_size(13).text_color(t.muted).child("P1 Runtime 连接检查。后续阶段将在这里接入项目、历史与实时对话。"))
      .child(
        v_flex()
          .id("runtime-card")
          .gap(6)
          .p(16)
          .rounded(12)
          .border_1()
          .border_color(t.border)
          .bg(t.popover)
          .child(div().text_size(12).text_color(t.dim).child("Runtime"))
          .child(div().text_size(13).child(`状态：${this.detail}`))
          .child(div().text_size(12).text_color(t.muted).child(this.runtime ? `PID ${this.runtime.pid} · 端口 ${this.runtime.port} · 协议 v${this.runtime.protocol}` : "尚未获取实例信息"))
          .child(div().text_size(12).text_color(t.muted).child(this.status ? `已连接客户端 ${this.status.clients ?? "-"} · 最近 Ping ${this.status.lastPing ?? "-"}` : "尚未取得 Runtime 状态"))
          .when(!!this.error, (el) => el.child(div().text_size(12).text_color("#d14343").child(this.error))),
      )
      .child(
        h_flex()
          .gap(8)
          .child(button("cip-reconnect", "重新连接", () => this.refresh(cx)))
          .child(button("cip-ping", this.pinging ? "Ping 中…" : "Ping Runtime", () => this.ping(cx))),
      );
  }
}
