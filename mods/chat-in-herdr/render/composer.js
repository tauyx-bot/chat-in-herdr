// DSH-style composer: one rounded card, a quiet toolbar row and popover menus
// for model / reasoning / permission. Nothing here talks to agents directly.
import { div, image } from "gpui-kit";
import { h_flex, v_flex, Input, Textarea } from "gpui-base";
import { T, F, R, COLUMN, fileName } from "./tokens.js";
import { icon, iconBtn, spinner, menuShell, menuItem, popover, linkBtn, tabIndex, isActivationKey } from "./ui.js";

export const AGENT_CAPS = {
  codex: { models: true, thinking: true, permission: true, plan: true, goal: true },
  pi: { models: true, thinking: true, permission: false, plan: false, goal: false },
  cursor: { models: true, thinking: false, permission: false, plan: false, goal: false },
};

const PERMISSIONS = [
  ["auto", "自动"],
  ["read-only", "只读"],
  ["full", "完全访问"],
];

export const COMMANDS_BY_AGENT = {
  codex: [
    { name: "plan", label: "计划模式", hint: "进入或退出计划模式", action: "plan" },
    { name: "goal", label: "设置目标", hint: "给当前对话设定持续目标", action: "goal" },
    { name: "model", label: "切换模型", hint: "选择模型和推理强度", action: "model" },
  ],
  pi: [
    { name: "model", label: "切换模型", hint: "选择 Pi 模型", action: "model" },
    { name: "compact", label: "压缩上下文", hint: "让 Pi 压缩当前上下文" },
  ],
  cursor: [],
};

export function commandsFor(agent, query) {
  const list = COMMANDS_BY_AGENT[agent] || [];
  const q = String(query || "").toLowerCase();
  return q ? list.filter((item) => item.name.startsWith(q) || item.label.includes(q)) : list;
}

const THINKING_LABEL = {
  minimal: "极简",
  low: "轻度",
  medium: "中度",
  high: "高度",
  xhigh: "超高",
};

function machineLabel(view) {
  const found = view.machines.find((m) => m.name === view.activeMachine);
  return String((found && (found.label || found.name)) || view.activeMachine || "本机");
}

export function thinkingLabel(level) {
  if (!level) return "推理";
  return THINKING_LABEL[level] ?? String(level);
}

export function permissionLabel(mode) {
  if (!mode) return "权限";
  const found = PERMISSIONS.find(([id]) => id === mode);
  return found ? found[1] : mode === "plan" ? "计划" : String(mode);
}

function modelLabel(view) {
  if (!view.modelId) return "选择模型";
  const found = view.models.find((m) => m.id === view.modelId);
  return String((found && (found.name || found.id)) || view.modelId);
}

function thinkingLevels(view) {
  if (!view.modelId) return [];
  const model = view.models.find((m) => m.id === view.modelId);
  return model && Array.isArray(model.reasoning) && model.reasoning.length ? [...new Set(model.reasoning.filter(level => typeof level === "string" && level))] : [];
}

function chip(id, label, opts = {}) {
  return h_flex()
    .id(id)
    .tab_index(tabIndex(id))
    .h(28)
    .px(8)
    .gap(4)
    .items_center()
    .rounded(R.sm)
    .cursor_pointer()
    .when(opts.active, (el) => el.bg(T.blueSoft))
    .when(opts.warn, (el) => el.bg(T.warnSoft))
    .hover((s) => s.bg(opts.active ? T.blueSoft : opts.warn ? T.warnSoft : T.hover))
    .when(Boolean(opts.onClick), (el) => el.on_click((_e, cx) => opts.onClick(cx)).on_key_down((e, cx) => { if (isActivationKey(e)) { opts.onClick(cx); cx.stop_propagation(); } }))
    .when(Boolean(opts.icon), (el) => el.child(icon(opts.icon, 14, opts.warn ? T.amber : opts.active ? T.blue : T.ink3)))
    .child(
      div()
        .text_size(F.sm)
        .line_height(`${F.smLh}px`)
        .font_medium()
        .text_color(opts.warn ? T.amber : opts.active ? T.blue : T.ink2)
        .child(label),
    )
    .when(Boolean(opts.chevron), (el) => el.child(icon("chevron-down", 12, opts.active ? T.blue : T.caption)));
}

