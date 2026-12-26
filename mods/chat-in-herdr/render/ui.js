// Shared visual primitives: icons, small buttons, menu shells and popovers.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Popover } from "gpui-base";
import { T, F, R } from "./tokens.js";

/** Stable, non-negative Tab order index for a stable element id. */
export function tabIndex(id) {
  let hash = 2166136261;
  for (const ch of String(id)) {
    hash ^= ch.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) % 1000000;
}

/** Enter or Space, pressed for this: a key still held from before activates nothing. */
export function isActivationKey(event) {
  if (event?.is_held) return false;
  const key = String(event && event.key ? event.key : "").toLowerCase();
  const m = (event && event.modifiers) || {};
  return (key === "enter" || key === " " || key === "space") && !m.control && !m.alt && !m.platform;
}

export function activateOnKey(el, id, onClick) {
  return el.tab_index(tabIndex(id)).on_key_down((event, cx) => {
    if (isActivationKey(event)) {
      onClick(cx);
      cx.stop_propagation();
    }
  });
}

export function icon(name, size = 14, color = T.ink3) {
  if (name === 'providers/codex') name = 'terminal';
  return svg(`mods/chat-in-herdr/icons/${name}.svg`).size(size).flex_none().text_color(color);
}

export function spinner(size = 12, color = T.ink3) {
  return svg("mods/chat-in-herdr/icons/spinner.svg").size(size).flex_none().text_color(color).spin(900);
}

export function dot(color, size = 6) {
  return div().w(size).h(size).rounded_full().bg(color).flex_none();
}

// 28px icon-ish text button: label in secondary ink, hover darkens.
export function linkBtn(id, label, onClick, color = T.ink2) {
  const el = h_flex()
    .id(id)
    .accessibility_label(String(label))
    .tab_index(tabIndex(id))
    .h(28)
    .px(8)
    .items_center()
    .rounded(R.sm)
    .cursor_pointer()
    .hover((s) => s.bg(T.hover))
    .on_click((_e, cx) => onClick(cx))
    .focus((el) => el.border_2().border_color(T.blue))
    .on_key_down((e, cx) => { if (isActivationKey(e)) { onClick(cx); cx.stop_propagation(); } })
    .child(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(color).child(label));
  return el;
}

export function primaryBtn(id, label, onClick) {
  return h_flex()
    .id(id)
    .accessibility_label(String(label))
    .tab_index(tabIndex(id))
    .h(30)
    .px(12)
    .items_center()
    .justify_center()
    .rounded(R.sm)
    .bg(T.blue)
    .cursor_pointer()
    .hover((s) => s.opacity(0.9))
    .on_click((_e, cx) => onClick(cx))
    .focus((el) => el.border_2().border_color(T.blue))
    .on_key_down((e, cx) => { if (isActivationKey(e)) { onClick(cx); cx.stop_propagation(); } })
    .child(div().text_size(F.sm).line_height(`${F.smLh}px`).font_medium().text_color(T.white).child(label));
}

export function softBtn(id, label, onClick, color = T.ink) {
  return h_flex()
    .id(id)
    .accessibility_label(String(label))
    .tab_index(tabIndex(id))
    .h(30)
    .px(12)
    .items_center()
    .justify_center()
    .rounded(R.sm)
    .border_1()
    .border_color(T.line2)
    .bg(T.bg)
    .cursor_pointer()
    .hover((s) => s.bg(T.hover))
    .on_click((_e, cx) => onClick(cx))
    .focus((el) => el.border_2().border_color(T.blue))
    .on_key_down((e, cx) => { if (isActivationKey(e)) { onClick(cx); cx.stop_propagation(); } })
    .child(div().text_size(F.sm).line_height(`${F.smLh}px`).font_medium().text_color(color).child(label));
}

// 28×28 square icon button.
export function iconBtn(id, name, onClick, opts = {}) {
  const size = opts.size ?? 16;
  const color = opts.color ?? T.ink3;
  const el = h_flex()
    .id(id)
    .w(opts.box ?? 28)
    .h(opts.box ?? 28)
    .items_center()
    .justify_center()
    .rounded(R.sm)
    .flex_none()
    .child(icon(name, size, color));
  if (opts.tip) el.tooltip(String(opts.tip)).accessibility_label(String(opts.tip));
  if (!onClick) return el;
  return el
    .tab_index(tabIndex(id))
    .cursor_pointer()
    .hover((s) => s.bg(T.hover))
    .focus((e) => e.border_2().border_color(T.blue))
    .on_click((_e, cx) => onClick(cx))
    .on_key_down((e, cx) => { if (isActivationKey(e)) { onClick(cx); cx.stop_propagation(); } });
}

export function menuShell(width = 200) {
  return v_flex()
    .min_w(width)
    .max_w(320)
    .p(4)
    .gap(1)
    .rounded(R.md)
    .border_1()
    .border_color(T.line2)
    .bg(T.menu)
    .shadow_md();
}

// One row of a popover menu: 30px, 8 radius, hover bg, optional check mark.
export function menuItem(id, label, active, onClick, opts = {}) {
  return h_flex()
    .id(id)
    .tab_index(tabIndex(id))
    .h(30)
    .px(8)
    .gap(6)
    .items_center()
    .rounded(R.sm)
    .cursor_pointer()
    .hover((s) => s.bg(T.hover))
    .on_click((_e, cx) => onClick(cx))
    .focus((el) => el.border_2().border_color(T.blue))
    .on_key_down((e, cx) => { if (isActivationKey(e)) { onClick(cx); cx.stop_propagation(); } })
    .child(
      div()
        .flex_1()
        .min_w(0)
        .whitespace_nowrap()
        .truncate()
        .text_size(F.sm)
        .line_height(`${F.smLh}px`)
        .text_color(opts.danger ? T.red : active ? T.ink : T.ink2)
        .when(Boolean(opts.medium || active), (el) => el.font_medium())
        .child(label),
    )
    .when(active, (el) => el.child(icon("check", 13, T.blue)));
}

export function popover(id, anchor, open, onChange, trigger, content) {
  return Popover.new(id)
    .anchor(anchor)
    .open(Boolean(open))
    .on_open_change((value, cx) => onChange(Boolean(value), cx))
    .trigger(trigger)
    .content(content);
}
