import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HistoryStore } from '../../dist/packages/storage/src/history-store.js';
import { create } from './host.js';

const upsert = (id, text, kind = 'assistant', extra = {}) => ({ op: 'upsert', item: { id, kind, text, ...extra } });
const idle = { op: 'set', field: 'phase', value: 'idle' };

test('continuous working day: Mod controller, fixture events and disk drafts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'cih-day-'));
  let store = new HistoryStore(dir);
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const disk = {
    get: key => key.startsWith('pref:') ? store.getPreference(key) : store.getDraft(key),
    set: (key, text) => key.startsWith('pref:') ? store.setPreference(key, text) : store.setDraft(key, text),
  };
  const { view: v, cx, type, select, settle, send, patch, flush } = create('daily', disk);
  const [a, b, c] = v.sessions;
  const state = () => v.fixture.state(v.selectedKey);
  const approval = { op: 'asks', list: [{ id: 'req', kind: 'approval' }] };
  const step = async (name, fn) => {
    let done = false;
    await t.test(name, async () => { await fn(); done = true; });
    assert.ok(done, name);
  };
  await step('W01 search and browse without connecting', async () => {
    v.query = '订单'; await select(v.filteredSessions()[0]); v.query = '';
    assert.equal(v.selected, a); assert.equal(v.items.length, 30);
    assert.ok(!v.fixture.calls.some(op => ['session.send', 'session.connect'].includes(op)));
  });
  await step('W02 continue, stream and quote', async () => {
    await send('剩余任务？'); patch(upsert('thinking', '检查中', 'thinking'), upsert('reply', '```ts\n'));
    patch({ op: 'append', id: 'reply', text: 'setPage(1)\n```' }, idle);
    await send('解释 ' + v.items.at(-1).text); assert.match(v.items.at(-1).text, /setPage/); patch(idle);
  });
  await step('W03 fresh Pi session with attachments and multiline input', async () => {
    v.newSession(a.workspaceId, cx); await settle(); v.chooseAgent('pi'); await settle();
    assert.equal(v.selected.provider, 'pi'); assert.deepEqual(v.items, []);
    v.addDroppedFiles(['a.png', '中文 b.jpg'], cx); v.removeAttachment(0, cx);
    await send('仅分析\n' + '需求说明'.repeat(500)); assert.equal(v.items.at(-1).images, 1);
    patch(upsert('choice', 'A / B / C'), idle); await send('用方案 B');
  });
  const project = v.selected, projectKey = v.selectedKey;
  await step('W04 file reads, diff, failed test, retry', () => {
    for (const [n, text] of ['read src/page.ts', '+setPage(1)', 'FAIL', 'PASS'].entries()) {
      patch(upsert(`tool-${n}`, text, 'tool', { status: n === 2 ? 'error' : 'done' }));
    }
    assert.equal(v.items.at(-2).status, 'error'); assert.equal(v.items.at(-1).text, 'PASS');
  });
  await step('W05 queue correction without losing new draft', async () => {
    await send('保留筛选'); type('不要改 API'); patch(upsert('late', '继续工作'));
    v.editQueued(state().queue[0].id, cx); await settle();
    assert.equal(v.composer.value(), '保留筛选\n\n不要改 API'); assert.equal(state().queue.length, 0);
  });
  await step('W06 urgent bug while A completes in background', async () => {
    await select(b); v.selectAgent('codex', cx); await settle(); v.newSession(b.projectKey, cx); await settle();
    await send('error\n'.repeat(300)); v.fixture.patch(projectKey, [upsert('done', 'A 完成'), idle]);
    assert.ok(!v.items.some(x => x.id === 'done')); patch(upsert('bug', '复现成功'));
  });
  const urgent = v.selected;
  await step('W07 repeated stop and re-send', async () => {
    for (let i = 0; i < 2; i++) {
      v.stopSelected(cx); v.stopSelected(cx); await settle(); assert.equal(state().phase, 'idle');
      await send('继续 ' + i);
    }
    assert.equal(v.fixture.calls.filter(op => op === 'session.interrupt').length, 2);
    assert.ok(v.items.some(x => x.id === 'bug'));
  });
  await step('W08 permission and question responses', async () => {
    for (const choice of ['allow', 'deny']) { patch(approval); v.answerAsk({ choice }, cx); await settle(); }
    patch({ op: 'asks', list: [{ id: 'question', kind: 'questions', questions: [{ id: 'q', multiSelect: true }] }] });
    v.toggleAskOption(v.currentAskQuestion(), '修复', cx); v.askSubmit(cx); await settle();
    assert.deepEqual(v.fixture.answers.map(x => x.answer), [{ choice: 'allow' }, { choice: 'deny' }, { answers: { q: ['修复'] } }]); patch(idle);
  });
  await step('W09 cross-provider review without implicit transfer', async () => {
    await select(project); assert.equal(v.items.at(-1).text, 'A 完成');
    patch(upsert('review', '改名\n加测试\n修注释\n写文档\n抽方法')); const one = v.items.at(-1).text.split('\n')[1];
    await select(urgent); await send(one); assert.equal(v.items.at(-1).text, '加测试');
  });
  await step('W10 retain scroll, attachments, questions and text across an absence', async () => {
    patch(approval); type('午后继续'); v.addDroppedFiles(['s.png'], cx); v.timeline.sticky = false; v.timeline.top = 127;
    await select(project); await flush(); await select(urgent);
    assert.equal(v.timeline.top, 127); assert.equal(v.ask.id, 'req'); assert.equal(v.composer.value(), '午后继续');
    assert.deepEqual(v.attachments, ['s.png']);
  });
  await step('W11 independent conversation on legacy project', async () => {
    await select(c); await send('阅读 README 和 src/main.ts:20'); patch(upsert('plan', '重构计划'), idle);
    v.newSession(c.projectKey, cx); await settle(); assert.deepEqual(v.items, []);
    await select(c); assert.equal(v.items.at(-1).text, '重构计划');
  });
  await step('W12 500 turns with interleaved tools and unfinished Markdown', () => {
    for (let i = 1; i <= 500; i++) {
      patch(upsert('u'+i, '继续 '+i, 'user'), upsert('t'+i, 'git diff', 'tool'), upsert('a'+i, '```ts\n'));
      patch({ op: 'append', id: 'a'+i, text: `return ${i}\n\x60\x60\x60` }, idle);
      if ([30,100,500].includes(i)) assert.equal(v.items.at(-1).text, `\x60\x60\x60ts\nreturn ${i}\n\x60\x60\x60`);
    }
  });
  await step('W13 per-session settings survive navigation', async () => {
    v.setControl('set_thinking', { level: 'high' }, cx); await settle(); await select(b);
    assert.equal(v.thinking, 'low'); await select(c); assert.equal(v.thinking, 'high');
  });
  await step('W14 slow response after returning to local', async () => {
    const request = v.request, delayed = Promise.withResolvers();
    v.request = (op, data, ...rest) => op === 'history.list' && data.machine === 'slow' ? delayed.promise : request(op, data, ...rest);
    v.selectMachine('slow', cx); v.selectMachine('local', cx); delayed.resolve({ sessions: [] }); await settle();
    assert.equal(v.activeMachine, 'local'); assert.equal(v.selected.machine, 'local');
  });
  await step('W15 persist unfinished work', async () => {
    await select(c); v.togglePinned(c); v.beginRename(c); v.renameInput.set_value('明天的重构'); v.finishRename();
    type('明天补测试'); await flush(); store.close();
  });
  await step('W16 reopen SQLite and a fresh controller without replay', async () => {
    store = new HistoryStore(dir); const next = create('daily', disk);
    await next.view.loadHistory(next.cx);
    await next.select(next.view.sessions.find(s => next.view.keyOf(s) === disk.get('pref:lastSession')));
    assert.ok(next.view.isPinned(next.view.selected)); next.view.query = '明天的重构';
    assert.deepEqual(next.view.filteredSessions(), [next.view.selected]);
    assert.equal(next.view.composer.value(), '明天补测试'); assert.ok(!next.view.fixture.calls.includes('session.send'));
  });
});