function attachButton(view, cx) {
  return h_flex()
    .id("cip-attach-btn")
    .w(32)
    .h(32)
    .rounded_full()
    .items_center()
    .justify_center()
    .bg(T.control)
    .cursor_pointer()
    .hover((s) => s.bg(T.hover))
    .tooltip(view.permission === "full" ? "完全访问已开启" : "附件与设置")
    .child(icon("plus", 16, view.permission === "full" ? T.amber : T.ink));
}

function attachmentChips(view, cx) {
  return h_flex().w_full().px(14).pt(10).gap(6).flex_wrap().children(
    (view.attachments || []).map((path, index) =>
      view.thumbnails?.get(path)?.path ? h_flex().id(`photo-${index}`).items_start()
        .child(image(view.thumbnails.get(path).path).size(108).rounded(8))
        .child(iconBtn(`remove-photo-${index}`, "x", c => view.removeAttachment(index, c), { tip: "移除图片" })) :
      h_flex()
        .id(`cip-att-${index}`)
        .tab_index(tabIndex(`cip-att-${index}`))
        .h(24)
        .px(8)
        .gap(4)
        .items_center()
        .rounded(R.sm)
        .bg(T.control)
        .cursor_pointer()
        .hover((s) => s.bg(T.hover))
        .on_click((_e, c) => view.removeAttachment(index, c))
        .focus((el) => el.border_2().border_color(T.blue))
        .on_key_down((e, c) => { if (isActivationKey(e)) { view.removeAttachment(index, c); c.stop_propagation(); } })
        .child(icon("image", 12, T.ink3))
        .child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink2).child(fileName(path)))
        .child(icon("x", 10, T.ink3)),
    ),
  );
}

function modelMenu(view) {
  const items = view.models.length
    ? view.models.map((model) =>
        menuItem(
          `cip-model-${model.id}`,
          String(model.name || model.id),
          model.id === view.modelId,
          (c) => {
            view.setControl("set_model", { modelId: model.id }, c);
          },
        ),
      )
    : [
        div().px(8).py(6).text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child(view.modelsLoading ? "正在读取…" : view.modelsError || "没有可用模型"),
      ];
  if (!view.modelsLoading) items.push(menuItem("cip-model-load", "刷新模型", false, () => { view.loadModels(true); view.changed(); }));
  return menuShell(286).bg(T.bg).rounded(16).p(7).shadow_md()
    .when(Boolean(view.modelId), el => el.child(menuItem("cip-model-back", "‹ 返回模型与思考档位", false, () => {
      view.modelListOpen = false;
      view.changed();
    })))
    .child(v_flex().max_h(288).overflow_y_scrollbar().children(items));
}

function modelPicker(view) {
  const levels = thinkingLevels(view);
  if (view.modelListOpen || !levels.length) return modelMenu(view);
  const model = view.models.find(entry => entry.id === view.modelId);
  const current = levels.includes(view.thinking) ? view.thinking : model?.defaultReasoning;
  const choose = (level, cx) => view.setControl("set_thinking", { level }, cx);
  const panel = menuShell(286).rounded(18).bg(T.bg).shadow_md().px(14).py(14).gap(4).items_center()
    .when(levels.length > 0, el => el.child(div().text_size(16).font_semibold().text_color(T.blue)
      .child(levels.includes(current) ? thinkingLabel(current) : "选择思考档位")))
    .child(chip("cip-open-model-list", modelLabel(view), { chevron: true, onClick: () => {
      view.modelListOpen = true;
      view.changed();
    } }));
  return panel.child(h_flex().w_full().mt(7).min_h(36).px(3).items_center().rounded_full().bg(T.control)
    .children(levels.map((level, index) => {
      const id = `cip-effort-${index}`;
      const active = level === current;
      return h_flex().id(id).tab_index(tabIndex(id)).flex_1().min_w(0).h(36).items_center().justify_center()
        .rounded_full().cursor_pointer().tooltip(thinkingLabel(level)).accessibility_label(thinkingLabel(level))
        .hover(el => el.bg(T.hover)).focus(el => el.border_1().border_color(T.blue))
        .on_click((_event, cx) => choose(level, cx))
        .on_key_down((event, cx) => { if (isActivationKey(event)) { choose(level, cx); cx.stop_propagation(); } })
        .child(div().size(active ? 28 : 5).rounded_full().bg(active ? T.bg : T.caption)
          .when(active, el => el.border_1().border_color(T.line2).shadow_xs()));
    })));
}

