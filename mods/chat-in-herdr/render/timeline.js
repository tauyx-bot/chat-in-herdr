// DSH-style timeline: user bubble, assistant markdown with code cards,
// collapsed process groups (thinking / tools) and notice/error rows.
import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { T, F, R, COLUMN, monoFont } from "./tokens.js";
import { hasMath, mathParts, prose } from "./markdown.js";
import { growBlocks } from "./stream-blocks.js";
import { diffLines, diffStat } from "./diff.js";
import { icon, spinner, linkBtn, dot, tabIndex, isActivationKey } from "./ui.js";

const CODE_CAP = 30;
const CODE_MAX = 600;

function fmtDur(ms) {
  if (!ms || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 60) return `${s < 10 ? s.toFixed(1) : Math.round(s)} 秒`;
  return `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`;
}

/** Rows fed to the Timeline scroller: stable ids, plus an "earlier" header. */
export function buildRows(view) {
  const rows = [];
  const hidden = Math.max(0, view.items.length - view.timelineLimit);
  if (hidden > 0) rows.push({ id: "earlier", kind: "earlier", count: hidden });
  else if (view.items.length && view.pageMore !== false && !view.previewLoading) rows.push({ id: "earlier", kind: "earlier", count: 0 });
  const sourceItems = view.dismissedFailed ? view.items.filter((item) => !view.dismissedFailed.has(item.id)) : view.items;
  const visible = hidden > 0 ? sourceItems.slice(-view.timelineLimit) : sourceItems;
  let i = 0;
  while (i < visible.length) {
    const item = visible[i];
    if (item.kind === "thinking" || item.kind === "tool") {
      const group = [];
      while (i < visible.length && (visible[i].kind === "thinking" || visible[i].kind === "tool")) {
        group.push(visible[i]);
        i++;
      }
      const key = `p:${group[0].id}`;
      rows.push({ id: key, kind: "process", key, group, open: view.expandedGroups.has(key) });
      continue;
    }
    if (item.kind === "assistant") {
      // One row per block: a streaming answer only rewrites its last block's row.
      const blocks = parseBlocks(item);
      if (!blocks.length) rows.push({ id: `b:${item.id}:0`, kind: "block", item, block: { type: "prose", text: "" }, bi: 0, first: true });
      blocks.forEach((block, bi) => rows.push({ id: `b:${item.id}:${bi}`, kind: "block", item, block, bi, first: bi === 0, last: bi === blocks.length - 1 }));
      i++;
      continue;
    }
    const kind = item.kind === "user" ? "user" : item.kind === "notice" ? "notice" : "error";
    rows.push({ id: `i:${item.id}`, kind, item });
    i++;
  }
  return rows;
}

function mathNode(view, part) {
  const res = view.mathFor(part.source, part.display);
  if (res) {
    const scale = Math.min(1, 660 / res.w);
    return image(res.path).w(Math.max(8, res.w * scale)).h(Math.max(8, res.h * scale));
  }
  if (res === null) return div().text_size(12).text_color(T.ink3).child(part.source);
  return div().text_size(12).text_color(T.caption).child("…");
}

// Parsed messages by item id: a streaming message gets a new object per delta,
// but only its last block is split again.
const parsed = new Map();

function parseBlocks(item) {
  const text = String(item.text ?? "");
  const known = parsed.get(item.id);
  if (known && known.text === text) return known.blocks;
  const blocks = growBlocks(known, text);
  for (const block of blocks) {
    if (block.type === "code") block.lines ??= block.code.split("\n");
  }
  parsed.set(item.id, { text, blocks });
  if (parsed.size > 80) parsed.delete(parsed.keys().next().value);
  return blocks;
}

