export default async (view, { wait, until, log }) => {
  await until(() => view.state === "ready" || view.state === "error", 12000);
  const session = view.filteredSessions()[0];
  if (session) view.selectSession(session, view.viewCx);
  await until(() => !view.previewLoading, 8000);
  const ask = {
    id: "ask-ui-1", kind: "questions", title: "你希望使用哪种实现方式？",
    questions: [
      { id: "q1", header: "方式", question: "你希望使用哪种实现方式？", options: [
        { label: "使用原生组件", description: "保留现有架构，兼容性更好。", recommended: true },
        { label: "使用独立 Web 界面", description: "页面渲染更加灵活。" },
      ], allowOther: true },
      { id: "q2", multiSelect: true, question: "还需要哪些能力？", options: [{ label: "导出" }, { label: "搜索" }, { label: "快捷键" }] },
    ],
  };
  view.asksByKey = { ...view.asksByKey, [view.selectedKey]: [ask] };
  view.askSeenId = null;
  view.resetAskUi(ask);
  view.toggleAskOption(ask.questions[0], "使用原生组件", view.viewCx);
  view.askNavigate(1, view.viewCx);
  view.toggleAskOption(ask.questions[1], "搜索", view.viewCx);
  view.askNavigate(-1, view.viewCx);
  view.changed();
  await wait(300);
  log(`asks rendered index=${view.askIndex} answers=${JSON.stringify(view.askAnswers)}`);
};
