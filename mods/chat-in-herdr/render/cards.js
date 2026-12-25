// DSH-style cards above the composer: interactive questions / approvals,
// the agent's plan steps and the goal panel.
import { div } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { T, F, R, COLUMN } from "./tokens.js";
import { icon, primaryBtn, softBtn, linkBtn, spinner, menuShell, menuItem, popover, tabIndex, isActivationKey } from "./ui.js";
import { prose } from "./markdown.js";

function detailBox(id, text) {
  return div()
    .w_full()
    .min_w(0)
    .max_h(220)
    .overflow_y_scrollbar()
    .rounded(R.sm)
    .bg(T.block)
    .border_1()
    .border_color(T.line1)
    .px(4)
    .py(4)
    .text_size(F.code)
    .line_height(`${F.codeLh}px`)
    .child(prose(id, "```\n" + String(text) + "\n```"));
}

function diffBox(id, diff) {
  const lines = String(diff || "").split("\n").slice(0, 160);
  return v_flex().w_full().min_w(0).rounded(R.sm).bg(T.block).border_1().border_color(T.line1).overflow_y_scrollbar()
    .children(lines.map((line, i) => div().h(F.codeLh).px(10).whitespace_nowrap().text_size(F.code).line_height(`${F.codeLh}px`)
      .text_color(line.startsWith("+") ? T.green : line.startsWith("-") ? T.red : T.ink2)
      .child(`${String(i + 1).padStart(3, " ")}  ${line || " "}`)));
}

function card(children) {
  return v_flex()
    .w_full()
    .p(16)
    .gap(12)
    .rounded(R.lg)
    .bg(T.bg)
    .border_1()
    .border_color(T.line2)
    .shadow_xs()
    .children(children);
}

function radio(selected) {
  return h_flex()
    .w(16)
    .h(16)
    .rounded_full()
    .border_1()
    .border_color(selected ? T.blue : T.line3)
    .items_center()
    .justify_center()
    .flex_none()
    .when(selected, (el) => el.child(div().w(8).h(8).rounded_full().bg(T.blue)));
}

function checkbox(on) {
  return h_flex()
    .w(16)
    .h(16)
    .rounded(4)
    .border_1()
    .border_color(on ? T.blue : T.line3)
    .bg(on ? T.blue : T.bg)
    .items_center()
    .justify_center()
    .flex_none()
    .when(on, (el) => el.child(icon("check", 12, T.white)));
}

function badge(text) {
  return h_flex()
    .h(18)
    .px(6)
    .rounded(5)
    .bg(T.blueSoft)
    .items_center()
    .child(div().text_size(11).line_height("16px").text_color(T.blue).child(text));
}

function askHeader(view, ask, meta, cx) {
  return h_flex()
    .gap(8)
    .items_center()
    .child(div().flex_1().min_w(0).text_size(F.body).line_height("22px").font_semibold().text_color(T.ink).child(String(ask.title || "需要你的确认")))
    .when(Boolean(meta), (el) => el.child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.caption).child(meta)))
    .child(linkBtn("cip-ask-cancel", "取消", (c) => view.answerAsk({ cancelled: true }, c), T.ink3));
}