/** One markdown block (prose, or a code card) of a message. */
function blockNodes(view, item, block, idPrefix, bi) {
  const nodes = [];
  if (block.type === "code") {
    nodes.push(codeCard(view, item, idPrefix, block));
    return nodes;
  }
  if (block.parts === undefined) block.parts = hasMath(block.text) ? mathParts(block.text) : null;
  if (!block.parts) {
    const el = prose(`${idPrefix}-p${bi}`, block.text);
    nodes.push(div().w_full().min_w(0).text_size(F.body).line_height(`${F.bodyLh}px`).text_color(T.ink).child(el ?? block.text));
    return nodes;
  }
  // Display math keeps its own centered line; inline math stays inside the sentence
  // as monospace source (the host's markdown renderer cannot put an image in a line).
  let buffer = "";
  let n = 0;
  const flush = () => {
    if (!buffer.trim()) {
      buffer = "";
      return;
    }
    const el = prose(`${idPrefix}-m${bi}-${n++}`, buffer);
    nodes.push(div().w_full().min_w(0).text_size(F.body).line_height(`${F.bodyLh}px`).text_color(T.ink).child(el ?? buffer));
    buffer = "";
  };
  for (const part of block.parts) {
    if (part.kind === "math" && part.display) {
      flush();
      nodes.push(
        h_flex()
          .w_full()
          .min_w(0)
          .justify_center()
          .py(4)
          .child(mathNode(view, part)),
      );
      continue;
    }
    if (part.kind === "math") {
      buffer += "`" + String(part.source).replace(/`/g, "'") + "`";
      continue;
    }
    buffer += String(part.text ?? "");
  }
  flush();
  return nodes;
}

/** Markdown + math + fenced code cards of one message (user bubbles use this whole). */
export function richBlocks(view, item, idPrefix) {
  const blocks = parseBlocks(item);
  const nodes = [];
  blocks.forEach((block, bi) => nodes.push(...blockNodes(view, item, block, idPrefix, bi)));
  return nodes;
}

function codeCard(view, item, idPrefix, block) {
  const key = `${idPrefix}:${block.index}`;
  const lines = block.lines;
  const total = lines.length;
  const expanded = view.expandedCode.has(key);
  const shown = expanded ? lines.slice(0, CODE_MAX) : lines.slice(0, CODE_CAP);
  const copied = view.copied === key;
  const codeText = "```" + (block.lang || "") + "\n" + shown.join("\n") + "\n```";
  const body = prose(`cb-${key}`, codeText);
  return v_flex()
    .w_full()
    .min_w(0)
    .child(
      h_flex()
        .h(28)
        .px(6)
        .pl(2)
        .items_center()
        .child(div().flex_1().text_size(11).line_height("18px").text_color(T.ink3).child(block.lang || "code"))
        .child(linkBtn(`cw-${key}`, view.codeWrap ? "不换行" : "换行", (cx) => view.toggleCodeWrap(cx), T.ink3))
        .child(linkBtn(`cc-${key}`, copied ? "已复制" : "复制", (cx) => view.copyText(key, block.code, cx), copied ? T.green : T.ink3)),
    )
    .child(div().w_full().min_w(0).text_size(F.code).line_height(`${F.codeLh}px`).when(!view.codeWrap, (el) => el.overflow_x_scrollbar()).child(body))
    .when(total > CODE_CAP && !expanded, (el) =>
      el.child(h_flex().px(4).child(linkBtn(`cm-${key}`, `展开全部 ${total} 行`, (cx) => view.toggleCode(key, cx), T.ink3))),
    )
    .when(expanded && total > CODE_CAP, (el) => el.child(h_flex().px(4).child(linkBtn(`cl-${key}`, "收起", (cx) => view.toggleCode(key, cx), T.ink3))));
}

function userRow(view, row) {
  const item = row.item;
  const lines = String(item.text ?? "").split("\n");
  const long = lines.length > 12;
  const open = view.expandedMsgs && view.expandedMsgs.has(item.id);
  const shownItem = long && !open ? { ...item, text: lines.slice(0, 12).join("\n") + "\n…" } : item;
  const collapseAction = long ? h_flex().pt(2).child(linkBtn(`umore-${item.id}`, open ? "收起" : `展开全部 ${lines.length} 行`, (c) => view.toggleMsg(item.id, c), T.ink3)) : null;
  const meta = item.failed
    ? h_flex()
        .gap(4)
        .items_center()
        .pt(4)
        .child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.red).child("未发送"))
        .child(linkBtn(`uresend-${item.id}`, "重试", (c) => view.retryItem(item, c), T.ink3))
        .child(linkBtn(`urestore-${item.id}`, "放回输入框", (c) => view.restoreItem(item, c), T.ink3))
    : item.pending
      ? h_flex().pt(4).child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child("发送中…"))
      : null;
  return h_flex()
    .w_full()
    .justify_center()
    .pt(16)
    .child(
      h_flex()
        .w_full()
        .max_w(COLUMN)
        .px(24)
        .justify_end()
        .child(
          v_flex()
            .items_end()
            .gap(2)
            .child(
              div()
                .max_w(520)
                .min_w(0)
                .rounded(18)
                .bg(T.bubble)
                .px(16)
                .py(10)
                .children(richBlocks(view, shownItem, `u-${item.id}`)),
            )
            .when(Boolean(collapseAction), (el) => el.child(collapseAction))
            .when(Boolean(meta), (el) => el.child(meta)),
        ),
    );
}

