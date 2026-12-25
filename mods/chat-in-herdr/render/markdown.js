import { TextView } from "gpui-base";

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
  return /\\\[|\\\(|\$\$/.test(text) || /(^|[^\\$])\$(?![\s$])[^\n$]+?(?<!\s)\$(?!\d)/.test(text);
}

export function createMarkdown(id, text) {
  try {
    return TextView.markdown(id, text || " ").selectable(true).w_full();
  } catch {
    return null;
  }
}
