import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { run, setShared, shared } from "herdr";

export function workspaceRun(action, args) {
  if (["space.select", "pane.focus", "terminal.peek"].includes(action)) {
    run("layout.select", { stack: "cih-workspace", child: "work" });
  }
  return run(action, args);
}

export function chatRows() {
  return shared("cih.agents") ?? [];
}

export function chatAgents(theme, narrow) {
  return chatRows().map(row => {
    const status = row.asks ? "等待处理" : row.phase === "working" ? "工作中" : row.phase === "starting" ? "连接中" : row.phase === "error" ? "出错" : row.unread ? "已完成" : "空闲";
    const color = row.asks ? theme.blocked : row.phase === "error" ? theme.blocked : row.phase === "working" || row.unread ? theme.accent : theme.dim;
    return h_flex().id(`cih-agent-${row.key}`).h(28).flex_none().min_w(0).items_center().px(8).gap(7)
      .rounded(6).text_color(theme.foreground).cursor_pointer().hover(style => style.bg(theme.hover))
      .tooltip(`${row.title} · ${row.machine} · ${status}`)
      .on_click(() => {
        setShared("cih.navigate", { ...row, request: Date.now() });
        run("layout.select", { stack: "cih-workspace", child: "cih-chat" });
      })
      .child(div().size(7).flex_none().rounded_full().bg(color))
      .when(!narrow, el => el.child(div().min_w(0).truncate().child(row.title)));
  });
}
