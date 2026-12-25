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
    .h(44)
    .px(12)
    .gap(4)
    .items_center()
    .child(
      popover("cip-machine-menu", "top_left", view.machineMenuOpen, (open, c) => {
        view.machineMenuOpen = open;
        view.changed();
      }, trigger, menu),
    )
    .child(div().flex_1())
    .child(
      iconBtn("cip-sidebar-mode", view.sidebarMode === "project" ? "folder" : "clock", (c) => view.toggleSidebarMode(c), {
        color: T.ink3,
        box: 28,
        size: 15,
        tip: "切换分组方式",
      }),
    )
    .child(iconBtn("cip-new-chat", "plus", (c) => view.newSession(null, c), { color: T.ink2, box: 28, size: 16, tip: "新对话" }));
}

function agentSeg(view) {
  return h_flex()
    .mx(12)
    .mb(8)
    .h(30)
    .p(2)
    .rounded(R.sm)
    .bg(T.hover)
    .children(
      AGENTS.map(([id, label]) => {
        const on = id === view.activeAgent;
        return h_flex()
          .id(`cip-agent-${id}`)
          .flex_1()
          .h(26)
          .items_center()
          .justify_center()
          .rounded(6)
          .cursor_pointer()
          .when(on, (el) => el.bg(T.bg).border_1().border_color(T.line2).shadow_2xs())
          .hover((s) => s.bg(on ? T.bg : T.hover))
          .on_click((_e, cx) => view.selectAgent(id, cx))
          .child(
            h_flex()
              .gap(5)
              .items_center()
              .child(icon(`providers/${id}`, 14, on ? T.ink : T.ink3))
              .child(
                div()
                  .text_size(F.sm)
                  .line_height(`${F.smLh}px`)
                  .when(on, (el) => el.font_medium())
                  .text_color(on ? T.ink : T.ink2)
                  .child(label),
              ),
          );
      }),
    );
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
    );
}

function groupRow(view, group, cx) {
  const collapsed = view.collapsed.has(group.key);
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
    .focus((el) => el.border_2().border_color(T.blue))
    .on_key_down((e, c) => { if (isActivationKey(e)) { view.toggleGroup(group.key, c); c.stop_propagation(); } })
    .child(icon(collapsed ? "chevron-right" : "chevron-down", 12, T.caption))
    .child(icon(group.icon || "folder", 14, T.ink3))
    .child(div().flex_1().min_w(0).whitespace_nowrap().truncate().text_size(F.sm).line_height(`${F.smLh}px`).font_medium().text_color(T.ink).child(String(group.name || "未命名项目")))
    .when(group.pinnedCount > 0, (el) =>
      el
        .child(icon("star", 11, T.amber))
        .child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child(String(group.pinnedCount))),
    )
    .child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child(String(group.sessions.length)));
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
  const hovered = view.hoverSession === key;
  let statusNode = null;
  if (waitingAsk) statusNode = dot(T.amber, 6);
  else if (phase === "working" || view.live[key] === "working") statusNode = spinner(11, T.blue);
  else if (summary && summary.unread) statusNode = dot(T.blue, 6);
  else if (phase === "error" || view.live[key] === "error") statusNode = dot(T.red, 6);
  const time = relativeTime(session.updatedAt);
  return h_flex()
    .id(`cip-session-${session.provider}-${session.id}`)
    .tab_index(tabIndex(`cip-session-${session.provider}-${session.id}`))
    .h(32)
    .pl(26)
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
    .when(session.pinned, (el) => el.child(icon("star", 11, T.amber)))
    .when(Boolean(statusNode), (el) => el.child(div().w(14).items_center().justify_center().child(statusNode)))
    .when(!statusNode, (el) => el.child(div().w(0)))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .whitespace_nowrap()
        .truncate()
        .text_size(F.sm)
        .line_height(`${F.smLh}px`)
        .text_color(selected ? T.ink : T.ink2)
        .child(cleanTitle(session.title)),
    )
    .child(
      h_flex()
        .w(64)
        .justify_end()
        .items_center()
        .when(hovered, (el) => el.child(icon("more", 13, T.ink3)))
        .when(!hovered && Boolean(time), (el) => el.child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child(time))),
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
    if (waiting) attention.push(session);
    if (session.pinned) {
      pinned.push(session);
      continue;
    }
    if (attention.includes(session)) continue;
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

function sidebarRows(view) {
  const rows = [];
  const groups = view.sidebarMode === "project" ? view.groups() : timeGroups(view);
  for (const group of groups) {
    rows.push({ id: `g:${group.key}`, kind: "sidegroup", group });
    if (view.collapsed.has(group.key)) continue;
    for (const session of group.sessions) {
      const key = sessionLiveKey(session.provider, session.id, session.machine || view.activeMachine);
      rows.push({ id: `s:${key}`, kind: "sidesession", session });
    }
  }
  return rows;
}

function renderSidebarRow(view, row, cx) {
  return row.kind === "sidegroup" ? groupRow(view, row.group, cx) : sessionRow(view, row.session, cx);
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
    .w(Math.max(220, Math.min(400, Number(view.sidebarWidth) || 272)))
    .h_full()
    .min_h(0)
    .bg(T.sidebar)
    .border_r(1)
    .border_color(T.line1)
    .on_window_mouse_move((e, c) => view.sidebarDragMove(e, c))
    .on_window_mouse_up("left", (_e, c) => view.sidebarDragEnd(c))
    .child(topRow(view, cx))
    .child(agentSeg(view))
    .child(searchRow(view))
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
