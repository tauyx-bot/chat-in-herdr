import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { layout, props, run, theme, window } from "herdr";

function workspaceMode() {
  return layout()?.children?.find(node => node.id === "cih-workspace")?.active;
}

function selectWorkspace(child) {
  if (workspaceMode() && workspaceMode() !== child) run("layout.select", { stack: "cih-workspace", child });
}

export default class ChatLauncher extends View {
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