function assistantRow(view, row) {
  const item = row.item;
  return h_flex()
    .w_full()
    .justify_center()
    .pt(18)
    .child(
      v_flex()
        .w_full()
        .max_w(COLUMN)
        .min_w(0)
        .px(24)
        .gap(2)
        .children(richBlocks(view, item, `a-${item.id}`)),
    );
}

function formatClock(ms) {
  const value = Number(ms);
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function previousUserText(view, item) {
  const index = view.items.findIndex((entry) => entry.id === item.id);
  for (let i = index - 1; i >= 0; i--) {
    const entry = view.items[i];
    if (entry && entry.kind === "user" && entry.text) return String(entry.text);
  }
  return "";
}

function assistantActions(view, item, latest) {
  const key = `copy-a-${item.id}`;
  const clock = formatClock(item.time);
  const retry = previousUserText(view, item);
  const visible = latest || view.hoverItem === item.id;
  return h_flex()
    .h(28)
    .gap(4)
    .items_center()
    .opacity(visible ? 1 : 0)
    .child(linkBtn(key, view.copied === key ? "已复制" : "复制", (c) => view.copyText(key, String(item.text ?? ""), c), T.ink3))
    .when(Boolean(retry), (el) => el.child(linkBtn(`retry-${item.id}`, "重试", (c) => view.retryText(retry, c), T.ink3)))
    .when(Boolean(clock), (el) => el.child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child(clock)));
}

function assistantBlockRow(view, row, lastAssistantId) {
  const { item, block, bi, first, last } = row;
  const tail = last ? assistantActions(view, item, item.id === lastAssistantId) : null;
  return h_flex()
    .w_full()
    .justify_center()
    .pt(first ? 18 : block.tight ? 0 : 6)
    .on_hover((over, c) => view.setHoverItem(over ? item.id : null, c))
    .child(
      v_flex()
        .w_full()
        .max_w(COLUMN)
        .min_w(0)
        .px(24)
        .gap(2)
        .children(blockNodes(view, item, block, `a-${item.id}`, bi))
        .when(Boolean(tail), (el) => el.child(tail)),
    );
}

function noticeText(item) {
  return String(item.text ?? "").trim();
}

function noticeRow(view, row) {
  const item = row.item;
  const error = row.kind === "error" || item.status === "error";
  const el = prose(`nt-${item.id}`, noticeText(item), error ? T.red : T.ink3);
  if (error) {
    return h_flex().w_full().justify_center().pt(6).child(
      h_flex().w_full().max_w(COLUMN).px(24).gap(6).items_start()
        .child(icon("alert", 14, T.red))
        .child(div().flex_1().min_w(0).text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.red).child(el)),
    );
  }
  return h_flex().w_full().justify_center().pt(4).child(
    h_flex().w_full().max_w(COLUMN).px(24).gap(6).items_start()
      .child(icon("info", 13, T.caption))
      .child(div().flex_1().min_w(0).text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(el)),
  );
}

function processSummary(group, view) {
  const tools = group.filter((x) => x.kind === "tool");
  const thinking = group.length - tools.length;
  const mode = view && view.processDetail ? view.processDetail : "standard";
  if (!tools.length) return "思考过程";
  const running = tools.find((t) => t.status === "running");
  if (running) return `正在运行${running.detail ? " " + running.detail : ""}`;
  const counts = { command: 0, edit: 0, read: 0, search: 0, web: 0, unknown: 0 };
  for (const tool of tools) {
    const category = tool.category in counts ? tool.category : "unknown";
    counts[category] += 1;
  }
  const parts = [];
  if (counts.read) parts.push(`读取 ${counts.read} 个文件`);
  if (counts.edit) parts.push(`修改 ${counts.edit} 处`);
  if (counts.command) parts.push(`运行 ${counts.command} 条命令`);
  if (counts.search) parts.push(`搜索 ${counts.search} 次`);
  if (counts.web) parts.push(`联网 ${counts.web} 次`);
  if (counts.unknown) parts.push(`调用 ${counts.unknown} 个工具`);
  let text = parts.join("，") || "已运行工具";
  if (mode === "minimal") text = `${tools.length} 个步骤`;
  else if (mode === "complete") {
    const names = tools.map((t) => String(t.name || t.category || "tool")).filter(Boolean).join("、");
    if (names) text += ` · ${names.slice(0, 80)}`;
  }
  const dur = tools.reduce((sum, t) => sum + (Number(t.durationMs) || 0), 0);
  if (dur > 0) text += ` · ${fmtDur(dur)}`;
  const failed = tools.filter((t) => t.status === "error" || (typeof t.exitCode === "number" && t.exitCode !== 0)).length;
  if (failed) text += ` · ${failed} 步失败`;
  if (thinking && mode !== "minimal") text += " · 含思考";
  return text;
}

