// DSH-style sidebar: machine dropdown, agent switcher, search and the
// project tree (groups → sessions with pin star and live status dot).
import { div } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { T, F, R } from "./tokens.js";
import { icon, iconBtn, linkBtn, menuShell, menuItem, popover, dot, spinner, tabIndex, isActivationKey } from "./ui.js";
import { friendlyError } from "../store.js";

export const AGENTS = [
  ["codex", "Codex"],
  ["pi", "Pi"],
  ["cursor", "Cursor"],
];

function sessionLiveKey(provider, id, machine) {
  return `${machine || "local"}:${provider}:${id}`;
}

function machineLabel(view) {
  const found = view.machines.find((m) => m.name === view.activeMachine);
  return String((found && (found.label || found.name)) || view.activeMachine || "本机");
}

function topRow(view, cx) {
  const trigger = h_flex()
    .id("cip-machine-trigger")
    .h(28)
    .px(8)
    .gap(4)
    .items_center()
    .rounded(R.sm)
    .cursor_pointer()
    .hover((s) => s.bg(T.hover))
    .child(div().text_size(F.sm).line_height(`${F.smLh}px`).font_medium().text_color(T.ink).child(machineLabel(view)))
    .child(icon("chevron-down", 12, T.ink3));
  const menu = menuShell(180).children(
    view.machines.map((machine) =>
      menuItem(
        `cip-machine-${machine.name}`,
        String(machine.label || machine.name),
        machine.name === view.activeMachine,
        (c) => {
          view.machineMenuOpen = false;
          view.selectMachine(machine.name, c);
        },
      ),
    ),
  );
  return h_flex()
    .h(52)
    .px(12)
    .gap(4)
    .items_center()
    .child(
      popover("cip-machine-menu", "top_left", view.machineMenuOpen, (open, c) => {
        view.machineMenuOpen = open;
        view.changed();
      }, trigger, menu),
    )
    .child(div().flex_1());
}

function workspaceHeader(view) {
  const filters = [[null, '全部 Agent'], ...AGENTS];
  const menu = menuShell(166).children(filters.map(([id, label]) => menuItem(`filter-${id}`, label, id === view.agentFilter, () => {
    view.agentFilter = id;
    view.filterMenu = false;
    view.resetSidebarScroll();
    view.changed();
  }))).child(menuItem('filter-archive', view.archivedOnly ? '返回全部会话' : '已归档', view.archivedOnly, () => {
    view.archivedOnly = !view.archivedOnly;
    view.filterMenu = false;
    view.resetSidebarScroll();
    view.changed();
  }));
  return h_flex().mx(16).mt(18).h(32).items_center().gap(2)
    .child(div().flex_1().text_size(14).font_medium().text_color(T.ink3).child(view.archivedOnly ? '已归档' : view.agentFilter ? `项目 · ${AGENTS.find(([id]) => id === view.agentFilter)[1]}` : '项目'))
    .child(iconBtn('workspace-search', 'search', () => view.toggleSearch(), { size: 16, tip: '搜索会话' }))
    .when(view.activeMachine === 'local' && !view.archivedOnly, el => el.child(iconBtn('add-project','plus', c => c.spawn(() => view.editProject('add')), { tip:'添加本地项目' })))
    .child(popover('workspace-filter', 'top_right', view.filterMenu, open => { view.filterMenu = open; view.changed(); },
      iconBtn('workspace-filter-trigger', 'more', null, { tip: '筛选 Agent', color: view.agentFilter ? T.blue : T.ink3 }), menu));
}

function newChat(view) {
  return h_flex().id('cip-new-chat').tab_index(tabIndex('cip-new-chat')).mx(12).h(38).gap(7).rounded(12)
    .items_center().justify_center().bg(T.bg).border_1().border_color(T.line2).cursor_pointer()
    .hover(s => s.bg(T.hover)).focus(s => s.border_color(T.blue))
    .on_click((_e, c) => view.newSession(null, c))
    .on_key_down((e, c) => { if (isActivationKey(e)) { c.stop_propagation(); view.newSession(null, c); } })
    .child(icon('plus', 16, T.ink)).child(div().font_medium().text_size(14).text_color(T.ink).child('新会话'));
}

