// DSH-style composer: one rounded card, a quiet toolbar row and popover menus
// for model / reasoning / permission. Nothing here talks to agents directly.
import { div, image } from "gpui-kit";
import { h_flex, v_flex, Input, Textarea } from "gpui-base";
import { T, F, R, columns, fileName } from "./tokens.js";
import { icon, iconBtn, spinner, menuShell, menuItem, popover, linkBtn, tabIndex, isActivationKey } from "./ui.js";
import { AGENTS } from './sidebar.js';

export const AGENT_CAPS = {
  codex: { models: true, thinking: true, permission: true, plan: true, goal: true },
  pi: { models: true, thinking: true, permission: false, plan: false, goal: false },
  cursor: { models: true, thinking: false, permission: false, plan: false, goal: false },
};

const PERMISSIONS = [
  ["auto", "工作区内修改"],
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
  if (!mode) return "默认权限";
  const found = PERMISSIONS.find(([id]) => id === mode);
  return found ? found[1] : mode === "plan" ? "计划" : String(mode);
}

function modelLabel(view) {
  if (!view.modelId) return "选择模型";
  const found = view.models.find((m) => m.id === view.modelId);
  const label = String(found?.name || view.modelId);
  return label.length > 30 && label.includes('/') ? label.split('/').pop() : label;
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
  return h_flex().w_full().px(14).pt(10).gap(6).flex_wrap().max_h(Math.min(150, view.height * 0.23)).overflow_y_scrollbar().children(
    (view.attachments || []).map((path, index) =>
      view.thumbnails?.get(path)?.path ? h_flex().id(`photo-${index}`).items_start()
        .child(div().id(`preview-photo-${index}`).cursor_pointer().tooltip(fileName(path)).on_click(() => view.openImage(view.attachments, index))
          .child(image(view.thumbnails.get(path).path).size(76).rounded(8)))
        .child(iconBtn(`remove-photo-${index}`, "x", c => view.removeAttachment(index, c), { tip: "移除图片" })) :
      h_flex()
        .id(`cip-att-${index}`)
        .max_w(222)
        .tooltip(fileName(path))
        .tab_index(tabIndex(`cip-att-${index}`))
        .h(24)
        .px(8)
        .gap(4)
        .items_center()
        .rounded(R.sm)
        .bg(T.control)
        .cursor_pointer()
        .hover((s) => s.bg(T.hover))
        .on_click(() => view.openImage(view.attachments, index))
        .focus((el) => el.border_2().border_color(T.blue))
        .on_key_down((e, c) => { if (isActivationKey(e)) { view.openImage(view.attachments,index); c.stop_propagation(); } })
        .child(icon("image", 12, T.ink3))
        .child(div().min_w(0).truncate().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink2).child(fileName(path)))
        .child(iconBtn(`remove-pending-${index}`, 'x', c => { c.stop_propagation(); view.removeAttachment(index,c); }, { tip:'移除图片', size:12, box:18 })),
    ),
  );
}

export function matchingModels(models, query) {
  const needle = query.trim().toLowerCase();
  return models.filter(m => `${m.name || ''} ${m.id} ${m.provider || ''}`.toLowerCase().includes(needle));
}

