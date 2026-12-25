export default async (view, { wait, until, log, panel }) => {
  await until(() => view.state === "ready" || view.state === "error", 12000);
  const session = view.filteredSessions()[0];
  if (session) view.selectSession(session, view.viewCx);
  await until(() => !view.previewLoading, 8000);
  const paragraph = "这是一段用于流式性能测试的中文文本，描述一个较长的任务执行过程，包含列表、代码与公式 $x+y$ 的混合渲染。我们需要确认在长回答持续追加时，界面只重建可见行，保持输入和侧栏响应。";
  const piece = `${paragraph.repeat(11)}\n\n\`\`\`ts\nconst step = 1;\n\`\`\`\n\n- 条目一\n- 条目二\n\n`;
  let text = "";
  const samples = [];
  const renders = [];
  for (let i = 0; i < 60; i++) {
    text += piece;
    view.items = [
      { id: "perf-user", kind: "user", text: "压测" },
      { id: "perf-assistant", kind: "assistant", text },
    ];
    const before = panel ? panel.ms : 0;
    view.changed();
    await wait(16);
    samples.push(Date.now());
    if (panel) renders.push(panel.ms - before);
  }
  renders.sort((a, b) => a - b);
  const p95 = renders.length ? renders[Math.floor(renders.length * 0.95)] : 0;
  log(`long-stream chars=${text.length} frames=${renders.length} p95=${p95}ms max=${renders[renders.length - 1] || 0}ms`);
};


