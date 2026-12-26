import { registerHooks } from 'node:module';
import { installFixture } from '../../scripts/dev/fixture.js';
import { applyOps } from '../../mods/chat-in-herdr/store.js';

// Load the production controller. Rendering is exercised separately in live.mjs.
const shim = new URL('./shim.js', import.meta.url).href;
const hooks = registerHooks({ resolve(name, context, next) {
  return ['gpui-kit', 'gpui-base', 'herdr'].includes(name) ? { url: shim, shortCircuit: true } : next(name, context);
} });
const { default: Chat } = await import('../../mods/chat-in-herdr/main.js');
export const { timeGroups, sidebarRows } = await import('../../mods/chat-in-herdr/render/sidebar.js');
export const { buildRows } = await import('../../mods/chat-in-herdr/render/timeline.js');
export const { matchingModels } = await import('../../mods/chat-in-herdr/render/composer.js');
export const { processGroups } = await import('../../mods/chat-in-herdr/render/timeline.js');
export const { codeWindow, codeLanguage } = await import('../../mods/chat-in-herdr/render/code-view.js');
hooks.deregister();

export function create(size, drafts) {
  const tasks = [], timers = [];
  const cx = {
    new() { return {}; }, notify() {}, bind_keys(bindings) { this.bindings = bindings; }, focus_handle: () => ({ focus() {}, is_focused: () => false }),
    spawn(fn) { tasks.push(fn(cx)); }, timer: { after(ms, fn) { timers.push(fn); } },
  };
  const view = new Chat();
  view.init({}, cx);
  view.applyFixtureOps = applyOps;
  installFixture(view, size, drafts);
  const settle = async () => {
    do {
      await Promise.all(tasks.splice(0));
      await new Promise(resolve => setImmediate(resolve));
    } while (tasks.length);
  };
  const select = async session => { view.selectSession(session, cx); await settle(); };
  const type = text => { view.composer.set_value(text); view.onComposerChange(); };
  const send = async text => { type(text); view.send(cx); await settle(); };
  const patch = (...ops) => view.fixture.patch(view.selectedKey, ops);
  const flush = async () => { for (const fn of timers.splice(0)) fn(); await settle(); };
  return { view, cx, settle, type, send, select, patch, flush };
}
