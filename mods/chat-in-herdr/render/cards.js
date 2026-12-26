// DSH-style cards above the composer: interactive questions / approvals,
// the agent's plan steps and the goal panel.
import { div } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { T, F, R, columns, monoFont } from "./tokens.js";
import { icon, iconBtn, primaryBtn, softBtn, linkBtn, spinner, menuShell, menuItem, popover, tabIndex, isActivationKey } from "./ui.js";
import { prose } from "./markdown.js";
import { diffLines, diffStat } from "./diff.js";

const FILES_SHOWN = 12;
const LINES_SHOWN = 160;

function detailBox(view, id, text) {
  const width = columns(view).dock;
  const maxUnits = Math.max(16, Math.floor((width - 116) / (F.code * 0.68)));
  const rows = [];
  for (const line of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    let part = '', units = 0;
    for (const char of line) {
      const n = char === '\t' ? 4 : char.codePointAt(0) > 255 ? 2 : 1;
      if (units + n > maxUnits) { rows.push(part); part = ''; units = 0; }
      part += char;
      units += n;
    }
    rows.push(part || ' ');
  }
  return div()
    .id(id)
    .w_full()
    .min_w(0)
    .max_h(220)
    .overflow_y_scrollbar()
    .rounded(R.sm).bg(T.block).px(10).py(8)
    .child(v_flex().w_full().min_w(0).children(rows.map(row => div().font_family(monoFont()).text_color(T.ink)
      .text_size(F.code).line_height(`${F.codeLh}px`).child(row))));
}

function diffBox(view, id, change) {
  const all = diffLines(change.diff, change.kind);
  const lines = all.slice(0, LINES_SHOWN + (view.moreShown[id] ?? 0));
  const width = Math.max(3, ...lines.map((line) => String(line.no ?? "").length));
  return v_flex().w_full().min_w(0).rounded(R.sm).bg(T.block).border_1().border_color(T.line1).max_h(320).overflow_y_scrollbar()
    .children(lines.map(({ no, sign, text }) => div().h(F.codeLh).flex_none().px(10).whitespace_nowrap().font_family(monoFont()).text_size(F.code).line_height(`${F.codeLh}px`)
      .bg(sign === '+' ? T.added : sign === '-' ? T.removed : T.block)
      .text_color(sign === "+" ? T.green : sign === "-" ? T.red : sign === "@" ? T.caption : T.ink2)
      .child(`${String(no ?? "").padStart(width, " ")}  ${text || " "}`)))
    .when(all.length > lines.length, (el) => el.child(more(`more-${id}`, `还有 ${all.length - lines.length} 行，继续显示`, () => view.showMore(id, 400))));
}

function more(id, label, onClick) {
  return h_flex().flex_none().px(4).child(linkBtn(id, label, onClick, T.blue));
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

/** The middle of a card. It scrolls when it is long, so the buttons and the composer stay in the window. */
function cardBody(view, id, nodes) {
  if (!nodes.length) return null;
  return div()
    .id(id)
    .w_full()
    .min_w(0)
    .max_h(Math.max(120, view.height - 400))
    .overflow_y_scrollbar()
    .child(v_flex().w_full().min_w(0).gap(12).children(nodes));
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
    .child(icon(ask.kind === 'permission' ? 'shield' : 'message', 16, ask.kind === 'permission' ? T.amber : T.ink3))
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
  const footer = [];
  const nodes = [];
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
    footer.push(
      h_flex()
        .gap(8)
        .items_center()
        .child(div().flex_1())
        .when(view.askIndex > 0, (el) => el.child(linkBtn("cip-ask-prev", "上一题", (c) => view.askNavigate(-1, c), T.ink2)))
        .when(!last, (el) => el.child(primaryBtn("cip-ask-next", "下一题 →", (c) => view.askNavigate(1, c))))
        .when(last, (el) => el.child(primaryBtn("cip-ask-submit", "提交", (c) => view.askSubmit(c)))),
    );
  }
  const header = askHeader(view, ask, listMeta ? `${listMeta} · ${pageMeta}` : pageMeta, cx);
  return card([header, cardBody(view, `cip-ask-body-${view.askIndex}`, nodes), ...footer].filter(Boolean));
}

