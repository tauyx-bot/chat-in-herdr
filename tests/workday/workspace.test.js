import test from 'node:test';
import assert from 'node:assert/strict';
import { create } from './host.js';

test('cancelling the first directory picker leaves the input, files and provider intact', async () => {
  const { view:v, cx, type, settle } = create('empty');
  v.newSession(null,cx); v.chooseAgent('pi'); type('保留本地草稿'); v.addDroppedFiles(['图.png'],cx);
  v.send(cx); await settle();
  assert.equal(v.activeAgent,'pi'); assert.equal(v.composer.value(),'保留本地草稿');
  assert.deepEqual(v.attachments,['图.png']); assert.equal(v.fixture.created.length,0);
});

test('projects contain all providers, ordered by attention, pin and recency', async () => {
  const { view: v } = create('small');
  v.pickDirectory = async () => v.sessions[0].cwd;
  await v.editProject('add');
  const first = v.groups()[0];
  assert.deepEqual(new Set(first.sessions.map(s => s.provider)), new Set(['pi','cursor','codex']));
  first.sessions[2].pinned = true;
  const waiting = first.sessions[1]; v.summaries[v.keyOf(waiting)] = { asks: 1 };
  const rows = v.groups()[0].sessions;
  assert.equal(rows[0], waiting); assert.equal(rows[1].pinned, true);
  assert.equal(new Set(v.groups().flatMap(g => g.sessions)).size, v.sessions.length);
  v.agentFilter = 'pi'; assert.ok(v.groups().every(g => g.sessions.every(s => s.provider === 'pi')));
});

test('agent choice survives reboot, stays per project, keeps draft and attachments without connecting', async () => {
  const prefs = new Map(); const { view: v, cx, type, settle, send } = create('small', prefs);
  const [a,b] = v.sessions; v.newSession(a.workspaceId, cx); await settle();
  type('分析筛选逻辑'); v.addDroppedFiles(['a.png'], cx); v.chooseAgent('pi'); await settle();
  assert.equal(v.composer.value(), '分析筛选逻辑'); assert.deepEqual(v.attachments, ['a.png']);
  v.changeWorkspace(b); await settle(); assert.equal(v.activeAgent, 'codex');
  v.changeWorkspace(a); await settle(); assert.equal(v.activeAgent, 'pi');
  assert.equal(v.fixture.calls.some(op => ['session.open','session.new','session.send','session.connect','session.control'].includes(op)), false);
  await send('分析筛选逻辑'); assert.equal(v.fixture.created.length, 1);
  assert.equal(v.fixture.created[0].cwd, a.cwd); assert.equal(v.fixture.created[0].provider, 'pi');
  assert.equal(v.items[0].images, 1);
  const next = create('small', prefs);
  next.view.newSession(a.workspaceId, next.cx); await next.settle(); assert.equal(next.view.activeAgent, 'pi');
  next.view.newSession(b.workspaceId, next.cx); await next.settle(); assert.equal(next.view.activeAgent, 'codex');
});

test('one in-flight creation drains submissions in order and does not steal another session', async () => {
  const { view: v, cx, type, settle } = create('small');
  const [a,b] = v.sessions; v.newSession(a.workspaceId, cx); await settle();
  const gate = Promise.withResolvers(), request = v.request;
  v.request = async (op, ...rest) => { if (op === 'session.new') await gate.promise; return request(op, ...rest); };
  type('第一条'); v.send(cx); type('第二条'); v.send(cx);
  v.selectSession(b, cx); type('B 草稿'); gate.resolve(); await settle();
  assert.equal(v.selected.id, b.id); assert.equal(v.composer.value(), 'B 草稿');
  assert.equal(v.fixture.created.length, 1);
  const created = v.sessions.find(s => s.fresh);
  v.selectSession(created, cx); await settle();
  assert.deepEqual(v.items.map(i => i.text), ['第一条']);
  assert.deepEqual(v.fixture.state(v.selectedKey).queue.map(i => i.text), ['第二条']);
});

test('moving the workspace also moves the draft, never the identity of the source directory', async () => {
  const { view:v, cx, type, settle, send } = create('small');
  const [a,b] = v.sessions;
  v.newSession(a.workspaceId, cx); await settle(); type('发给 B'); v.addDroppedFiles(['b.png'], cx);
  v.changeWorkspace(b); await settle();
  v.newSession(a.workspaceId, cx); await settle();
  assert.equal(v.selected.workspaceId, a.workspaceId); assert.equal(v.composer.value(), ''); assert.deepEqual(v.attachments, []);
  await send('发给 A'); assert.equal(v.fixture.created[0].cwd, a.cwd);
  v.newSession(b.workspaceId, cx); await settle();
  assert.equal(v.composer.value(), '发给 B'); assert.deepEqual(v.attachments, ['b.png']);
});

test('moving a draft does not overwrite an unopened project draft on disk', async () => {
  const disk = new Map();
  const { view:v, cx, type, settle } = create('small', disk);
  const [a,b] = v.sessions;
  disk.set(`draft:local:${b.workspaceId}`, 'B 昨天的草稿');
  v.newSession(a.workspaceId, cx); await settle(); type('A 正在写');
  assert.equal(await v.changeWorkspace(b), false);
  assert.equal(v.selected.workspaceId, a.workspaceId); assert.equal(v.composer.value(), 'A 正在写');
  v.newSession(b.workspaceId, cx); await settle(); assert.equal(v.composer.value(), 'B 昨天的草稿');
});

test('retry after settings failure reuses the already created session and never sends with rejected settings', async () => {
  const { view:v, cx, type, settle } = create('small');
  v.newSession(v.sessions[0].workspaceId, cx); await settle();
  v.setControl('set_thinking', { level:'low' }, cx); await settle();
  const request = v.request;
  v.request = (op,...args) => op === 'session.control' ? Promise.reject(new Error('设置失败')) : request(op,...args);
  type('保留这一条'); v.send(cx); await settle();
  assert.equal(v.composer.value(), '保留这一条'); assert.ok(!v.fixture.calls.includes('session.send'));
  v.request = request; v.send(cx); await settle();
  assert.equal(v.fixture.created.length, 1); assert.equal(v.items[0].text, '保留这一条');
});

test('failed first launch restores its own text and images without overwriting another project', async () => {
  const { view: v, cx, type, settle } = create('small');
  const [a,b] = v.sessions; v.newSession(a.workspaceId, cx); await settle();
  const request = v.request; v.request = (op, ...args) => op === 'session.new' ? Promise.reject(new Error('目录不可用')) : request(op, ...args);
  type('待恢复'); v.addDroppedFiles(['图.png'], cx); v.send(cx);
  v.selectSession(b, cx); type('另一个项目'); await settle(); assert.equal(v.composer.value(), '另一个项目');
  v.newSession(a.workspaceId, cx); await settle(); assert.equal(v.composer.value(), '待恢复'); assert.deepEqual(v.attachments, ['图.png']);
});