const TOOL_ICON = { command: "terminal", edit: "file-text", read: "file-text", search: "search", web: "info", unknown: "wrench" };
const TOOL_LABEL = { command: "运行", edit: "修改", read: "读取", search: "搜索", web: "联网", unknown: "" };

function toolLabel(item) {
  const category = item.category in TOOL_LABEL ? item.category : "unknown";
  return TOOL_LABEL[category] || String(item.name || "工具");
}

const DIFF_LINES = 200;

function diffBlock(view, id, change) {
  const all = diffLines(change.diff, change.kind);
  const lines = all.slice(0, DIFF_LINES + (view.moreShown[id] ?? 0));
  const rest = all.length - lines.length;
  return v_flex()
    .w_full()
    .min_w(0)
    .my(2)
    .py(4)
    .rounded(R.sm)
    .bg(T.block)
    .border_1()
    .border_color(T.line1)
    .overflow_hidden()
    .children(
      lines.map(({ sign, text: line }) =>
        div()
          .h(F.codeLh)
          .px(10)
          .whitespace_nowrap()
          .font_family(monoFont())
          .text_size(F.code)
          .line_height(`${F.codeLh}px`)
          .text_color(sign === "+" ? T.green : sign === "-" ? T.red : sign === "@" ? T.caption : T.ink2)
          .child(line.length ? line : " "),
      ),
    )
    .when(rest > 0, (el) => el.child(h_flex().px(4).child(linkBtn(`more-${id}`, `还有 ${rest} 行，继续显示`, () => view.showMore(id, 400), T.ink3))));
}

function thinkingRow(item) {
  const el = prose(`th-${item.id}`, String(item.text ?? "").trim() || "…", T.ink3);
  return div().w_full().min_w(0).pl(2).py(2).text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink3).child(el);
}

function toolTitle(item) {
  const name = toolLabel(item);
  const raw = item.detail ?? (item.category === "unknown" ? item.text : "");
  const arg = String(raw ?? "").replace(/\s+/g, " ").trim();
  return { name, arg };
}

