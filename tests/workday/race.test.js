import test from 'node:test';
import assert from 'node:assert/strict';
import { create, timeGroups } from './host.js';

test('a quick switch before debounce cannot erase unflushed input', async () => {
  const { view, select, type, flush } = create();
  const [a,b] = view.sessions;
  await select(a); type('没有保存完的需求'); await select(b); await select(a);
  assert.equal(view.composer.value(), '没有保存完的需求');
  await flush();
});

test('inline queue editing keeps position and rescues changes when a turn starts first', async () => {
  const { view, select, send, type, patch } = create();
  await select(view.sessions[0]); await send('运行'); await send('第一条'); await send('第二条');
  const key = view.selectedKey, queue = () => view.fixture.state(key).queue;
  type('自己在写的草稿'); view.beginQueueEdit(queue()[0]);
  view.queueEdits.get(key).input.set_value('修改后的第一条'); await view.finishQueueEdit(true);
  assert.deepEqual(queue().map(x => x.text), ['修改后的第一条', '第二条']);
  assert.equal(view.composer.value(), '自己在写的草稿');
  view.beginQueueEdit(queue()[0]); view.queueEdits.get(key).input.set_value('更正');
  patch({ op: 'queue', list: queue().slice(1) });
  assert.equal(view.composer.value(), '更正\n\n自己在写的草稿');
  assert.equal(view.queueEdits.size, 0); assert.equal(view.fixture.calls.filter(x => x === 'session.send').length, 3);
});

test('saving an edit never discards typing during the round trip', async () => {
  const { view, select, send } = create();
  await select(view.sessions[0]); await send('正在运行'); await send('排队');
  const key = view.selectedKey, gate = Promise.withResolvers(), request = view.request;
  view.beginQueueEdit(view.fixture.state(key).queue[0]);
  const input = view.queueEdits.get(key).input;
  view.request = async (op, ...args) => { if (op === 'session.queue') await gate.promise; return request(op, ...args); };
  input.set_value('版本一'); const saving = view.finishQueueEdit(true);
  input.set_value('版本二'); gate.resolve(); await saving;
  assert.equal(view.fixture.state(key).queue[0].text, '版本一');
  assert.equal(view.queueEdits.get(key).input.value(), '版本二');
  await view.finishQueueEdit(true); assert.equal(view.fixture.state(key).queue[0].text, '版本二');
});

test('agent navigation scopes body, settings, permission confirmation and draft', async () => {
  const { view, cx, select, settle } = create();
  const a = view.sessions[2];
  await select(a); view.permConfirm = view.selectedKey; view.toolsOpen = true;
  view.selectAgent('pi', cx); await settle();
  assert.equal(view.selected.provider, 'pi'); assert.equal(view.permConfirm, null); assert.equal(view.toolsOpen, false);
  view.confirmFullAccess(cx); assert.ok(!view.fixture.calls.includes('session.control'));
  view.selectAgent('codex', cx); await settle(); assert.equal(view.selected.id, a.id);
  view.filterSidebar('没有这个会话'); view.selectAgent('cursor', cx); await settle(); assert.equal(view.selected, null); assert.deepEqual(view.items, []);
});

test('20 reproducible interleavings of navigation, late replies, drafts and attachment edits', async () => {
  for (let seed = 1; seed <= 20; seed++) {
    const { view, cx, select, flush, type } = create('small');
    let random = seed;
    const draw = n => ((random = (Math.imul(random, 1664525) + 1013904223) >>> 0) % n);
    const log = [], expected = new Map();
    const snapshot = () => [view.selectedKey, view.composer.value(), view.attachments.slice()];
    for (let i = 0; i < 40; i++) {
      const before = snapshot();
      const session = view.sessions[draw(10)], key = view.keyOf(session), action = draw(5);
      log.push([key, action]);
      const draft = expected.get(key) ?? ['', []];
      await select(session);
      if (action === 0) { draft[0] = `需求 ${i}`; type(draft[0]); }
      if (action === 1) { draft[1].push(`${i}.png`); view.addDroppedFiles([`${i}.png`], cx); }
      if (action === 2) { draft[1].shift(); view.removeAttachment(0, cx); }
      if (action === 3) await flush();
      if (action === 4) view.fixture.patch(view.keyOf(view.sessions[draw(10)]), [{ op: 'upsert', item: { id: 'late', kind: 'assistant', text: '后台回复' } }]);
      expected.set(key, draft);
      assert.deepEqual(snapshot(), [key, ...draft], JSON.stringify({ seed, size: 'small', log, before, after: snapshot() }));
    }
  }
});