function questionsCard(view, ask, cx) {
  const questions = ask.questions;
  const question = view.currentAskQuestion();
  const selected = question && Array.isArray(view.askAnswers[question.id]) ? view.askAnswers[question.id] : [];
  const listMeta = view.askListMeta ? view.askListMeta(ask) : "";
  const pageMeta = `${view.askIndex + 1} / ${questions.length}`;
  const nodes = [askHeader(view, ask, listMeta ? `${listMeta} · ${pageMeta}` : pageMeta, cx)];
  if (ask.message) nodes.push(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(String(ask.message)));
  if (question) {
    nodes.push(
      h_flex()
        .gap(8)
        .items_center()
        .child(div().flex_1().min_w(0).text_size(F.body).line_height("22px").font_medium().text_color(T.ink).child(String(question.question || question.header || "")))
        .when(Boolean(question.multiSelect), (el) => el.child(div().text_size(F.cap).text_color(T.caption).child("可多选"))),
    );
    const options = Array.isArray(question.options) ? question.options : [];
    for (const [index, option] of options.entries()) {
      const label = String(option.label);
      const on = selected.includes(label);
      nodes.push(
        h_flex()
          .id(`cip-ask-q-${view.askIndex}-${index}`)
          .tab_index(tabIndex(`cip-ask-q-${view.askIndex}-${index}`))
          .gap(10)
          .items_start()
          .p(10)
          .rounded(10)
          .cursor_pointer()
          .when(on, (el) => el.bg(T.blueSoft))
          .hover((s) => s.bg(on ? T.blueSoft : T.hover))
          .on_click((_e, c) => view.toggleAskOption(question, label, c))
          .focus((el) => el.border_2().border_color(T.blue))
          .on_key_down((e, c) => { if (isActivationKey(e)) { view.toggleAskOption(question, label, c); c.stop_propagation(); } })
          .child(div().pt(1).child(question.multiSelect ? checkbox(on) : radio(on)))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(2)
              .child(
                h_flex()
                  .gap(6)
                  .items_center()
                  .child(div().text_size(F.body).line_height("22px").text_color(T.ink).child(label))
                  .when(Boolean(option.recommended), (el) => el.child(badge("推荐"))),
              )
              .when(Boolean(option.description), (el) =>
                el.child(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(String(option.description))),
              ),
          ),
      );
    }
    if (question.allowOther || !options.length) {
      nodes.push(
        h_flex()
          .id(`cip-ask-other-${view.askIndex}`)
          .gap(10)
          .items_center()
          .pl(26)
          .child(
            Input.new(view.askInput)
              .flex_1()
              .h(34)
              .px(10)
              .rounded(R.sm)
              .border_1()
              .border_color(T.line2)
              .bg(T.bg)
              .text_size(F.sm)
              .text_color(T.ink),
          ),
      );
    }
    const last = view.askIndex === questions.length - 1;
    nodes.push(
      h_flex()
        .gap(8)
        .items_center()
        .child(div().flex_1())
        .when(view.askIndex > 0, (el) => el.child(linkBtn("cip-ask-prev", "上一题", (c) => view.askNavigate(-1, c), T.ink2)))
        .when(!last, (el) => el.child(primaryBtn("cip-ask-next", "下一题 →", (c) => view.askNavigate(1, c))))
        .when(last, (el) => el.child(primaryBtn("cip-ask-submit", "提交", (c) => view.askSubmit(c)))),
    );
  }
  return card(nodes);
}

