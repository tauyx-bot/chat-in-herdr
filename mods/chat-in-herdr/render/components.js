// Small component library for the gallery and consistent yc styling.
import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { T, F, R, columns, monoFont } from "./tokens.js";
import { icon, spinner, dot, iconBtn, linkBtn, primaryBtn, softBtn, menuShell, menuItem } from "./ui.js";
import { prose } from "./markdown.js";

export function statusDot(kind = "idle") {
  if (kind === "working") return spinner(12, T.blue);
  if (kind === "waiting") return dot(T.amber, 7);
  if (kind === "error") return dot(T.red, 7);
  if (kind === "unread") return dot(T.blue, 7);
  return dot(T.line3, 7);
}

export function card(title, children) {
  return v_flex()
    .w_full()
    .gap(8)
    .p(16)
    .rounded(16)
    .border_1()
    .border_color(T.line2)
    .bg(T.surface)
    .child(div().text_size(F.sm).line_height(`${F.smLh}px`).font_semibold().text_color(T.ink).child(title))
    .children(children);
}

export function banner(text, tone = "info") {
  const color = tone === "error" ? T.red : tone === "warn" ? T.amber : T.blue;
  const bg = tone === "error" ? T.warnSoft : tone === "warn" ? T.warnSoft : T.blueSoft;
  return h_flex().w_full().gap(8).p(10).rounded(R.md).bg(bg).items_center()
    .child(icon(tone === "error" ? "alert" : "info", 14, color))
    .child(div().flex_1().min_w(0).text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(text));
}

export function skeleton(width = 180, height = 12) {
  return div().w(width).h(height).rounded(6).bg(T.control);
}

export function emptyState(title, hint) {
  return v_flex().w_full().items_center().gap(6).py(28)
    .child(icon("message", 24, T.caption))
    .child(div().text_size(F.sm).line_height(`${F.smLh}px`).font_medium().text_color(T.ink2).child(title))
    .when(Boolean(hint), (el) => el.child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child(hint)));
}

export function disclosure(id, label, open, onToggle, body) {
  const head = h_flex().id(id).h(30).px(6).gap(6).items_center().rounded(R.sm).cursor_pointer()
    .hover((s) => s.bg(T.hover)).on_click((_e, cx) => onToggle(cx))
    .child(icon(open ? "chevron-down" : "chevron-right", 12, T.caption))
    .child(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(label));
  return v_flex().w_full().min_w(0).child(head).when(open, (el) => el.child(v_flex().pl(22).pt(4).child(body)));
}

export function codeBlock(view, id, lang, code) {
  const copied = view.copied === id;
  return v_flex().w_full().min_w(0).rounded(R.md).border_1().border_color(T.line1).bg(T.block).overflow_hidden()
    .child(h_flex().h(30).px(10).items_center()
      .child(div().flex_1().text_size(11).line_height("18px").text_color(T.ink3).child(lang))
      .child(linkBtn(`copy-${id}`, copied ? "已复制" : "复制", (cx) => view.copyText(id, code, cx), copied ? T.green : T.ink3)))
    .child(div().w_full().min_w(0).px(10).pb(10).text_size(F.code).line_height(`${F.codeLh}px`).font_family(monoFont())
      .child(prose(`code-${id}`, code) ?? div().whitespace_nowrap().child(code)));
}

export function diffView(lines) {
  return v_flex().w_full().min_w(0).rounded(R.md).bg(T.block).border_1().border_color(T.line1).overflow_hidden()
    .children(lines.map((line) => div().h(F.codeLh).px(10).whitespace_nowrap().font_family(monoFont())
      .text_size(F.code).line_height(`${F.codeLh}px`)
      .text_color(line.startsWith("+") ? T.green : line.startsWith("-") ? T.red : T.ink2).child(line || " ")));
}

export function renderGallery(view, cx) {
  const items = [
    card("按钮与状态", [
      h_flex().gap(8).items_center().children([
        primaryBtn("gal-primary", "主按钮", (c) => view.copyText("gal-primary", "primary", c)),
        softBtn("gal-soft", "次按钮", (c) => view.copyText("gal-soft", "soft", c)),
        iconBtn("gal-icon", "more", (c) => view.copyText("gal-icon", "icon", c)),
        statusDot("working"), statusDot("waiting"), statusDot("error"), statusDot("unread"), statusDot("idle"),
      ]),
    ]),
    card("菜单", [
      menuShell(220).children([
        menuItem("gal-m1", "复制正文", false, (c) => view.copyText("gal-m1", "copy", c)),
        menuItem("gal-m2", "复制 Markdown", true, (c) => view.copyText("gal-m2", "md", c)),
        menuItem("gal-m3", "展开详情", false, (c) => view.copyText("gal-m3", "detail", c)),
      ]),
    ]),
    card("折叠与代码", [
      disclosure("gal-disc", "显示代码示例", Boolean(view.galleryOpen), (c) => { view.galleryOpen = !view.galleryOpen; view.changed(); }, codeBlock(view, "gal-code", "ts", "export function greet(name: string) {\n  return \`hello \${name}\`;\n}")),
    ]),
    card("Diff", [diffView(["@@ -1,2 +1,2 @@", "-const old = 1;", "+const next = 2;", " export default next;"])]),
    card("提示与空态", [
      banner("这是一个信息提示", "info"),
      banner("这是一条错误提示", "error"),
      h_flex().gap(8).items_center().child(skeleton(180, 12)).child(skeleton(120, 12)),
      emptyState("还没有内容", "发送一条消息开始对话"),
    ]),
  ];
  return v_flex().w_full().h_full().min_h(0).bg(T.bg).items_center().overflow_y_scrollbar()
    .child(v_flex().w_full().max_w(columns(view).body).py(24).gap(12).children(items));
}