function toolRow(view, item) {
  const key = `tool:${item.id}`;
  const open = view.expandedTools.has(key);
  const { name, arg } = toolTitle(item);
  const running = item.status === "running";
  const failed = item.status === "error" || (typeof item.exitCode === "number" && item.exitCode !== 0);
  const dur = fmtDur(Number(item.durationMs) || 0);
  const head = h_flex()
    .id(`td-${item.id}`)
    .tab_index(tabIndex(`td-${item.id}`))
    .h(28)
    .px(6)
    .gap(6)
    .items_center()
    .rounded(R.sm)
    .cursor_pointer()
    .hover((s) => s.bg(T.hover))
    .on_click((_e, cx) => view.toggleTool(key, cx))
    .on_key_down((e, cx) => { if (isActivationKey(e)) { view.toggleTool(key, cx); cx.stop_propagation(); } })
    .child(icon(TOOL_ICON[item.category in TOOL_ICON ? item.category : "unknown"] || "wrench", 13, T.ink3))
    .child(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(name))
    .when(Boolean(arg), (el) =>
      el.child(div().flex_1().min_w(0).whitespace_nowrap().truncate().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child(arg)),
    )
    .when(item.category === "edit" && Array.isArray(item.changes) && item.changes.length, (el) => {
      const stats = item.changes.map((change) => (change.diff ? diffStat(change.diff, change.kind) : { added: 0, removed: 0 }));
      const added = stats.reduce((sum, stat) => sum + stat.added, 0);
      const removed = stats.reduce((sum, stat) => sum + stat.removed, 0);
      return el.child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.green).child(`+${added}`)).child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.red).child(`−${removed}`));
    })
    .when(!arg, (el) => el.child(div().flex_1()))
    .when(running, (el) => el.child(spinner(12, T.blue)))
    .when(failed, (el) => el.child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.red).child(typeof item.exitCode === "number" && item.exitCode !== 0 ? `失败 · 退出码 ${item.exitCode}` : "失败")))
    .when(Boolean(dur) && !running, (el) => el.child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child(dur)))
    .child(icon(open ? "chevron-down" : "chevron-right", 12, T.caption));
  const nodes = [head];
  if (open) {
    if (item.category === "command") {
      if (item.text) nodes.push(detailBlock(`td-${item.id}-cmd`, item.cwd ? `命令 · ${item.cwd}` : "命令", String(item.text)));
    } else if (item.category !== "edit") {
      nodes.push(detailBlock(`td-${item.id}-args`, "参数", String(item.text ?? "")));
    }
    if (Array.isArray(item.changes) && item.changes.length) {
      for (const [i, change] of item.changes.entries()) {
        nodes.push(
          h_flex().gap(6).items_center().px(2).pt(4).rounded(R.sm).cursor_pointer().tooltip("点击复制完整路径")
            .hover((s) => s.bg(T.hover))
            .on_click((_e, c) => view.copyText(`path-${item.id}-${i}`, String(change.path || ""), c))
            .child(icon("file-text", 12, T.ink3))
            .child(div().flex_1().min_w(0).truncate().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink).child(String(change.path || "")))
            .when(Boolean(change.kind), (el) => el.child(div().text_size(F.cap).text_color(T.caption).child(String(change.kind)))),
        );
        if (change.diff) nodes.push(diffBlock(view, `td-${item.id}-diff-${i}`, change));
      }
    }
    const fullOutput = view.fullToolOutputs && view.fullToolOutputs[item.id];
    const outputText = fullOutput !== undefined ? fullOutput : item.output;
    if (outputText) nodes.push(detailBlock(`td-${item.id}-out`, failed ? `输出 · 退出码 ${item.exitCode ?? ""}`.trim() : "输出", String(outputText)));
    if (item.outputTruncated && fullOutput === undefined) {
      nodes.push(h_flex().px(4).child(linkBtn(`td-${item.id}-full`, "加载完整输出", (c) => view.loadToolOutput(item, c), T.ink3)));
    }
  }
  return v_flex().w_full().min_w(0).children(nodes);
}

function stripAnsi(text) {
  return String(text ?? "").replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, "");
}

function ansiColor(code) {
  const n = Number(code);
  if (n === 31 || n === 91) return T.red;
  if (n === 32 || n === 92) return T.green;
  if (n === 33 || n === 93) return T.amber;
  if (n === 34 || n === 94) return T.blue;
  if (n === 35 || n === 95) return T.amber;
  if (n === 36 || n === 96) return T.blue;
  if (n === 90) return T.ink3;
  return null;
}