function searchRow(view) {
  return h_flex()
    .mx(12)
    .mb(8)
    .h(32)
    .px(8)
    .gap(6)
    .items_center()
    .rounded(R.sm)
    .bg(T.control)
    .child(icon("search", 14, T.caption))
    .child(
      Input.new(view.search)
        .flex_1()
        .h(24)
        .text_size(F.sm)
        .line_height(`${F.smLh}px`)
        .text_color(T.ink)
        .bg(T.control)
        .border_1()
        .border_color(T.control),
    ).child(iconBtn('close-search', 'x', () => view.toggleSearch(), { size: 13, box: 20, tip: '关闭搜索' }));
}

function groupRow(view, group, cx) {
  if (group.recent) return h_flex().h(32).px(8).gap(6).items_center().child(icon('clock',16,T.ink3))
    .child(div().text_size(14).font_medium().text_color(T.ink3).child('最近'));
  const collapsed = !view.query.trim() && view.collapsed.has(group.key);
  const hovered = view.hoverProject === group.key || view.projectMenu === group.key;
  if (view.renameKey === group.labelKey) return h_flex().h(32).px(6).gap(4).items_center()
    .child(Input.new(view.renameInput).flex_1().min_w(0).h(28).px(6).bg(T.bg).border_1().border_color(T.blue).rounded(R.sm).text_size(F.sm).text_color(T.ink))
    .child(linkBtn(`rename-${group.key}`, '保存', () => view.finishRename(), T.blue));
  return h_flex()
    .id(`cip-project-${group.key}`)
    .tab_index(tabIndex(`cip-project-${group.key}`))
    .h(32)
    .px(8)
    .gap(6)
    .items_center()
    .rounded(R.sm)
    .cursor_pointer()
    .hover((s) => s.bg(T.hover))
    .on_click((_e, c) => view.toggleGroup(group.key, c))
    .on_hover(over => { view.hoverProject = over ? group.key : null; view.changed(); })
    .focus((el) => el.border_2().border_color(T.blue))
    .on_key_down((e, c) => { if (isActivationKey(e)) { view.toggleGroup(group.key, c); c.stop_propagation(); } })
    .child(icon(collapsed ? 'folder' : 'folder-open', 16, group.workspaceId && view.selected?.workspaceId === group.workspaceId ? T.blue : T.ink3))
    .when(group.available === false, el => el.child(div().tooltip('目录不可用，请重新选择目录').child(icon('alert',14,T.amber))))
    .when(group.pinned, el => el.child(icon('star',12,T.amber)))
    .child(div().flex_1().min_w(0).truncate().text_size(14).line_height('20px').font_medium().text_color(T.ink).child(group.alias ? `${group.name} · ${group.alias}` : group.name))
    .when(hovered, el => el.child(popover(`group-actions-${group.key}`, 'top_right', view.projectMenu === group.key,
      (open, c) => { c.stop_propagation(); view.projectMenu = open ? group.key : null; view.changed(); },
      iconBtn(`group-actions-trigger-${group.key}`, 'more', null, { size:14, box:24, tip:'项目操作' }),
      menuShell(150).children([
        menuItem(`pin-project-${group.key}`, group.pinned ? '取消收藏项目' : '收藏项目', false, c => {
          c.stop_propagation(); view.editProject('update', group.id, { pinned: !group.pinned });
        }),
        menuItem(`rename-project-${group.key}`, '重命名项目', false, c => { c.stop_propagation(); view.beginProjectRename(group); }),
        menuItem(`rebind-${group.key}`, '重新选择目录', false, c => { c.stop_propagation(); c.spawn(() => view.editProject('rebind',group.id)); }),
        menuItem(`remove-${group.key}`, '移除项目', false, c => { c.stop_propagation(); view.editProject('remove', group.id); }, { danger:true }),
      ]))))
    .when(group.available !== false && hovered, el => el.child(iconBtn(`new-in-${group.key}`, 'plus', c => {
      c.stop_propagation(); view.newSession(group.workspaceId, c);
    }, { size: 15, box: 24, tip: '在此项目新建会话' })));
}

