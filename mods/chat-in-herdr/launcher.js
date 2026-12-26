import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, layout, panes, props, run, spaces, theme, window } from "herdr";

export function workspaceMode() {
  return layout()?.children?.find(node => node.id === "cih-workspace")?.active;
}

export function selectWorkspace(child) {
  if (workspaceMode() && workspaceMode() !== child) run("layout.select", { stack: "cih-workspace", child });
}

export default class ChatLauncher extends View {
  init(_props, cx) {
    if (checking() || props()?.migrateLegacyTabs !== true) return;
    cx.timer.after(600, () => {
      const allPanes = panes();
      for (const space of spaces()) {
        if (space.machine !== null) continue;
        let remaining = space.tabs.length;
        for (const tab of space.tabs) {
          if (remaining <= 1) break;
          const children = allPanes.filter(pane => pane.tab === tab.id);
          if (children.length !== 1 || children[0].mod !== "chat-in-herdr" || children[0].terminal) continue;
          run("tab.close", { id: tab.id });
          remaining--;
        }
      }
    });
  }

  render() {
    const colors = theme();
    if (props()?.part === "titlebar") {
      return h_flex().size_full().items_center().justify_end().px(12)
        .when(Boolean(window()?.buttons), row => {
          for (const [action, label, glyph] of [["minimize", "最小化", "−"], ["maximize", "最大化或还原", "□"], ["close", "关闭窗口", "×"]]) {
            row.child(div().id(`cih-window-${action}`).px(12).py(5).rounded(6).text_color(colors.foreground)
              .hover(s => s.bg(colors.hover)).tooltip(label).cursor_pointer()
              .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
              .on_click(() => run(`window.${action}`)).child(glyph));
          }
          return row;
        });
    }
    const active = workspaceMode() === "cih-chat";
    return h_flex().size_full().items_center().px(8).child(h_flex().id("cih-toggle").w_full().h(28)
      .min_w(0).overflow_hidden().items_center().px(8).gap(8).rounded(7).text_size(13)
      .text_color(active ? colors.foreground : colors.muted).when(active, row => row.bg(colors.selected))
      .hover(s => s.bg(colors.hover)).tooltip("Chat in Herdr").cursor_pointer()
      .on_click(() => selectWorkspace(active ? "work" : "cih-chat"))
      .child(svg("mods/chat-in-herdr/icons/message.svg").size(15).flex_none())
      .child(div().truncate().child("Chat in Herdr")));
  }
}