function ansiSegments(line) {
  const out = [];
  let color = null;
  let last = 0;
  const re = /\x1b\[([0-9;]*)m/g;
  let match;
  while ((match = re.exec(line))) {
    if (match.index > last) out.push({ text: line.slice(last, match.index), color });
    const codes = String(match[1] || "0").split(";");
    for (const code of codes) {
      if (Number(code) === 0 || code === "") color = null;
      else color = ansiColor(code) || color;
    }
    last = match.index + match[0].length;
  }
  if (last < line.length) out.push({ text: line.slice(last), color });
  return out.length ? out : [{ text: line, color: null }];
}

function detailBlock(id, label, text) {
  const clean = stripAnsi(text);
  const all = clean.split("\n");
  const lines = all.length > 200 ? all.slice(-200) : all;
  const omitted = all.length > 200 ? `… 前面省略 ${all.length - 200} 行\n` : "";
  const hasAnsi = /\x1b\[/.test(String(text ?? ""));
  const shown = omitted + lines.join("\n");
  const el = prose(`db-${id}`, "```\n" + shown.slice(0, 120000) + "\n```");
  const colored = hasAnsi
    ? v_flex().w_full().min_w(0).px(10).pb(8).children(
        (omitted ? [omitted.trimEnd()] : []).concat(lines).map((line) =>
          h_flex().flex_wrap().children(
            ansiSegments(line).map((seg) => div().font_family(monoFont()).text_size(F.code).line_height(`${F.codeLh}px`).text_color(seg.color || T.ink2).child(seg.text)),
          ),
        ),
      )
    : div().w_full().min_w(0).px(4).pb(4).text_size(F.code).line_height(`${F.codeLh}px`).child(el);
  return v_flex()
    .w_full()
    .min_w(0)
    .my(2)
    .rounded(R.sm)
    .bg(T.block)
    .border_1()
    .border_color(T.line1)
    .overflow_hidden()
    .max_h(260)
    .overflow_y_scrollbar()
    .child(div().px(10).pt(6).text_size(11).line_height("18px").text_color(T.ink3).child(label))
    .child(colored);
}

function processRow(view, row) {
  const tools = row.group.filter((x) => x.kind === "tool");
  const running = tools.some((t) => t.status === "running");
  const failed = tools.some((t) => t.status === "error" || (typeof t.exitCode === "number" && t.exitCode !== 0));
  const head = h_flex()
    .id(`ph-${row.key}`)
    .tab_index(tabIndex(`ph-${row.key}`))
    .h(30)
    .px(6)
    .gap(6)
    .items_center()
    .rounded(R.sm)
    .cursor_pointer()
    .hover((s) => s.bg(T.hover))
    .on_click((_e, cx) => view.toggleProcess(row.key, cx))
    .on_key_down((e, cx) => { if (isActivationKey(e)) { view.toggleProcess(row.key, cx); cx.stop_propagation(); } })
    .child(icon(row.open ? "chevron-down" : "chevron-right", 12, T.caption))
    .when(running, (el) => el.child(spinner(12, T.blue)))
    .child(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(processSummary(row.group, view)))
    .when(failed, (el) => el.child(dot(T.red, 6)));
  const nodes = [head];
  if (row.open) {
    nodes.push(
      v_flex().w_full().min_w(0).pl(22).gap(2).max_h(400).overflow_y_scrollbar().children(
        row.group.map((item) => (item.kind === "thinking" ? thinkingRow(item) : toolRow(view, item))),
      ),
    );
  }
  return v_flex().w_full().min_w(0).children(nodes);
}

function renderRow(view, row, lastAssistantId) {
  if (row.kind === "earlier") {
    return h_flex().w_full().justify_center().pt(10).child(
      h_flex().w_full().max_w(COLUMN).px(24).justify_center().child(
        linkBtn("cip-earlier", row.count > 0 ? `显示更早的 ${row.count} 条` : "加载更早的消息", (c) => view.loadEarlier(c), T.ink3),
      ),
    );
  }
  const inner =
    row.kind === "user"
      ? userRow(view, row)
      : row.kind === "process"
        ? h_flex().w_full().justify_center().pt(6).child(v_flex().w_full().max_w(COLUMN).px(24).min_w(0).child(processRow(view, row)))
        : row.kind === "notice"
          ? noticeRow(view, row)
          : row.kind === "error"
            ? noticeRow(view, row)
            : row.kind === "block"
              ? assistantBlockRow(view, row, lastAssistantId)
              : assistantRow(view, row);
  const ids = row.item ? [row.item.id] : Array.isArray(row.group) ? row.group.map((entry) => entry.id) : [];
  const hit = ids.some((id) => view.searchHitIds && view.searchHitIds.has(id));
  const current = ids.some((id) => id === view.searchCurrentId);
  return div()
    .w_full()
    .min_w(0)
    .when(hit, (el) => el.bg(current ? T.warnSoft : T.block).rounded(R.sm))
    .child(inner);
}

/** The scrolling timeline, or a short status line when there is nothing yet. */
export function timelineView(view) {
  if (view.previewLoading && !view.items.length) {
    return h_flex().w_full().flex_1().items_center().justify_center().child(
      div().text_size(F.sm).text_color(T.ink3).child("正在读取对话…"),
    );
  }
  if (!view.items.length) {
    return h_flex().w_full().flex_1().items_center().justify_center().child(
      div().text_size(F.sm).text_color(T.ink3).child("还没有消息，在下方输入开始对话"),
    );
  }
  const rows = buildRows(view);
  let lastAssistantId = null;
  for (let i = view.items.length - 1; i >= 0; i--) {
    if (view.items[i].kind === "assistant") {
      lastAssistantId = view.items[i].id;
      break;
    }
  }
  return view.timeline.view(rows, (row) => renderRow(view, row, lastAssistantId), {
    thumb: T.line3,
    onNearTop: () => {
      if (!view.pageBusy && !view.pageFailed && view.pageMore !== false && !view.previewLoading && view.items.length) view.loadEarlier(view.viewCx);
    },
  });
}
