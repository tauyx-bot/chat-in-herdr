// Pure Markdown block splitting shared by the renderer and tests.
const FENCE = /^\s*(`{3,}|~{3,})\s*([^`\s]*)\s*$/;

/**
 * Split one message into prose and fenced-code blocks, so code can be drawn as
 * a DSH code card instead of plain markdown. Blank lines outside lists,
 * tables, quotes and display formulas are stable streaming boundaries.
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
