// Pure state helpers for the mod (no Herdr or agent access).
export function stateDirFromHome(appHome) {
  return appHome().replace(/([\\/])herdr-app[\\/]?$/, "$1chat-in-herdr");
}

export function parseJson(text) {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}

export function messageOf(error) {
  return String(error?.message ?? error);
}

/** Plan2 §5.7: what happened, in a sentence — the raw text stays behind "详情". */
export function friendlyError(raw) {
  const text = String(raw ?? "");
  if (/not found|未安装|ENOENT|no such file/i.test(text)) return "这台机器上没有找到对应的 Agent";
  if (/login|未登录|unauthorized|401|authentication/i.test(text)) return "Agent 需要登录，请在终端里登录后再试";
  if (/unavailable|connect|ECONNREFUSED|timed out|连接/i.test(text)) return "连不上这台机器，历史仍可查看";
  if (/not supported|未支持|不支持/i.test(text)) return "当前 Agent 不支持这个操作";
  if (/closed|exited|crash|中断/i.test(text)) return "任务中断，已完成的内容已保留";
  if (/send|发送/i.test(text)) return "消息没有发出，内容已保留";
  if (/HTTP|status|500|400|failed|错误|error/i.test(text)) return "出错了，已输入的内容已保留";
  return text || "出错了";
}

export function wait(cx, ms) {
  return new Promise((resolve) => cx.timer.after(ms, () => resolve()));
}

export function sessionLiveKey(provider, id, machine) {
  return `${machine || "local"}:${provider}:${id}`;
}

/** Runtime session phase → the status the existing widgets understand. */
export function phaseStatus(phase) {
  if (phase === "working") return "working";
  if (phase === "starting") return "connecting";
  if (phase === "error") return "error";
  return "connected";
}

const squeezed = new WeakMap(); // item → its text without whitespace

function squeeze(item) {
  let text = squeezed.get(item);
  if (text === undefined) {
    text = String(item.text ?? "");
    const query = item.kind === "user" ? /<user_query>([\s\S]*?)<\/user_query>/.exec(text) : null; // Cursor wraps what was typed
    text = (query ? query[1] : text).replace(/\s+/g, "");
    squeezed.set(item, text);
  }
  return text;
}

/** Clocks and write delays: a message is on file at most this much "before" it was shown live. */
const SLACK_MS = 60_000;
const CLIPPED = 16_000; // history texts are cut there, with "…" added

/** Whether a history item and a live one are the same message. Agents don't always keep the id. */
function sameItem(base, live) {
  if (base.id === live.id) return true;
  if (base.kind !== live.kind || base.kind === "tool") return false;
  // An equal text from long before is another message ("continue" is sent many times).
  if (base.time && live.time && base.time < live.time - SLACK_MS) return false;
  const a = squeeze(base);
  const b = squeeze(live);
  if (base.images || live.images) {
    if (!base.images && live.images && b && !live.imageRefs?.some(Boolean) && base.time && base.time === live.time && /^<image\b/i.test(base.text)) {
      const tags = base.text.match(/<image\b[^>]*>/gi) || [];
      return tags.length === live.images && base.text.replace(/<image\b[^>]*>/gi, '').replace(/\s+/g, '') === b;
    }
    if (!base.imageRefs?.length || base.images !== live.images || base.imageRefs.length !== live.imageRefs?.length) return false;
    if (!base.imageRefs.every((ref,i) => ref && ref === live.imageRefs[i])) return false;
    // Pictures without a word: Cursor's history has no times, so there the pictures alone decide.
    if (!a && !b) return !base.time || Boolean(live.time && Math.abs(base.time - live.time) <= SLACK_MS);
  }
  if (!a || !b) return false;
  if (a === b) return true;
  if (String(base.text).length > CLIPPED && a.endsWith("…")) return b.startsWith(a.slice(0, -1));
  return live.images > 0 && a.includes(b); // the file also describes the pictures
}

let plan = null; // the last matching: {base, ids, at (live index → base index or -1)}

function matchItems(base, live) {
  const ids = live.map((item) => item.id).join("\n");
  if (plan && plan.base === base && plan.ids === ids) return plan.at;
  let from = 0;
  const at = live.map((item) => {
    for (let i = from; i < base.length; i++) {
      if (!sameItem(base[i], item)) continue;
      from = i + 1;
      return i;
    }
    return -1;
  });
  plan = { base, ids, at };
  return at;
}

/**
 * History read from the agent's file plus the Runtime's live items, each message
 * once and in order. The live copy of a message wins (it has the running state
 * and full ids); live items that aren't on file go where their time puts them.
 */
export function mergeTimeline(base, live) {
  if (!live.length) return base;
  if (!base.length) return live;
  const at = matchItems(base, live);
  const out = [];
  let next = 0; // the next base item to place
  let loose = []; // live items not on file, waiting for their place
  const placeBase = (end) => {
    for (; next < end; next++) {
      const item = base[next];
      while (loose.length && item.time && loose[0].time && item.time > loose[0].time + SLACK_MS) out.push(loose.shift());
      out.push(item);
    }
    out.push(...loose);
    loose = [];
  };
  live.forEach((item, i) => {
    if (at[i] < 0) {
      loose.push(item);
      return;
    }
    placeBase(at[i]);
    const history = base[at[i]];
    out.push(history.imageRefs && !item.imageRefs ? { ...item, imageRefs: history.imageRefs } : item);
    next = at[i] + 1;
  });
  placeBase(base.length);
  return out;
}

/** A freshly read tail of the history, keeping the older pages already loaded in front of it. */
export function joinPages(loaded, latest) {
  const at = latest.length ? loaded.findIndex((item) => item.id === latest[0].id) : -1;
  return at > 0 ? [...loaded.slice(0, at), ...latest] : latest;
}

/** Applies a session.patch's ops on a local copy of the snapshot. */
export function applyOps(state, ops) {
  const next = { ...state, items: [...(state.items || [])], asks: [...(state.asks || [])], queue: [...(state.queue || [])] };
  for (const op of ops) {
    if (op.op === "set") next[op.field] = op.value;
    else if (op.op === "upsert") {
      const index = next.items.findIndex((item) => item.id === op.item.id);
      if (index >= 0) next.items[index] = { ...next.items[index], ...op.item };
      else next.items.push(op.item);
    } else if (op.op === "append") {
      const index = next.items.findIndex((item) => item.id === op.id);
      if (index >= 0) next.items[index] = { ...next.items[index], text: String(next.items[index].text ?? "") + op.text };
    } else if (op.op === "remove") next.items = next.items.filter((item) => item.id !== op.id);
    else if (op.op === "asks") next.asks = [...op.list];
    else if (op.op === "queue") next.queue = [...op.list];
  }
  next.rev = state.rev + 1;
  return next;
}