test('late full tool output cannot appear in another session with the same item id', async () => {
  const { view, cx, select, settle } = create();
  const [a,b] = view.sessions; await select(a);
  const pending = Promise.withResolvers(); const request = view.request;
  view.request = (op, ...args) => op === 'tool.output' ? pending.promise : request(op, ...args);
  view.loadToolOutput({ id: 'same' }, cx); await select(b);
  pending.resolve({ output: 'private A' }); await settle();
  assert.equal(view.fullToolOutputs.same, undefined);
});

test('answer A finishing late cannot unlock approval B or surface its error there', async () => {
  const { view, cx, select, patch, settle } = create();
  const waits = [Promise.withResolvers(), Promise.withResolvers()];
  let sent = 0; const request = view.request;
  view.request = (op, ...args) => op === 'session.answer' ? waits[sent++].promise : request(op, ...args);
  for (const session of view.sessions.slice(0, 2)) {
    view.selectSession(session, cx);
    patch({ op: 'asks', list: [{ id: 'shared', kind: 'approval' }] });
    view.answerAsk({ choice: 'decline' }, cx);
  }
  waits[0].reject(new Error('stale A')); await new Promise(resolve => setImmediate(resolve));
  assert.equal(view.error, null); assert.equal(view.askBusy, true);
  view.answerAsk({ choice: 'accept' }, cx); assert.equal(sent, 2);
  waits[1].resolve(); await settle(); assert.equal(view.askBusy, false);
});

test('attention takes precedence over pinned, never duplicates a row', async () => {
  const { view, select, patch } = create();
  const a = view.sessions[0]; a.pinned = true; await select(a);
  patch({ op: 'asks', list: [{ id: '1' }] });
  const groups = timeGroups(view);
  assert.equal(groups[0].key, 'tg:attention');
  assert.equal(groups.flatMap(g => g.sessions).filter(s => s === a).length, 1);
});

test('clearing a filter restores selection, and Escape dismisses the queue menu before stop', async () => {
  const { view, cx, select, settle } = create();
  await select(view.sessions[0]); view.filterSidebar('订单列表'); view.selectAgent('pi', cx);
  assert.equal(view.selected, null); view.filterSidebar(''); await settle();
  assert.equal(view.selected.provider, 'pi');
  view.queueMenu = 'q1'; view.handleEscape(cx);
  assert.equal(view.queueMenu, null); assert.equal(view.stopArmedAt, 0);
});

test('fresh title uses first prompt only until manually renamed', async () => {
  const { view, cx, send, settle, patch } = create();
  view.newSession(view.sessions[0].projectKey, cx); await settle();
  await send('订单筛选\n请分析原因'); patch({ op:'set', field:'phase', value:'idle' });
  await send('下一轮'); assert.equal(view.sessionTitle(view.selected), '订单筛选');
  view.beginRename(view.selected); view.renameInput.set_value('分页问题'); view.finishRename(); await settle();
  assert.equal(view.sessionTitle(view.selected), '分页问题');
});

test('failed answer preserves question selections and text across an empty scope', async () => {
  const { view, cx, select, patch, settle } = create();
  await select(view.sessions[0]);
  patch({ op: 'asks', list: [{ id: 'q', kind: 'questions', questions: [{ id: 'one' }, { id: 'two' }] }] });
  const deferred = Promise.withResolvers(), request = view.request;
  view.request = (op, ...args) => op === 'session.answer' ? deferred.promise : request(op, ...args);
  view.toggleAskOption(view.currentAskQuestion(), '选项', cx); view.askNavigate(1, cx);
  view.askCustom.two = '补充'; view.askInput.set_value('补充'); view.askSubmit(cx);
  view.filterSidebar('订单列表'); view.selectAgent('cursor', cx); assert.equal(view.askBusy, false);
  view.selectAgent('codex', cx); assert.equal(view.askBusy, true);
  deferred.reject(new Error('未送达')); await settle();
  assert.equal(view.askBusy, false); assert.equal(view.askIndex, 1);
  assert.equal(view.askInput.value(), '补充'); assert.deepEqual(view.askAnswers.one, ['选项']);
});