function permissionMenu(view) {
  const items = PERMISSIONS.map(([mode, label]) =>
    menuItem(
      `cip-perm-${mode}`,
      label,
      view.permission === mode,
      (c) => {
        view.permMenuOpen = false;
        view.toolsOpen = false;
        if (mode === "full") view.permConfirm = "full";
        else view.setControl("set_permission_mode", { mode }, c);
        view.changed();
      },
    ),
  );
  return menuShell(160).children(items);
}

function sendButton(view, cx) {
  const key = view.selectedKey;
  const working = view.live[key] === "working";
  const offline = !view.ws || view.reconnecting;
  const hasText = String(view.composer.value() ?? "").trim().length > 0 || (view.attachments || []).length > 0;
  if (working && !hasText) {
    return h_flex()
      .id("cip-send")
      .w(32)
      .h(32)
      .rounded_full()
      .items_center()
      .justify_center()
      .bg("#191919")
      .cursor_pointer()
      .hover((s) => s.opacity(0.9))
      .tooltip("停止")
      .on_click((_e, c) => view.stopSelected(c))
      .child(div().w(10).h(10).rounded(2).bg(T.white));
  }
  if (!hasText || offline) {
    return h_flex()
      .id("cip-send")
      .w(32)
      .h(32)
      .rounded_full()
      .items_center()
      .justify_center()
      .when(offline, (el) => el.opacity(0.4))
      .bg("#191919").opacity(0.45).child(icon("arrow-up", 16, "#ffffff"));
  }
  return h_flex()
    .id("cip-send")
    .w(32)
    .h(32)
    .rounded_full()
    .items_center()
    .justify_center()
    .bg("#191919")
    .cursor_pointer()
    .hover((s) => s.opacity(0.9))
    .tooltip("发送")
    .on_click((_e, c) => view.send(c))
    .child(icon("arrow-up", 16, T.white));
}

function toolbar(view, cx) {
  const caps = AGENT_CAPS[view.activeAgent] || AGENT_CAPS.codex;
  const close = () => { view.toolsOpen = false; view.toolsPage = null; view.changed(); };
  const action = (id, label, fn) => menuItem(`tools-${id}`, label, false, c => { close(); fn(c); });
  const page = (name, label) => menuItem(`tools-${name}`, label, false, () => { view.toolsPage = name; view.changed(); });
  const menu = menuShell(220).child(action("attach", "添加照片和文件", c => view.pickAttachments(c)))
    .when(caps.permission, el => el.child(page("permission", `权限 · ${permissionLabel(view.permission)}`)))
    .when(caps.plan, el => el.child(action("plan", view.permission === "plan" ? "退出计划模式" : "计划模式", c => view.togglePlan(c))))
    .when(caps.goal, el => el.child(action("goal", "目标", c => view.toggleGoal(c))))
    .when(view.usage?.limit > 0, el => el.child(div().px(9).py(6).text_size(12).text_color(T.ink3).child(`上下文用量 ${Math.round(view.usage.used / view.usage.limit * 100)}%`)));
  const content = view.toolsPage === "permission" ? permissionMenu(view) : menu;
  const left = [popover("cip-tools", "bottom_left", view.toolsOpen, open => {
    view.toolsOpen = open; view.toolsPage = null; view.changed();
  }, attachButton(view, cx), content)];
  const levels = thinkingLevels(view);
  const effort = levels.includes(view.thinking) ? view.thinking : view.models.find(m => m.id === view.modelId)?.defaultReasoning;
  const modelTrigger = h_flex().id("cip-model-btn").max_w(280).min_w(0).h(30).px(10).gap(5).items_center()
    .rounded_full().cursor_pointer().hover(s => s.bg(T.control)).when(view.modelMenuOpen, el => el.bg(T.control))
    .child(div().min_w(0).truncate().text_size(F.sm).text_color(T.ink).child(modelLabel(view)))
    .when(levels.includes(effort), el => el.child(div().flex_none().text_size(F.sm).text_color(T.ink3).child(thinkingLabel(effort))))
    .child(icon("chevron-down", 12, T.ink3));
  const picker = popover("cip-model-menu", "bottom_right", view.modelMenuOpen, open => {
    view.modelMenuOpen = open;
    view.modelListOpen = false;
    view.changed();
  }, modelTrigger, view.modelMenuOpen ? modelPicker(view) : div());
  const right = [picker];
  right.push(sendButton(view, cx));
  return h_flex().w_full()
    .min_h(44)
    .px(10)
    .pb(8)
    .pt(2)
    .gap(8)
    .items_center()
    .flex_wrap()
    .children(left)
    .child(div().flex_1().min_w(4))
    .children(right);
}