function modelPicker(view) {
  const levels = thinkingLevels(view);
  const searchable = view.models.length > 6;
  const matches = matchingModels(view.models, searchable ? view.modelSearch.value() : '');
  const model = view.models.find(entry => entry.id === view.modelId);
  const current = levels.includes(view.thinking) ? view.thinking : model?.defaultReasoning;
  const choose = (level, cx) => view.setControl("set_thinking", { level }, cx);
  const heading = text => div().px(8).py(5).text_size(F.cap).text_color(T.ink3).child(text);
  const panel = menuShell(300).p(8).gap(4)
    .child(h_flex().items_center().justify_between().child(heading('模型'))
      .child(view.modelsLoading || view.modelPending ? spinner(14, T.blue) : iconBtn('refresh-models','rotate', () => view.loadModels(true), { tip:'刷新模型', size:14 })))
    .when(searchable, el => el.child(Input.new(view.modelSearch).w_full().h(30).px(8).text_size(F.sm).rounded(R.sm).bg(T.control).text_color(T.ink)))
    .when(Boolean(view.modelsError), el => el.child(div().px(8).text_size(F.cap).text_color(T.red).child(view.modelsError)))
    .when(!matches.length && !view.modelsError, el => el.child(heading(view.modelsLoading ? '正在读取…' : view.models.length ? '没有匹配的模型' : '没有可用模型')))
    .child(v_flex().max_h(210).overflow_y_scrollbar().children(matches.map(m =>
      menuItem(`model-${m.id}`, String(m.name || m.id), m.id === view.modelId, c => view.setControl('set_model', { modelId:m.id }, c))
        .when(m.id === view.modelId, el => el.bg(T.blueSoft)).tooltip(m.id))));
  if (!levels.length) return panel;
  return panel.child(div().h(1).mx(6).bg(T.line1)).child(heading('思考强度')).child(h_flex().w_full().gap(2).p(3).items_center().rounded(R.sm).bg(T.control)
    .children(levels.map((level, index) => {
      const id = `cip-effort-${index}`;
      const active = level === current;
      return h_flex().id(id).tab_index(tabIndex(id)).flex_1().min_w(0).h(28).items_center().justify_center()
        .rounded(6).cursor_pointer().tooltip(thinkingLabel(level)).accessibility_label(thinkingLabel(level))
        .hover(el => el.bg(T.hover)).focus(el => el.border_1().border_color(T.blue))
        .on_click((_event, cx) => choose(level, cx))
        .on_key_down((event, cx) => { if (isActivationKey(event)) { choose(level, cx); cx.stop_propagation(); } })
        .when(active, el => el.bg(T.bg).shadow_xs())
        .child(div().text_size(F.sm).text_color(active ? T.blue : T.ink2).child(thinkingLabel(level)));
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
        if (mode === "full") view.permConfirm = view.selectedKey;
        else view.setControl("set_permission_mode", { mode }, c);
        view.changed();
      },
    ),
  );
  return menuShell(160).children(items);
}

function sendButton(view, cx, stop = false) {
  const key = view.selectedKey;
  const working = view.live[key] === "working";
  const offline = !view.ws || view.reconnecting;
  const hasText = String(view.composer.value() ?? "").trim().length > 0 || (view.attachments || []).length > 0;
  if (stop) {
    return h_flex()
      .id("cip-stop")
      .w(32)
      .h(32)
      .rounded_full()
      .items_center()
      .justify_center()
      .bg(T.control)
      .when(view.stopping.has(key) || offline, el => el.opacity(0.45))
      .cursor_pointer()
      .hover((s) => s.opacity(0.9))
      .tooltip(view.stopping.has(key) ? "正在停止…" : "停止")
      .on_click((_e, c) => { if (!offline) view.stopSelected(c); })
      .child(div().w(10).h(10).rounded(2).bg(T.ink));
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
      .bg(T.disabledBlue).child(icon("arrow-up", 18, T.white));
  }
  return h_flex()
    .id("cip-send")
    .w(working ? 72 : 32)
    .h(32)
    .gap(5)
    .rounded_full()
    .items_center()
    .justify_center()
    .bg(T.blue)
    .cursor_pointer()
    .hover((s) => s.opacity(0.9))
    .tooltip(working ? "排队发送" : "发送")
    .on_click((_e, c) => view.send(c))
    .child(icon(working ? "clock" : "arrow-up", 18, T.white))
    .when(working, el => el.child(div().text_size(F.sm).text_color(T.white).child('排队')));
}

function workspacePicker(view) {
  const draft = view.selected;
  const label = view.projectLabel(draft)?.title || draft.projectName || (draft.machine === 'local' ? '选择工作目录' : '远端主目录');
  const list = view.workspaceMenu ? view.projects.filter(p => p.available !== false) : [];
  const choices = list.map(g => menuItem(`dir-${g.id}`, g.name, g.workspaceId === draft.workspaceId, () => view.changeWorkspace({ workspaceId:g.workspaceId, projectName:g.name })));
  if (draft.machine === 'local') choices.push(menuItem('choose-local', '选择其他目录…', false, () => {
    view.workspaceMenu = false;
    view.changed();
    view.viewCx.spawn(async () => {
      try { await view.pickWorkspace(); }
      catch (err) { if (view.selected === draft) view.error = String(err.message || err); view.changed(); }
    });
  }));
  const trigger = chip('workspace-trigger', label, { icon: 'folder', chevron: !draft.creating });
  if (draft.creating || draft.created || draft.machine !== 'local') return div().text_size(F.sm).text_color(T.ink3).child(label);
  return popover('choose-workspace', 'top_left', view.workspaceMenu, open => { view.workspaceMenu = open; view.changed(); },
    trigger, menuShell(220).max_h(260).overflow_y_scrollbar().children(choices));
}

function toolbar(view, cx) {
  const caps = AGENT_CAPS[view.activeAgent] || AGENT_CAPS.codex;
  const close = () => { view.toolsOpen = false; view.toolsPage = null; view.changed(); };
  const action = (id, label, fn) => menuItem(`tools-${id}`, label, false, c => { close(); fn(c); });
  const menu = menuShell(220).child(action("attach", "添加照片和文件", c => view.pickAttachments(c)))
    .when(caps.goal && !view.selected.draft, el => el.child(action("goal", "目标", c => view.toggleGoal(c))))
    .when(view.usage?.limit > 0, el => el.child(div().px(9).py(6).text_size(12).text_color(T.ink3).child(`上下文用量 ${Math.round(view.usage.used / view.usage.limit * 100)}%`)));
  const left = [popover("cip-tools", "bottom_left", view.toolsOpen, open => {
    view.toolsOpen = open; view.toolsPage = null; view.changed();
  }, attachButton(view, cx), menu)];
  if (caps.permission) left.push(popover('permission', 'bottom_left', view.permMenuOpen, open => { view.permMenuOpen = open; view.changed(); },
    chip('permission-trigger', permissionLabel(view.permission === 'plan' ? null : view.permission), { icon: 'shield', warn: view.permission === 'full', chevron: true }), permissionMenu(view)));
  if (caps.plan) left.push(chip('plan', '计划', { icon: 'list-checks', active: view.permission === 'plan', onClick: c => view.togglePlan(c) }));
  if (view.selected.draft && !view.selected.creating && !view.selected.created) {
    const name = AGENTS.find(([id]) => id === view.activeAgent)?.[1];
    left.push(popover('select-agent', 'top_left', view.agentMenu, open => { view.agentMenu = open; view.changed(); },
      chip('agent-trigger', name, { icon: `providers/${view.activeAgent}`, chevron: true }), menuShell(144).children(AGENTS.map(([id, label]) =>
        menuItem(`choose-${id}`, label, id === view.activeAgent, () => view.chooseAgent(id))))));
  }
  const levels = thinkingLevels(view);
  const effort = levels.includes(view.thinking) ? view.thinking : view.models.find(m => m.id === view.modelId)?.defaultReasoning;
  const working = view.live[view.selectedKey] === 'working';
  const available = view.width - (view.narrow || view.sidebarCollapsed ? 0 : view.sidebarWidth);
  const modelTrigger = h_flex().id("cip-model-btn").tooltip(view.modelId || modelLabel(view)).max_w(Math.max(86, Math.min(280, available - (working ? 256 : 190)))).min_w(0).h(30).px(10).gap(5).items_center()
    .rounded_full().cursor_pointer().hover(s => s.bg(T.control)).when(view.modelMenuOpen, el => el.bg(T.control))
    .child(div().min_w(0).truncate().text_size(F.sm).text_color(T.ink).child(modelLabel(view)))
    .when(levels.includes(effort), el => el.child(div().flex_none().text_size(F.sm).text_color(T.ink3).child(thinkingLabel(effort))))
    .child(icon("chevron-down", 12, T.ink3));
  const picker = popover("cip-model-menu", "bottom_right", view.modelMenuOpen, open => {
    view.modelMenuOpen = open;
    if (!open) view.modelSearch.set_value('');
    view.modelListOpen = false;
    view.changed();
  }, modelTrigger, view.modelMenuOpen ? modelPicker(view) : div());
  const right = [picker];
  if (working) right.push(sendButton(view, cx, true));
  if (working && (view.composer.value().trim() || view.attachments.length)) right.push(div().w(2));
  if (!working || view.composer.value().trim() || view.attachments.length) right.push(sendButton(view, cx));
  return h_flex().w_full()
    .min_h(44)
    .px(10)
    .pb(8)
    .pt(2)
    .gap(4)
    .items_center()
    .flex_wrap()
    .children(left)
    .child(div().flex_1().min_w(4))
    .children(right);
}

/** The composer card plus the quiet caption line below it. */
function queueMenu(view, entry, working, index, count) {
  const id = entry.id;
  const action = (name, label, run) => menuItem(`q-${name}-${id}`, label, false, c => {
    view.queueMenu = null;
    view.changed();
    run(c);
  }, { danger: name === 'del' });
  return popover(`queue-options-${id}`, 'bottom_right', view.queueMenu === id,
    open => { view.queueMenu = open ? id : null; view.changed(); },
    iconBtn(`q-more-${id}`, 'more', null, { tip: '排队消息操作' }),
    menuShell(148).children([
      action('back', '取回到输入框', c => view.editQueued(id, c)),
      ...(index > 0 ? [action('up', '上移', c => view.queueAction('up', id, undefined, c))] : []),
      ...(index + 1 < count ? [action('down', '下移', c => view.queueAction('down', id, undefined, c))] : []),
      action('now', working ? '移到队首' : '立即发送', c => view.queueAction('promote', id, undefined, c)),
      div().h(1).mx(6).bg(T.line1),
      action('del', '移出队列', c => view.queueAction('remove', id, undefined, c)),
    ]));
}

function queueRows(view, cx) {
  const state = view.stateByKey && view.stateByKey[view.selectedKey];
  const queue = state && Array.isArray(state.queue) ? state.queue : [];
  if (!queue.length) return null;
  const edit = view.queueEdits.get(view.selectedKey);
  const paused = (state.phase === 'idle' || state.phase === 'error') && !view.ask && !view.stopping.has(view.selectedKey);
  return v_flex()
    .w_full()
    .gap(2)
    .max_h(Math.min(180, Math.max(76, view.height * 0.24)))
    .overflow_y_scrollbar()
    .pb(6)
    .when(paused, el => el.child(h_flex().h(28).px(6).items_center().gap(6)
      .child(icon('clock', 13, T.caption))
      .child(div().flex_1().text_size(F.cap).text_color(T.caption).child(`队列已暂停 · ${queue.length} 条`))
      .when(!edit && view.ws && !view.reconnecting, row => row.child(linkBtn('cip-resume-queue', '继续发送', c => view.queueAction('resume', '', undefined, c), T.blue)))))
    .children(
      queue.map((entry, index) =>
        edit?.id === entry.id ? h_flex().w_full().px(8).py(4).gap(4).items_center().rounded(R.sm).bg(T.control)
          .child(Textarea.new(edit.input).flex_1().min_w(0).text_size(F.sm).text_color(T.ink))
          .child(edit.saving ? spinner(14, T.ink3) : iconBtn(`q-save-${entry.id}`, 'check', () => view.finishQueueEdit(true), { tip: '保存', color: T.blue }))
          .child(iconBtn(`q-cancel-${entry.id}`, 'x', () => view.finishQueueEdit(false), { tip: '取消编辑' })) :
        h_flex()
          .h(32)
          .flex_none()
          .px(8)
          .gap(4)
          .items_center()
          .rounded(R.sm)
          .bg(view.queueMenu === entry.id ? T.blueSoft : T.control)
          .child(icon("clock", 13, view.queueMenu === entry.id ? T.blue : T.ink3))
          .child(div().flex_1().min_w(0).truncate().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(String(entry.text || "") || "图片"))
          .when(entry.attachments > 0, (el) => el.child(icon("image", 12, T.ink3)).child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(String(entry.attachments))))
          .when(!edit, el => el.child(iconBtn(`q-edit-${entry.id}`, 'pencil', () => view.beginQueueEdit(entry), { tip: '编辑排队消息', size: 14 })))
          .child(queueMenu(view, entry, state.phase === 'working', index, queue.length)),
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

export function activity(view) {
  const phase = view.live[view.selectedKey];
  const state = view.stateByKey[view.selectedKey];
  if (view.reconnecting) return "正在重新连接…";
  if (view.stopping.has(view.selectedKey)) return "正在停止…";
  if (view.askBusy) return "正在提交回答…";
  if (view.ask) return ["approval", "permission"].includes(view.ask.kind) ? "等待审批" : "等待回答";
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
  const queued = queueRows(view, cx);
  const folder = view.selected?.cwd || view.selected?.projectName || '';
  const current = view.projectLabel(view.selected)?.title || view.selected?.projectName || (folder && fileName(folder)) || machineLabel(view);
  const agentName = AGENTS.find(([id]) => id === view.selected.provider)?.[1];
  const context = view.selected.draft ? h_flex().h(40).items_center().justify_center().child(workspacePicker(view)) :
    h_flex().h(36).flex_none().px(8).gap(6).items_center().justify_center().min_w(0)
    .child(icon('folder', 13, T.caption))
    .child(div().min_w(0).max_w(280).truncate().tooltip(folder || machineLabel(view)).text_size(F.cap).text_color(T.caption).child(current))
    .child(div().text_size(F.cap).text_color(T.caption).child(`·  ${agentName}`))
    .when(view.usage?.limit > 0, el => el.child(div().text_size(F.cap).text_color(T.caption).child(`·  上下文 ${Math.round(view.usage.used / view.usage.limit * 100)}%`)));
  const attachments = (view.attachments || []).length;
  const card = v_flex()
    .w_full()
    .rounded(R.panel)
    .bg(T.bg)
    .border_1()
    .border_color(view.composerFocused ? T.line3 : T.border)
    .shadow_xs()
    .when(attachments > 0, (el) => el.child(attachmentChips(view, cx)))
    .child(
      Textarea.new(view.composer)
        .w_full()
        .px(16)
        .pt(14)
        .pb(20)
        .text_size(F.body)
        .line_height(`${F.bodyLh}px`)
        .text_color(view.composer.value() ? T.ink : T.caption)
        .bg(T.bg),
    )
    .child(toolbar(view, cx));
  const wrap = v_flex()
    .w_full()
    .max_w(columns(view).dock)
    .pb(12)
    .pt(10)
    .when(Boolean(queued), (el) => el.child(queued));
  // A queue editor is also an Input. Composer shortcuts must not reach it.
  const inputArea = v_flex().w_full()
    .key_context(view.composerContext())
    .on_action("cih_send", (_e, c) => {
      if (view.imageViewer || view.modelMenuOpen || view.permMenuOpen || view.toolsOpen || view.agentMenu || view.workspaceMenu) return;
      if (view.fileMenu || view.commandMenu) view.pickActiveMenu(c);
      else if (!String(view.composer.value() ?? "").trim() && view.ask) view.askEnter(c);
      else view.send(c);
    })
    .on_action("cih_menu_tab", (_e, c) => view.pickActiveMenu(c))
    .on_action("cih_newline", (_e, c) => view.insertNewline(c))
    .on_action("cih_queue", (_e, c) => view.queueCurrent(c))
    .on_action('cih_menu_prev', (_e,c) => view.moveMenu(-1,c))
    .on_action('cih_menu_next', (_e,c) => view.moveMenu(1,c))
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
    .child(card);
  return h_flex().w_full().justify_center().child(wrap.child(inputArea).child(context));
}
