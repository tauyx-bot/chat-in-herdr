import { TextView } from "gpui-base";
import { T } from "./tokens.js";

const MATH_TOKEN =
  /(`+)([^`]*?)\1|\\\[([\s\S]*?)\\\]|\\\((.+?)\\\)|\$\$([\s\S]*?)\$\$|(?<![\\$])\$(?![\s$])([^\n$]+?)(?<!\s)\$(?!\d)/g;

export function mathParts(text) {
  const parts = [];
  let start = 0;
  for (const match of text.matchAll(MATH_TOKEN)) {
    if (match[1]) continue;
    const display = Boolean(match[3] || match[5]);
    const source = String(match[3] || match[4] || match[5] || match[6] || "").trim();
    if (!source) continue;
    if (match.index > start) parts.push({ kind: "text", text: text.slice(start, match.index) });
    parts.push({ kind: "math", source, display, token: match[0] });
    start = match.index + match[0].length;
  }
  if (start < text.length) parts.push({ kind: "text", text: text.slice(start) });
  return parts;
}

export function hasMath(text) {
  if (!text.includes("$") && !text.includes("\\(") && !text.includes("\\[")) return false;
  return /\\\[|\\\(|\$\$/.test(text) || /(^|[^\\$])\$(?![\s$])[^\n$]+?(?<!\s)\$(?!\d)/.test(text);
}

/** Prose markdown through Herdr's own renderer. */
export function prose(id, text, color) {
  try {
    // The markdown renderer paints its own ink, so the colour must sit on it, not on a parent.
    return TextView.markdown(id, text || " ").selectable(true).min_w(0).w_full().text_color(color || T.ink);
  } catch {
    return null;
  }
}

export { splitBlocks } from "./stream-blocks.js";