/** The composer card plus the quiet caption line below it. */
function queueRows(view, cx) {
  const state = view.stateByKey && view.stateByKey[view.selectedKey];
  const queue = state && Array.isArray(state.queue) ? state.queue : [];
  if (!queue.length) return null;
  return v_flex()
    .w_full()
    .gap(2)
    .pb(6)
    .children(
      queue.map((entry) =>
        h_flex()
          .h(28)
          .px(8)
          .gap(4)
          .items_center()
          .rounded(R.sm)
          .bg(T.control)
          .child(icon("clock", 12, T.ink3))
          .child(div().flex_1().min_w(0).truncate().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(String(entry.text || "") || "图片"))
          .when(entry.attachments > 0, (el) => el.child(icon("image", 12, T.ink3)).child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(String(entry.attachments))))
          .child(linkBtn(`q-edit-${entry.id}`, "编辑", (c) => view.editQueued(entry.id, c), T.ink3))
          .child(linkBtn(`q-now-${entry.id}`, state && state.phase === "working" ? "置顶" : "立即发送", (c) => view.queueAction("promote", entry.id, undefined, c), T.ink3))
          .child(linkBtn(`q-del-${entry.id}`, "删除", (c) => view.queueAction("remove", entry.id, undefined, c), T.ink3)),
      ),
    );
}

function fileMenu(view, cx) {
  const menu = view.fileMenu;
  if (!menu || !menu.items.length) return null;
  return v_flex()
    .w_full()
    .max_h(240)
    .mb(6)
    .p(4)
    .rounded(R.md)
    .border_1()
    .border_color(T.line2)
    .bg(T.menu)
    .shadow_md()
    .overflow_y_scrollbar()
    .children(
      menu.items.slice(0, 12).map((path, index) =>
        h_flex()
          .h(28)
          .px(8)
          .gap(6)
          .items_center()
          .rounded(R.sm)
          .when(index === (view.menuIndex || 0), (el) => el.bg(T.hover))
          .cursor_pointer()
          .hover((s) => s.bg(T.hover))
          .on_click((_e, c) => view.pickFileMenuItem(String(path), c))
          .child(icon("file-text", 12, T.ink3))
          .child(div().flex_1().min_w(0).truncate().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(String(path))),
      ),
    );
}

function commandMenu(view, cx) {
  const menu = view.commandMenu;
  if (!menu || !menu.items || !menu.items.length) return null;
  return v_flex()
    .w_full()
    .mb(6)
    .p(4)
    .rounded(R.md)
    .border_1()
    .border_color(T.line2)
    .bg(T.menu)
    .shadow_md()
    .children(
      menu.items.slice(0, 10).map((item, index) =>
        h_flex()
          .id(`cip-cmd-${item.name}`)
          .h(32)
          .px(8)
          .gap(8)
          .items_center()
          .rounded(R.sm)
          .when(index === (view.menuIndex || 0), (el) => el.bg(T.hover))
          .cursor_pointer()
          .hover((s) => s.bg(T.hover))
          .on_click((_e, c) => view.pickCommandMenuItem(item, c))
          .child(div().w(92).text_size(F.sm).line_height(`${F.smLh}px`).font_medium().text_color(T.ink).child(`/${item.name}`))
          .child(div().flex_1().min_w(0).truncate().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(item.label + (item.hint ? ` · ${item.hint}` : ""))),
      ),
    );
}