function choicesCard(view, ask, cx) {
  const nodes = [askHeader(view, ask, view.askListMeta ? view.askListMeta(ask) : "", cx)];
  if (ask.message) nodes.push(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(String(ask.message)));
  const hasDetails = Boolean(ask.command) || Boolean(ask.cwd) || (Array.isArray(ask.changes) && ask.changes.length > 0);
  if (ask.kind === "permission" && !hasDetails) {
    nodes.push(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.caption).child("Agent 未提供详情"));
  }
  if (ask.command) {
    nodes.push(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child("命令"));
    nodes.push(detailBox(`ask-cmd-${ask.id}`, ask.command));
  }
  if (ask.cwd) {
    nodes.push(
      h_flex().gap(6).items_center()
        .child(icon("folder", 13, T.ink3))
        .child(div().flex_1().min_w(0).truncate().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(String(ask.cwd))),
    );
  }
  if (Array.isArray(ask.changes) && ask.changes.length) {
    nodes.push(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child("文件修改"));
    for (const [i, change] of ask.changes.slice(0, 12).entries()) {
      const key = `${ask.id}:${i}`;
      const open = view.expandedAskDiff && view.expandedAskDiff.has(key);
      const added = String(change.diff || "").split("\n").filter((l) => l.startsWith("+")).length;
      const removed = String(change.diff || "").split("\n").filter((l) => l.startsWith("-")).length;
      nodes.push(
        h_flex().id(`cip-ask-file-${ask.id}-${i}`).gap(6).items_center().rounded(R.sm).cursor_pointer()
          .when(Boolean(change.diff), (el) => el.hover((s) => s.bg(T.hover)).on_click((_e, c) => view.toggleAskDiff(key, c)))
          .child(icon("file-text", 13, T.ink3))
          .child(div().flex_1().min_w(0).truncate().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink).child(String(change.path || "")))
          .when(Boolean(change.diff), (el) => el.child(div().text_size(F.cap).text_color(T.green).child(`+${added}`)).child(div().text_size(F.cap).text_color(T.red).child(`−${removed}`)))
          .when(Boolean(change.diff), (el) => el.child(icon(open ? "chevron-down" : "chevron-right", 12, T.caption))),
      );
      if (open && change.diff) nodes.push(diffBox(`ask-diff-${ask.id}-${i}`, change.diff));
    }
  }
  const choices = Array.isArray(ask.choices) ? ask.choices : [];
  const allows = choices.filter((choice) => choice.kind === "allow" || choice.kind === "allow_always");
  const denies = choices.filter((choice) => choice.kind !== "allow" && choice.kind !== "allow_always");
  const buttons = [];
  for (const [index, choice] of allows.entries()) {
    const label = String(choice.label ?? choice.id);
    const id = `cip-ask-choice-${index}`;
    if (choice.kind === "allow") buttons.push(primaryBtn(id, label, (c) => view.answerAsk({ choice: choice.id }, c)));
    else buttons.push(softBtn(id, label, (c) => view.answerAsk({ choice: choice.id }, c)));
  }
  if (denies.length === 1) {
    const choice = denies[0];
    buttons.push(softBtn("cip-ask-choice-deny", String(choice.label ?? choice.id), (c) => view.answerAsk({ choice: choice.id }, c)));
  } else if (denies.length > 1) {
    const first = denies[0];
    const menu = menuShell(180).children(
      denies.map((choice, i) => menuItem(`cip-deny-${i}`, String(choice.label ?? choice.id), false, (c) => {
        view.rejectMenuOpen = false;
        view.answerAsk({ choice: choice.id }, c);
      })),
    );
    const trigger = h_flex()
      .id("cip-ask-choice-deny")
      .h(30)
      .px(12)
      .gap(4)
      .items_center()
      .justify_center()
      .rounded(R.sm)
      .border_1()
      .border_color(T.line2)
      .bg(T.bg)
      .cursor_pointer()
      .hover((s) => s.bg(T.hover))
      .on_click((_e, c) => {
        view.rejectMenuOpen = !view.rejectMenuOpen;
        view.changed();
      })
      .child(div().text_size(F.sm).line_height(`${F.smLh}px`).font_medium().text_color(T.ink).child(String(first.label ?? first.id)))
      .child(icon("chevron-down", 12, T.caption));
    buttons.push(popover("cip-reject-menu", "bottom_right", Boolean(view.rejectMenuOpen), (open, c) => {
      view.rejectMenuOpen = open;
      view.changed();
    }, trigger, menu));
  }
  nodes.push(h_flex().gap(8).flex_wrap().items_center().when(Boolean(view.askBusy), (el) => el.opacity(0.5)).children(buttons));
  return card(nodes);
}

