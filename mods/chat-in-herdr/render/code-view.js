import { Editor, EditorState } from 'gpui-base';
import { F, T, monoFont } from './tokens.js';

const languages = new Map(Object.entries({
  javascript: 'js', typescript: 'js', ts: 'js', tsx: 'js', jsx: 'js', python: 'py',
  shell: 'sh', bash: 'sh', zsh: 'sh', jsonc: 'json', toml: 'yaml', yml: 'yaml', vue: 'html',
}));

export function codeLanguage(info) {
  const lang = String(info || 'txt').trim().split(/\s+/)[0].toLowerCase();
  return languages.get(lang) || lang;
}

export function codeWindow(block, expanded) {
  const total = block.lines.length;
  const count = expanded ? total : Math.min(total, 24);
  return { text: count === total ? block.code : block.lines.slice(0, count).join('\n'), total, count };
}

// The host requires retained editor creation and updates outside render().
export function codeHeight(view, count) {
  return Math.min(Math.max(180, Math.floor(view.height * 0.55)), count * F.codeLh + 12);
}

export function codeView(view, key, block, value, count) {
  const slots = view.editors ??= new Map();
  const id = JSON.stringify([view.selectedKey, key, block.lang, F.code]);
  let slot = slots.get(id);
  if (!slot) { slot = {}; slots.set(id, slot); }
  slot.visible = true;
  slot.next = value;
  if (!slot.failed && !slot.scheduled && (value !== slot.value || slot.wrap !== view.codeWrap)) {
    slot.scheduled = true;
    const seq = view.previewSeq;
    view.viewCx.timer.after(0, () => {
      if (slots.get(id) !== slot) return;
      slot.scheduled = false;
      if (seq !== view.previewSeq || !slot.visible) return;
      try {
        if (!slot.state) slot.state = EditorState.new({ language: codeLanguage(block.lang), value: slot.next,
          readonly: true, folding: false, line_numbers: false, soft_wrap: view.codeWrap,
          font_family: monoFont(), font_size: F.code, syntax: T.syntax });
        else {
          if (slot.next !== slot.value) slot.state.set_value(slot.next);
          if (slot.wrap !== view.codeWrap) slot.state.set_soft_wrap(view.codeWrap);
        }
        slot.value = slot.next;
        slot.wrap = view.codeWrap;
      } catch (error) {
        slot.failed = true;
        view.error = `代码预览失败：${error.message ?? error}`;
      }
      view.viewCx.notify(view.panel);
    });
  }
  if (!slot.state || slot.failed) return null;
  return Editor.new(slot.state).w_full().min_w(0).h(codeHeight(view, count))
    .font_family(monoFont()).text_size(F.code).text_color(T.ink).bg(T.block);
}

export function releaseEditors(view, all = false) {
  if (!view.editors) return;
  for (const [id, slot] of view.editors) {
    if (!all && slot.visible) continue;
    view.editors.delete(id);
    if (slot.state) view.viewCx.timer.after(0, () => slot.state.release());
  }
}
