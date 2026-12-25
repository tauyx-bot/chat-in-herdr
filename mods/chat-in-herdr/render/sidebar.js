// DSH-style sidebar: machine dropdown, agent switcher, search and the
// project tree (groups → sessions with pin star and live status dot).
import { div } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { T, F, R } from "./tokens.js";
import { icon, iconBtn, linkBtn, menuShell, menuItem, popover, dot } from "./ui.js";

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
    .child(iconBtn("cip-new-chat", "plus", (c) => view.newSession(null, c), { color: T.ink2, box: 28, size: 16 }));
}

function agentSeg(view) {
  return h_flex()
    .mx(12)
    .mb(8)
    .h(30)
    .p(2)
    .rounded(R.sm)
    .bg("#0000000a")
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
    .h(32)
    .px(8)
    .gap(6)
    .items_center()
    .rounded(R.sm)
    .cursor_pointer()
    .hover((s) => s.bg(T.hover))
    .on_click((_e, c) => view.toggleGroup(group.key, c))
    .child(icon(collapsed ? "chevron-right" : "chevron-down", 12, T.caption))
    .child(icon("folder", 14, T.ink3))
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
  const waitingAsk = Boolean(view.asksByKey && (view.asksByKey[key] || []).length) || Boolean(view.summaries && view.summaries[key] && view.summaries[key].asks > 0);
  const color = waitingAsk ? dotColor("ask") : dotColor(view.live[key]);
  return h_flex()
    .id(`cip-session-${session.provider}-${session.id}`)
    .h(30)
    .pl(26)
    .pr(8)
    .gap(6)
    .items_center()
    .rounded(R.sm)
    .cursor_pointer()
    .when(selected, (el) => el.bg(T.selected))
    .hover((s) => s.bg(selected ? T.selected : T.hover))
    .on_click((_e, c) => view.selectSession(session, c))
    .on_hover((over) => {
      if (over) view.prefetch(session);
    })
    .when(session.pinned, (el) => el.child(icon("star", 11, T.amber)))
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
    .when(Boolean(color), (el) => el.child(dot(color, 6)));
}

function listArea(view, cx) {
  const rows = [];
  for (const group of view.groups()) {
    rows.push(groupRow(view, group, cx));
    if (view.collapsed.has(group.key)) continue;
    for (const session of group.sessions) rows.push(sessionRow(view, session, cx));
  }
  if (!rows.length) {
    const text = view.state === "loading" || view.state === "starting" ? "正在读取历史…" : "没有匹配的对话";
    rows.push(div().px(10).py(12).text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child(text));
  }
  return v_flex()
    .id("cip-sidebar-list")
    .flex_1()
    .min_h(0)
    .overflow_y_scrollbar()
    .px(8)
    .pb(8)
    .children(rows);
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
        .child(String(view.error || view.detail || "连接失败")),
    )
    .child(linkBtn("cip-retry", "重试", (c) => view.boot(c), T.ink2));
}

export function renderSidebar(view, cx) {
  return v_flex()
    .id("cip-sidebar")
    .w(272)
    .h_full()
    .min_h(0)
    .bg(T.sidebar)
    .border_r(1)
    .border_color(T.line1)
    .child(topRow(view, cx))
    .child(agentSeg(view))
    .child(searchRow(view))
    .child(listArea(view, cx))
    .when(view.state === "error", (el) => el.child(errorBar(view, cx)));
}