function simpleCard(view, ask, cx) {
  const nodes = [askHeader(view, ask, view.askListMeta ? view.askListMeta(ask) : "", cx)];
  if (ask.message) nodes.push(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(String(ask.message)));
  if (Array.isArray(ask.options) && ask.options.length) {
    nodes.push(
      h_flex().gap(8).flex_wrap().children(
        ask.options.map((option, index) =>
          softBtn(`cip-ask-opt-${index}`, String(option), (c) => view.answerAsk({ choice: String(option) }, c)),
        ),
      ),
    );
  } else if (ask.kind === "confirm") {
    nodes.push(
      h_flex().gap(8).child(primaryBtn("cip-ask-yes", "确认", (c) => view.answerAsk({ confirmed: true }, c))).child(
        softBtn("cip-ask-no", "取消", (c) => view.answerAsk({ confirmed: false }, c)),
      ),
    );
  } else if (ask.kind === "input" || ask.kind === "editor") {
    nodes.push(
      h_flex()
        .gap(8)
        .items_center()
        .child(Input.new(view.askInput).flex_1().h(34).px(10).rounded(R.sm).border_1().border_color(T.line2).bg(T.bg).text_size(F.sm).text_color(T.ink))
        .child(primaryBtn("cip-ask-text-submit", "提交", (c) => view.answerAsk({ value: view.askInput.value() }, c))),
    );
  } else {
    nodes.push(
      h_flex()
        .gap(8)
        .items_center()
        .child(Input.new(view.askInput).flex_1().h(34).px(10).rounded(R.sm).border_1().border_color(T.line2).bg(T.bg).text_size(F.sm).text_color(T.ink))
        .child(primaryBtn("cip-ask-text-submit", "提交", (c) => view.answerAsk({ value: view.askInput.value() }, c))),
    );
  }
  return card(nodes);
}

function askCard(view, cx) {
  const ask = view.ask;
  if (Array.isArray(ask.questions) && ask.questions.length) return questionsCard(view, ask, cx);
  if (Array.isArray(ask.choices) && ask.choices.length) return choicesCard(view, ask, cx);
  return simpleCard(view, ask, cx);
}

function stepGlyph(status) {
  if (status === "completed") return icon("circle-check", 14, T.green);
  if (status === "inProgress") return spinner(13, T.blue);
  return icon("circle", 14, T.caption);
}

function planCard(view, cx) {
  const plan = view.plan;
  const steps = Array.isArray(plan.steps) ? plan.steps : [];
  const expanded = view.planExpanded || steps.length <= 6;
  const shown = expanded ? steps : steps.slice(0, 5);
  const nodes = [
    h_flex()
      .gap(6)
      .items_center()
      .child(icon("list-checks", 15, T.ink2))
      .child(div().flex_1().text_size(F.body).line_height("22px").font_semibold().text_color(T.ink).child("计划"))
      .when(steps.length > 0, (el) => el.child(div().text_size(F.cap).text_color(T.caption).child(`${steps.filter((s) => s.status === "completed").length} / ${steps.length}`))),
  ];
  if (plan.explanation) nodes.push(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink3).child(String(plan.explanation)));
  if (steps.length) {
    nodes.push(
      v_flex().gap(8).children(
        shown.map((step) =>
          h_flex()
            .gap(8)
            .items_start()
            .child(div().pt(3).child(stepGlyph(step.status)))
            .child(
              div()
                .flex_1()
                .min_w(0)
                .text_size(F.body)
                .line_height("22px")
                .text_color(step.status === "completed" ? T.ink3 : T.ink)
                .child(String(step.text ?? "")),
            ),
        ),
      ),
    );
    if (!expanded) nodes.push(h_flex().child(linkBtn("cip-plan-more", `展开全部 ${steps.length} 步`, (c) => view.togglePlanExpanded(c), T.ink3)));
  }
  nodes.push(
    h_flex()
      .gap(8)
      .items_center()
      .child(div().flex_1())
      .child(primaryBtn("cip-plan-run", "实施计划", (c) => view.implementPlan(c))),
  );
  return card(nodes);
}

