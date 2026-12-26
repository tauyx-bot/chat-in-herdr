// Pure Markdown block splitting shared by the renderer and tests.
const FENCE = /^\s*(`{3,}|~{3,})\s*([^`\s]*)\s*$/;
const LIST_ITEM = /^(?:[-*+]|\d{1,9}[.)])\s/;
/** A list without blank lines is cut between two items once a block has this many lines. */
const LIST_LINES = 40;

/** Counts what opens and closes display formulas: a formula may contain blank lines. */
function mathOpen(line, open) {
  for (const [token] of line.matchAll(/\$\$|\\\[|\\\]/g)) open = token === "$$" ? !open : token === "\\[";
  return open;
}

/**
 * Split one message into prose and fenced-code blocks, so code can be drawn as
 * a DSH code card instead of plain markdown, and a streaming answer only
 * rewrites its last block. Prose is cut at a blank line when the next line
 * starts at the margin: whatever was open before it (list, quote, table) has
 * ended by then, or goes on with a new item.
 *
 * Text only ever gets appended while streaming, and that can't change any block
 * but the last: `from` (that block's `start`) and `codeIndex` continue there.
 * Returns [{ type: "prose", text, start, tight? }, { type: "code", lang, code, index, start }];
 * tight: it continues the list of the block above it.
 */
export function splitBlocks(text, from = 0, codeIndex = 0) {
  const source = String(text ?? "");
  const lines = source.slice(from).split("\n");
  const blocks = [];
  let buf = [];
  let bufStart = from;
  let at = from; // where lines[i] starts
  let math = false;
  let blank = false;
  let list = false;
  let tight = false;
  const flush = () => {
    const value = buf.join("\n").trim();
    if (value) blocks.push({ type: "prose", text: value, start: bufStart, ...(tight ? { tight: true } : {}) });
    buf = [];
    math = blank = list = tight = false;
  };
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    const open = FENCE.exec(line);
    if (open) {
      flush();
      const start = at;
      const fence = open[1];
      const body = [];
      at += line.length + 1;
      i++;
      while (i < lines.length) {
        const inner = lines[i++];
        at += inner.length + 1;
        const close = FENCE.exec(inner);
        if (close && close[1][0] === fence[0] && close[1].length >= fence.length && !close[2]) break;
        body.push(inner);
      }
      blocks.push({ type: "code", lang: String(open[2] || "").trim(), code: body.join("\n"), index: codeIndex++, start });
      continue;
    }
    if (!line.trim()) {
      if (buf.length) {
        blank = true;
        buf.push(line);
      }
    } else {
      const item = LIST_ITEM.test(line);
      if (buf.length && !math) {
        if (blank && !/^\s/.test(line)) flush();
        else if (item && list && buf.length >= LIST_LINES) {
          flush();
          tight = true;
        }
      }
      if (!buf.length) bufStart = at;
      buf.push(line);
      blank = false;
      list = list || item;
      math = mathOpen(line, math);
    }
    at += line.length + 1;
    i++;
  }
  flush();
  return blocks;
}

/** The blocks of a text that grew from `known.text`, keeping every block object that can't have changed. */
export function growBlocks(known, text) {
  const last = known?.blocks[known.blocks.length - 1];
  if (!last || !text.startsWith(known.text)) return splitBlocks(text);
  const kept = known.blocks.slice(0, -1);
  const codes = kept.reduce((count, block) => count + (block.type === "code" ? 1 : 0), 0);
  const rest = splitBlocks(text, last.start, codes);
  if (last.tight && rest[0]) rest[0].tight = true;
  return [...kept, ...rest];
}
