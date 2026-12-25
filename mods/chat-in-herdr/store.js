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