/** Session title as the sidebar shows it: no "files mentioned" filler or markdown noise. */
export function cleanTitle(raw) {
  let text = String(raw || "").replace(/\r/g, "").trim();
  text = text.replace(/^#\s*Files mentioned by the user:[^\n]*\n?/i, "").trim();
  text = text.replace(/^#{1,6}\s*/gm, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/[\*_`>]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text) text = String(raw || "").trim().split("\n")[0] || "";
  return text.slice(0, 120) || "新对话";
}

function relativeTime(ts) {
  const value = Number(ts) || 0;
  if (!value) return "";
  const delta = Math.max(0, Date.now() - value);
  if (delta < 60000) return "刚刚";
  if (delta < 3600000) return `${Math.floor(delta / 60000)} 分钟前`;
  const date = new Date(value);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (value >= dayStart - 86400000) return "昨天";
  if (delta < 7 * 86400000) return `${Math.floor(delta / 86400000)} 天前`;
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

function dotColor(status) {
  if (status === "working") return T.blue;
  if (status === "ask") return T.amber;
  if (status === "error") return T.red;
  if (status === "connecting") return T.caption;
  return null;
}

function sessionRow(view, session, cx) {
  const key = sessionLiveKey(session.provider, session.id, session.machine || view.activeMachine);
  const selected = key === view.selectedKey;
  const summary = view.summaries && view.summaries[key];
  const waitingAsk = Boolean(view.asksByKey && (view.asksByKey[key] || []).length) || Boolean(summary && summary.asks > 0);
  const phase = summary && summary.phase ? summary.phase : null;
  const hovered = view.hoverSession === key || view.sessionMenuKey === key;
  const pinned = view.isPinned(session);
  if (view.renameKey === key && !view.headerRename) return h_flex().h(32).px(6).gap(4).items_center()
    .child(Input.new(view.renameInput).flex_1().min_w(0).h(28).px(6).bg(T.bg).border_1().border_color(T.blue).rounded(R.sm).text_size(F.sm).text_color(T.ink))
    .child(linkBtn(`rename-${key}`, "保存", () => view.finishRename(), T.blue));
  let statusNode = null;
  if (waitingAsk) statusNode = dot(T.amber, 6);
  else if (phase === "working" || view.live[key] === "working") statusNode = spinner(11, T.blue);
  else if (phase === "error" || view.live[key] === "error") statusNode = dot(T.red, 6);
  else if (view.isUnread(session)) statusNode = dot(T.blue, 6);
  const time = relativeTime(session.updatedAt);
  return h_flex()
    .id(`cip-session-${session.provider}-${session.id}`)
    .tooltip([view.sessionTitle(session), `${session.provider} · ${session.projectName}`].join("\n"))
    .tab_index(tabIndex(`cip-session-${session.provider}-${session.id}`))
    .h(32)
    .pl(22)
    .pr(8)
    .gap(6)
    .items_center()
    .rounded(R.sm)
    .cursor_pointer()
    .when(selected, (el) => el.bg(T.selected))
    .hover((s) => s.bg(selected ? T.selected : T.hover))
    .on_click((_e, c) => view.selectSession(session, c))
    .focus((el) => el.border_2().border_color(T.blue))
    .on_key_down((e, c) => { if (isActivationKey(e)) { view.selectSession(session, c); c.stop_propagation(); } })
    .on_hover((over, c) => {
      view.setHoverSession(over ? key : null, c);
      view.schedulePrefetch(session, over);
    })
    .child(icon(`providers/${session.provider}`, 14, selected ? T.ink2 : T.caption))
    .when(pinned, (el) => el.child(icon("star", 11, T.amber)))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .whitespace_nowrap()
        .truncate()
        .text_size(14)
        .line_height('20px')
        .when(selected, el => el.font_medium())
        .text_color(selected || view.isUnread(session) ? T.ink : T.ink2)
        .child(cleanTitle(view.sessionTitle(session))),
    )
    .child(
      h_flex()
        .w(42)
        .justify_end()
        .items_center()
        .when(hovered, (el) => el.child(popover(`row-menu-${key}`, "top_right", view.sessionMenuKey === key,
          (open, c) => { c.stop_propagation(); view.sessionMenuKey = open ? key : null; view.changed(); },
          h_flex().id(`row-trigger-${key}`).size(24).items_center().justify_center().rounded(R.sm).tooltip("对话操作").child(icon("more", 15, T.ink3)),
          menuShell(136).children([
            menuItem(`pin-${key}`, pinned ? "取消收藏" : "收藏", false, c => { c.stop_propagation(); view.togglePinned(session); }),
            menuItem(`rename-row-${key}`, "重命名", false, c => { c.stop_propagation(); view.beginRename(session); }),
            menuItem(`read-${key}`, view.isUnread(session) ? '标记已读' : '标记未读', false, c => { c.stop_propagation(); view.toggleUnread(session); }),
            ...(view.canArchive(session) ? [menuItem(`archive-${key}`, view.archivedOnly ? '恢复会话' : '归档', false, c => { c.stop_propagation(); view.toggleArchive(session); })] : []),
          ]))))
        .when(!hovered && Boolean(statusNode), el => el.child(statusNode))
        .when(!hovered && !statusNode && Boolean(time), (el) => el.child(div().text_size(11).line_height('16px').text_color(T.caption).child(time))),
    );
}

function startOfDay(ts) {
  const date = new Date(ts);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** 需要你处理 → 收藏 → 今天 / 昨天 / 近 7 天 / 更早, the default sidebar view. */
export function timeGroups(view) {
  const sessions = view.filteredSessions();
  const attention = [];
  const pinned = [];
  const today = [];
  const yesterday = [];
  const week = [];
  const older = [];
  const todayStart = startOfDay(Date.now());
  const yesterdayStart = todayStart - 86400000;
  const weekStart = todayStart - 6 * 86400000;
  for (const session of sessions) {
    const key = sessionLiveKey(session.provider, session.id, session.machine || view.activeMachine);
    const waiting =
      Boolean(view.asksByKey && (view.asksByKey[key] || []).length) ||
      Boolean(view.summaries && view.summaries[key] && view.summaries[key].asks > 0);
    if (waiting) {
      attention.push(session);
      continue;
    }
    if (view.isPinned(session)) {
      pinned.push(session);
      continue;
    }
    const at = Number(session.updatedAt) || 0;
    if (at >= todayStart) today.push(session);
    else if (at >= yesterdayStart) yesterday.push(session);
    else if (at >= weekStart) week.push(session);
    else older.push(session);
  }
  const groups = [];
  if (attention.length) groups.push({ key: "tg:attention", name: "需要你处理", icon: "alert", sessions: attention });
  if (pinned.length) groups.push({ key: "tg:pinned", name: "收藏", icon: "star", sessions: pinned });
  if (today.length) groups.push({ key: "tg:today", name: "今天", icon: "clock", sessions: today });
  if (yesterday.length) groups.push({ key: "tg:yesterday", name: "昨天", icon: "clock", sessions: yesterday });
  if (week.length) groups.push({ key: "tg:week", name: "近 7 天", icon: "clock", sessions: week });
  if (older.length) groups.push({ key: "tg:older", name: "更早", icon: "clock", sessions: older });
  return groups;
}

export function sidebarRows(view) {
  const rows = [];
  const groups = view.groups();
  const searching = Boolean(view.query.trim());
  for (const group of groups) {
    rows.push({ id: `g:${group.key}`, kind: "sidegroup", group, spaced: rows.length > 0 });
    if (!searching && view.collapsed.has(group.key)) continue;
    const limit = group.recent || searching ? group.sessions.length : view.projectLimits[group.key] || 10;
    for (const session of group.sessions.slice(0, limit)) {
      const key = sessionLiveKey(session.provider, session.id, session.machine || view.activeMachine);
      rows.push({ id: `s:${key}`, kind: "sidesession", session });
    }
    if (limit < group.sessions.length) rows.push({ id:`more:${group.key}`, kind:'sidemore', group });
  }
  return rows;
}

function renderSidebarRow(view, row, cx) {
  if (row.kind === 'sidemore') return h_flex().h(30).pl(34).items_center().child(linkBtn(row.id, '加载更多', () => view.moreSessions(row.group.key), T.ink3));
  if (row.kind !== 'sidegroup') return sessionRow(view, row.session, cx);
  return row.spaced ? div().pt(8).child(groupRow(view, row.group, cx)) : groupRow(view, row.group, cx);
}

function listArea(view, cx) {
  const rows = sidebarRows(view);
  if (!rows.length) {
    const text = view.state === "loading" || view.state === "starting" ? "正在读取历史…" : "没有匹配的对话";
    rows.push({ id: "empty", kind: "empty" });
  }
  // Large histories use the same measured windowing as the timeline; small ones
  // keep the native scrollbar so dragging works as usual.
  if (rows.length > 300 && view.sidebarTimeline && rows[0].kind !== "empty") {
    return v_flex()
      .id("cip-sidebar-list")
      .flex_1()
      .min_h(0)
      .px(8)
      .pb(8)
      .child(view.sidebarTimeline.view(rows, (row) => renderSidebarRow(view, row, cx), { thumb: T.line2 }));
  }
  return v_flex()
    .id("cip-sidebar-list")
    .flex_1()
    .min_h(0)
    .overflow_y_scrollbar()
    .px(8)
    .pb(8)
    .children(
      rows.map((row) =>
        row.kind === "empty"
          ? div().px(10).py(12).text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child(view.state === "loading" || view.state === "starting" ? "正在读取历史…" : "没有匹配的对话")
          : renderSidebarRow(view, row, cx),
      ),
    );
}

function errorBar(view, cx) {
  return h_flex()
    .px(12)
    .py(8)
    .gap(6)
    .items_center()
    .border_t(1)
    .border_color(T.line1)
    .child(icon("alert", 14, T.red))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .whitespace_nowrap()
        .truncate()
        .text_size(F.cap)
        .line_height(`${F.capLh}px`)
        .text_color(T.red)
        .child(friendlyError(view.error || view.detail || "连接失败")),
    )
    .child(linkBtn("cip-retry", "重试", (c) => view.boot(c), T.ink2));
}

export function renderSidebar(view, cx) {
  return v_flex()
    .id("cip-sidebar")
    .relative()
    .w(Math.max(220, Math.min(400, Number(view.sidebarWidth) || 264)))
    .h_full()
    .min_h(0)
    .bg(T.sidebar)
    .border_r(1)
    .border_color(T.line1)
    .on_window_mouse_move((e, c) => view.sidebarDragMove(e, c))
    .on_window_mouse_up("left", (_e, c) => view.sidebarDragEnd(c))
    .child(topRow(view, cx))
    .child(newChat(view))
    .child(workspaceHeader(view))
    .when(Boolean(view.projectError), el => el.child(h_flex().px(14).items_center().child(div().flex_1().text_size(F.cap).text_color(T.red).child(view.projectError))
      .child(iconBtn('dismiss-project-error','x', () => { view.projectError = null; view.changed(); }, { size:12 }))))
    .when(view.sidebarSearch, el => el.child(searchRow(view)))
    .child(listArea(view, cx))
    .when(view.state === "error", (el) => el.child(errorBar(view, cx)))
    .child(
      div()
        .id("cip-sidebar-resize")
        .absolute()
        .right(0)
        .top(0)
        .bottom(0)
        .w(5)
        .cursor_pointer()
        .hover((s) => s.bg(T.line2))
        .on_mouse_down("left", (_e, c) => view.sidebarDragStart(c)),
    );
}