function goalCard(view, cx) {
  const objective = view.goalObjective();
  const status = view.goalStatus();
  const nodes = [
    h_flex()
      .gap(6)
      .items_center()
      .child(icon("sparkles", 15, T.ink2))
      .child(div().flex_1().text_size(F.body).line_height("22px").font_semibold().text_color(T.ink).child("目标"))
      .when(Boolean(status), (el) => el.child(div().text_size(F.cap).text_color(T.caption).child(status)))
      .child(linkBtn("cip-goal-close", "关闭", (c) => view.closeGoal(c), T.ink3)),
  ];
  if (objective) nodes.push(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink).child(objective));
  nodes.push(
    h_flex()
      .gap(8)
      .items_center()
      .child(Input.new(view.goalInput).flex_1().h(34).px(10).rounded(R.sm).border_1().border_color(T.line2).bg(T.bg).text_size(F.sm).text_color(T.ink))
      .child(primaryBtn("cip-goal-set", "创建 / 更新", (c) => view.setControl("goal", { action: "create", objective: view.goalInput.value() }, c))),
  );
  nodes.push(
    h_flex()
      .gap(8)
      .children([
        softBtn("cip-goal-pause", "暂停", (c) => view.setControl("goal", { action: "paused", objective: "" }, c)),
        softBtn("cip-goal-resume", "继续", (c) => view.setControl("goal", { action: "active", objective: "" }, c)),
        softBtn("cip-goal-clear", "清除", (c) => view.setControl("goal", { action: "clear", objective: "" }, c)),
      ]),
  );
  return card(nodes);
}

/** All floating cards above the composer, centered on the reading column. */
function permConfirmCard(view, cx) {
  return card([
    h_flex()
      .gap(8)
      .items_center()
      .child(icon("shield", 16, T.amber))
      .child(div().flex_1().text_size(F.body).line_height("22px").font_semibold().text_color(T.ink).child("启用完全访问？")),
    div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child("会关闭沙箱限制，并且不再询问就直接执行命令和修改文件。"),
    h_flex()
      .gap(8)
      .items_center()
      .child(div().flex_1())
      .child(softBtn("cip-perm-cancel", "取消", (c) => view.cancelFullAccess(c)))
      .child(primaryBtn("cip-perm-confirm", "确认启用", (c) => view.confirmFullAccess(c))),
  ]);
}

function progressStrip(view, cx) {
  const steps = Array.isArray(view.progress) ? view.progress : [];
  if (!steps.length) return null;
  const done = steps.filter((step) => step.status === "completed").length;
  const current = steps.find((step) => step.status === "inProgress") || steps.find((step) => step.status !== "completed");
  return v_flex()
    .w_full()
    .gap(6)
    .child(
      h_flex()
        .id("cip-progress")
        .h(26)
        .px(8)
        .gap(6)
        .items_center()
        .rounded(R.sm)
        .cursor_pointer()
        .hover((s) => s.bg(T.hover))
        .on_click((_e, c) => view.toggleProgress(c))
        .child(icon(view.progressOpen ? "chevron-down" : "chevron-right", 12, T.caption))
        .child(
          div()
            .text_size(F.cap)
            .line_height(`${F.capLh}px`)
            .text_color(T.ink3)
            .child(`${done} / ${steps.length}${current ? "  " + String(current.text ?? "") : ""}`),
        ),
    )
    .when(Boolean(view.progressOpen), (el) =>
      el.child(
        card(
          steps.map((step) =>
            h_flex()
              .gap(8)
              .items_start()
              .child(div().pt(2).child(stepGlyph(step.status)))
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .text_size(F.sm)
                  .line_height(`${F.smLh}px`)
                  .text_color(step.status === "completed" ? T.ink3 : T.ink)
                  .child(String(step.text ?? "")),
              ),
          ),
        ),
      ),
    );
}

export function renderCards(view, cx) {
  const kids = [];
  if (view.progress && Array.isArray(view.progress) && view.progress.length) kids.push(progressStrip(view, cx));
  if (view.permConfirm) kids.push(permConfirmCard(view, cx));
  if (view.ask) kids.push(askCard(view, cx));
  if (view.plan) kids.push(planCard(view, cx));
  if (view.goalOpen) kids.push(goalCard(view, cx));
  if (!kids.length) return null;
  return h_flex()
    .w_full()
    .justify_center()
    .child(v_flex().w_full().max_w(COLUMN).px(24).pb(8).gap(8).children(kids));
}