function choicesCard(view, ask, cx) {
  const nodes = [];
  if (ask.message) nodes.push(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child(String(ask.message)));
  const blind = ask.kind === "permission" && !view.hasAskDetails(ask);
  if (blind) {
    nodes.push(div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.amber).child("Agent 没有说明具体要做什么，请确认后再点按钮"));
  }
  if (ask.permissions?.length) {
    nodes.push(
      v_flex().gap(4).children([
        div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child("要求的权限"),
        ...ask.permissions.map((line) =>
          h_flex().gap(6).items_start()
            .child(div().pt(3).child(icon("shield", 13, T.amber)))
            .child(div().flex_1().min_w(0).text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink).child(String(line)))),
      ]),
    );
  }
  if (ask.command) {
    const id = `ask-cmd-${ask.id}`;
    nodes.push(v_flex().w_full().min_w(0).child(h_flex().items_center()
      .child(div().flex_1().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child("命令"))
      .child(iconBtn(`copy-${id}`, view.copied === id ? 'check' : 'copy', c => view.copyText(id, String(ask.command), c),
        { tip: view.copied === id ? '已复制' : '复制完整命令', size: 14 })))
      .child(detailBox(view, id, ask.command)));
  }
  if (ask.cwd) {
    nodes.push(
      h_flex().gap(6).items_center()
        .child(icon("folder", 13, T.ink3))
        .child(div().flex_1().min_w(0).truncate().tooltip(String(ask.cwd)).text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(String(ask.cwd))),
    );
  }
  if (Array.isArray(ask.changes) && ask.changes.length) {
    const filesKey = `${ask.id}:files`;
    const files = ask.changes.slice(0, FILES_SHOWN + (view.moreShown[filesKey] ?? 0));
    nodes.push(div().text_size(F.cap).line_height(`${F.capLh}px`).text_color(T.ink3).child(ask.changes.length > 1 ? `文件修改 · ${ask.changes.length} 个文件` : "文件修改"));
    for (const [i, change] of files.entries()) {
      const key = `${ask.id}:${i}`;
      const open = view.expandedAskDiff && view.expandedAskDiff.has(key);
      const { added, removed } = change.diff ? diffStat(change.diff, change.kind) : { added: 0, removed: 0 };
      nodes.push(
        h_flex().id(`cip-ask-file-${ask.id}-${i}`).gap(6).items_center().rounded(R.sm).cursor_pointer()
          .when(Boolean(change.diff), (el) => el.hover((s) => s.bg(T.hover)).on_click((_e, c) => view.toggleAskDiff(key, c)))
          .child(icon("file-text", 13, T.ink3))
          .child(div().flex_1().min_w(0).truncate().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink).child(String(change.path || "")))
          .when(Boolean(change.diff), (el) => el.child(div().text_size(F.cap).text_color(T.green).child(`+${added}`)).child(div().text_size(F.cap).text_color(T.red).child(`−${removed}`)))
          .when(Boolean(change.diff), (el) => el.child(icon(open ? "chevron-down" : "chevron-right", 12, T.caption))),
      );
      if (open && change.diff) nodes.push(diffBox(view, `ask-diff-${ask.id}-${i}`, change));
    }
    if (files.length < ask.changes.length) nodes.push(more("cip-ask-more-files", `还有 ${ask.changes.length - files.length} 个文件，继续显示`, () => view.showMore(filesKey, 50)));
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
  const footer = h_flex().gap(8).flex_wrap().items_center().children(buttons);
  return card([askHeader(view, ask, view.askListMeta(ask), cx), cardBody(view, "cip-ask-body", nodes), footer].filter(Boolean));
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
  if (view.askBusy) return card([h_flex().h(30).gap(8).items_center()
    .child(spinner(14, T.ink3))
    .child(div().flex_1().min_w(0).truncate().text_size(F.sm).text_color(T.ink2).child(String(ask.title || '正在提交…')))]);
  const el = ask.questions?.length ? questionsCard(view, ask, cx) : ask.choices?.length ? choicesCard(view, ask, cx) : simpleCard(view, ask, cx);
  return el
    .id("cip-ask-card")
    .key_context("cih-ask")
    .track_focus(view.askFocus)
    .focus((style) => style.border_color(T.blue))
    .on_action("cih_ask_deny", (_e, c) => view.askDeny(c))
    .on_key_down((e, c) => view.askKey(e, c));
}

function stepGlyph(status) {
  if (status === "completed") return icon("circle-check", 14, T.green);
  if (status === "inProgress") return spinner(13, T.blue);
  return icon("circle", 14, T.caption);
}

/** A plan the agent finished; its text is the last message above. */
function planCard(view, cx) {
  return card([
    h_flex().gap(6).items_center()
      .child(icon("list-checks", 15, T.ink2))
      .child(div().flex_1().text_size(F.body).line_height("22px").font_semibold().text_color(T.ink).child("计划已就绪")),
    div().text_size(F.sm).line_height(`${F.smLh}px`).text_color(T.ink2).child("实施会退出计划模式，按“自动”权限开始修改文件。"),
    h_flex().gap(8)
      .child(primaryBtn("cip-plan-run", "实施计划", (c) => view.implementPlan(c)))
      .child(softBtn("cip-plan-revise", "继续修改", (c) => view.revisePlan(c))),
  ]);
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
    .child(v_flex().w_full().max_w(columns(view).dock).pb(8).gap(8).children(kids));
}