function activity(view) {
  const phase = view.live[view.selectedKey];
  const state = view.stateByKey[view.selectedKey];
  if (view.reconnecting) return "正在重新连接…";
  if (view.ask) return view.ask.kind === "approval" ? "等待审批" : "等待回答";
  if (phase === "connecting") return "正在连接…";
  if (phase !== "working" && state?.phase !== "working") return "";
  const items = state?.items ?? view.items;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === "user" || item.turnDone) break;
    if (item.kind === "tool" && item.status === "running") {
      const label = { command: "运行命令", edit: "修改文件", read: "读取文件", search: "搜索内容", web: "联网查询" }[item.category];
      return `正在${label || "调用工具"}…`;
    }
    if (item.kind === "thinking") return "正在思考…";
    if (item.kind === "assistant" && item.messagePhase !== "commentary") return "正在生成回复…";
  }
  return "正在处理…";
}

export function renderComposer(view, cx) {
  const status = activity(view);
  const attachments = (view.attachments || []).length;
  const card = v_flex()
    .w_full()
    .rounded(24)
    .bg(T.bg)
    .border_1()
    .border_color(view.composerFocused ? T.line3 : T.line2)
    .shadow_xs()
    .when(attachments > 0, (el) => el.child(attachmentChips(view, cx)))
    .child(
      Textarea.new(view.composer)
        .w_full()
        .px(16)
        .pt(10)
        .pb(4)
        .text_size(F.body)
        .line_height(`${F.bodyLh}px`)
        .text_color(T.ink)
        .bg(T.bg),
    )
    .child(toolbar(view, cx));
  let wrap = v_flex()
    .w_full()
    .max_w(COLUMN)
    .px(24)
    .pb(10)
    .pt(4)
    .child(h_flex().h(36).flex_none().items_center().px(10).gap(8)
      .when(Boolean(status), el => el.child(spinner(13, T.ink3))
        .child(div().text_size(F.sm).text_color(T.ink3).child(status))))
    .key_context(view.composerContext())
    .on_action("cih_send", (_e, c) => {
      if (view.fileMenu || view.commandMenu) view.pickActiveMenu(c);
      else if (!String(view.composer.value() ?? "").trim() && view.ask) view.askEnter(c);
      else view.send(c);
    })
    .on_action("cih_menu_tab", (_e, c) => view.pickActiveMenu(c))
    .on_action("cih_newline", (_e, c) => view.insertNewline(c))
    .on_action("cih_queue", (_e, c) => view.queueCurrent(c))
    .on_action("cih_recall_prev", (_e, c) => view.recallHistory(-1, c))
    .on_action("cih_recall_next", (_e, c) => view.recallHistory(1, c))
    .on_action("cih_ask_1", (_e, c) => view.askPick(0, c))
    .on_action("cih_ask_2", (_e, c) => view.askPick(1, c))
    .on_action("cih_ask_3", (_e, c) => view.askPick(2, c))
    .on_action("cih_ask_4", (_e, c) => view.askPick(3, c))
    .on_action("cih_ask_5", (_e, c) => view.askPick(4, c))
    .on_action("cih_ask_6", (_e, c) => view.askPick(5, c))
    .on_action("cih_ask_7", (_e, c) => view.askPick(6, c))
    .on_action("cih_ask_8", (_e, c) => view.askPick(7, c))
    .on_action("cih_ask_9", (_e, c) => view.askPick(8, c))
    .on_drop((event, c) => view.addDroppedFiles(event?.paths, c))
    .when(Boolean(commandMenu(view, cx)), (el) => el.child(commandMenu(view, cx)))
    .when(Boolean(fileMenu(view, cx)), (el) => el.child(fileMenu(view, cx)))
    .when(Boolean(queueRows(view, cx)), (el) => el.child(queueRows(view, cx)))
    .child(card);
  return h_flex().w_full().justify_center().child(wrap);
}
