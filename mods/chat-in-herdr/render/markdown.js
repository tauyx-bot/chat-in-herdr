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
    return TextView.markdown(id, text || " ").selectable(true).w_full().text_color(color || T.ink);
  } catch {
    return null;
  }
}

const FENCE = /^\s*(`{3,}|~{3,})\s*([^`\s]*)\s*$/;

/**
 * Split one message into prose and fenced-code blocks, so code can be drawn as
 * a DSH code card (language label, copy, fold) instead of plain markdown.
 * Returns [{ type: "prose", text }, { type: "code", lang, code, index }].
 */
export function splitBlocks(text) {
  const lines = String(text ?? "").split("\n");
  const blocks = [];
  let buf = [];
  let codeIndex = 0;
  const flush = () => {
    const value = buf.join("\n");
    if (value.trim()) blocks.push({ type: "prose", text: value.trim() });
    buf = [];
  };
  // A blank line is a stable streaming boundary unless the buffered block is a list,
  // table, quote or display formula whose continuation could follow.
  const safeBoundary = () => {
    const value = buf.join("\n").trim();
    if (!value) return false;
    if (/^\s*(?:[-*+]|\d+[.)])\s+/m.test(value)) return false;
    if (/^\s*>/m.test(value)) return false;
    if (/^\s*\|/m.test(value) || /\|\s*\|/.test(value)) return false;
    if (/\$\$|\\\[/.test(value)) return false;
    return true;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const open = FENCE.exec(line);
    if (!open) {
      if (!line.trim() && safeBoundary()) {
        flush();
        i++;
        continue;
      }
      buf.push(line);
      i++;
      continue;
    }
    flush();
    const fence = open[1];
    const lang = String(open[2] || "").trim();
    const body = [];
    i++;
    while (i < lines.length) {
      const close = FENCE.exec(lines[i]);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length && !String(close[2] || "").trim()) {
        i++;
        break;
      }
      body.push(lines[i]);
      i++;
    }
    blocks.push({ type: "code", lang, code: body.join("\n"), index: codeIndex++ });
  }
  flush();
  return blocks;
}
