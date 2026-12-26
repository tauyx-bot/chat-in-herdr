// Approvals, questions and a finished plan, with the answers caught before they leave the mod.
const diff = Array.from({ length: 400 }, (_, i) => `+const line${i} = ${i};`).join("\n");

export default async function asks(view, { wait, until, log, patch, shot }) {
  view.selectSession(view.filteredSessions()[0], view.viewCx);
  await until(() => !view.previewLoading && view.stateByKey[view.selectedKey], 8000);
  const answers = [];
  // What a key press hands the card.
  const enter = (held = false) => [
    { key: "enter", keystroke: "enter", is_held: held },
    { stop_propagation() {}, spawn: (task) => view.viewCx.spawn(task) },
  ];
  const request = view.request;
  view.request = function (op, extra, ...rest) {
    if (op === "session.answer") {
      answers.push(extra.answer);
      return Promise.resolve({});
    }
    if (op === "session.send") return Promise.reject(new Error("test: not sent"));
    return request.call(this, op, extra, ...rest);
  };
  const expect = (label, value, wanted) => {
    const ok = JSON.stringify(value) === JSON.stringify(wanted);
    log(`${ok ? "ok   " : "ERROR"} ${label}: ${JSON.stringify(value)}${ok ? "" : ` instead of ${JSON.stringify(wanted)}`}`);
  };
  const show = async (ask) => {
    answers.length = 0;
    patch([{ op: "asks", list: ask ? [ask] : [] }]);
    await wait(600); // past the card's first 500 ms
  };
  const choices = [
    { id: "accept", label: "允许一次", kind: "allow" },
    { id: "always", label: "本会话始终允许", kind: "allow_always" },
    { id: "decline", label: "拒绝", kind: "deny" },
  ];

  view.composer.focus();
  await show({ id: "a1", kind: "permission", title: "运行命令？", command: "npm run build", cwd: "C:\\project", choices });
  view.askEnter(view.viewCx);
  await wait(100);
  expect("Enter in the composer approves nothing", answers, []);
  expect("and moves to the card", view.askFocus.is_focused(), true);
  view.askKey(...enter());
  expect("a double press approves nothing", answers, []);
  await shot("command");
  await wait(550);
  view.askKey(...enter(true));
  expect("a held Enter approves nothing", answers, []);
  view.askKey(...enter());
  await wait(100);
  expect("Enter on the card allows once", answers, [{ choice: "accept" }]);

  await show({ id: "a2", kind: "permission", title: "允许这个操作？", choices });
  view.askEnter(view.viewCx);
  await wait(600);
  view.askKey(...enter());
  expect("no details: Enter approves nothing", answers, []);
  await shot("no-details");
  view.askDeny(view.viewCx);
  await wait(100);
  expect("Esc on the card denies", answers, [{ choice: "decline" }]);

  const changes = Array.from({ length: 15 }, (_, i) => ({ path: `src/very/long/folder/name/file-${i}.ts`, kind: i ? "update" : "add", diff: i ? "@@ -10,2 +10,3 @@\n a\n-b\n+c\n+d" : diff }));
  await show({ id: "a3", kind: "permission", title: "修改文件？", changes, permissions: ["写入 C:\\project 以外的文件夹", "访问网络 example.com"], choices });
  view.toggleAskDiff("a3:0", view.viewCx);
  view.toggleAskDiff("a3:1", view.viewCx);
  await shot("changes");
  view.handleEscape(view.viewCx);
  expect("Esc elsewhere doesn't answer", answers, []);

  await show({
    id: "q", kind: "questions", title: "需要你的选择",
    questions: [
      { id: "q1", question: "你希望使用哪种实现方式？", options: [{ label: "使用原生组件", description: "保留现有架构。", recommended: true }, { label: "使用独立 Web 界面" }], allowOther: true },
      { id: "q2", multiSelect: true, question: "还需要哪些能力？", options: [{ label: "导出" }, { label: "搜索" }] },
    ],
  });
  view.toggleAskOption(view.ask.questions[0], "使用原生组件", view.viewCx);
  await shot("questions");
  view.askEnter(view.viewCx);
  view.toggleAskOption(view.ask.questions[1], "搜索", view.viewCx);
  view.askEnter(view.viewCx);
  await wait(100);
  expect("Enter goes through the questions", answers, [{ answers: { q1: ["使用原生组件"], q2: ["搜索"] } }]);

  await show({ id: "i", kind: "input", title: "分支叫什么？" });
  view.askInput.set_value("feature/x");
  view.askSubmitInput();
  await wait(100);
  expect("Enter in the text box submits it", answers, [{ value: "feature/x" }]);

  await show(null);
  patch([{ op: "set", field: "phase", value: "idle" }, { op: "set", field: "plan", value: { id: "plan-1" } }]);
  await shot("plan");
  view.revisePlan(view.viewCx);
  expect("revising puts the plan away", view.plan, null);

  // A failed message must not cost what was typed since.
  view.setComposer("第一条");
  view.send(view.viewCx);
  view.setComposer("第二条，还在写");
  await until(() => view.items.some((item) => item.failed), 3000);
  const failed = view.items.find((item) => item.failed);
  expect("a message that failed stays", failed?.text, "第一条");
  expect("and the composer is untouched", view.composer.value(), "第二条，还在写");
  patch([{ op: "set", field: "phase", value: "working" }, { op: "queue", list: [{ id: "k1", text: "排队的消息，带两张图", attachments: 2 }, { id: "k2", text: "", attachments: 1 }] }]);
  await shot("queue-failed");
  if (failed) view.restoreItem(failed, view.viewCx);
  expect("put back in front of it", view.composer.value(), "第一条\n\n第二条，还在写");
  expect("the bubble is gone", view.items.some((item) => item.failed), false);
  view.setComposer("");
  view.request = request;
  view.openState(view.selectedKey);
}
