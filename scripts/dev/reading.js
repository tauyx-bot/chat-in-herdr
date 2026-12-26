export default async function reading(v, { shot, patch, until, log }) {
  if (!v.fixture) throw new Error('Requires --mock');
  const cx = v.viewCx;
  v.newSession(v.sessions[0].projectKey, cx);
  if (!v.selected?.draft || v.fixture.created.length) throw new Error('new session must stay local');
  await shot('start');
  log(`desktop layout ${v.width}x${v.height}`);
  const item = (id, kind, text, values = {}) => ({ op: 'upsert', item: { id, kind, text, time: Date.now(), ...values } });
  const prompt = '订单筛选后列表空白';
  v.setComposer(prompt); v.send(cx);
  if (!await until(() => v.items.length === 1 && !v.items[0].pending && v.sessionTitle(v.selected) === prompt)) throw new Error('first send/title failed');
  patch([{ op: 'set', field: 'phase', value: 'idle' },
    item('think', 'thinking', '先确认请求参数，再检查筛选回调是否更新了页码。'),
    item('read', 'tool', 'src/orders/Orders.tsx', { name: 'read', category: 'read', detail: 'Orders.tsx', status: 'done' }),
    item('edit', 'tool', '重置分页', { name: 'edit', category: 'edit', status: 'done', changes: [
      { path: 'src/orders/Orders.tsx', kind: 'update', diff: '@@ -31,2 +31,3 @@\n function onFilterChange(status: Status) {\n+  setPage(1);\n   setStatus(status);' },
    ] }),
    item('2', 'assistant', '问题出在 `Orders.tsx`。筛选后仍然请求第 4 页，但新结果只有 2 页。\n\n```tsx\nfunction onFilterChange(status: Status) {\n  setPage(1);\n  setStatus(status);\n}\n```\n\n切换条件时回到第一页，就能看到新结果。', { turnDone:true, turnMs:5300 })]);
  await shot('answer');
  v.toggleProcess('p:think', cx); v.toggleTool('tool:edit', cx); await shot('diff');
  v.toggleProcess('p:think', cx);
  v.setComposer('保留排序，补一个回归测试。'); v.send(cx);
  if (!await until(() => v.live[v.selectedKey] === 'working')) throw new Error('follow-up did not start');
  patch([item('4', 'tool', 'npm test -- Orders', { name: 'shell', category: 'command', status: 'running' })]);
  v.setComposer('再检查一下空状态'); v.onComposerChange();
  v.changed(); await shot('busy');
  const key = v.selectedKey;
  const queue = () => v.stateByKey[key].queue;
  v.send(cx);
  if (!await until(() => queue().length === 1)) throw new Error('expected a queued follow-up');
  v.setComposer('还需要兼容批量操作。'); v.onComposerChange();
  v.queueMenu = queue()[0].id; v.changed(); await shot('queue-options');
  v.handleEscape(cx);
  if (v.queueMenu || v.composer.value() !== '还需要兼容批量操作。') throw new Error('queue dismissal changed the draft');
  v.selectSession(v.sessions.find(s => s.provider === 'pi' && s.workspaceId === v.selected.workspaceId), cx);
  if (!await until(() => v.selected?.provider === 'pi' && !v.previewLoading)) throw new Error('Pi not selected');
  if (v.composer.value()) throw new Error('Codex draft leaked into Pi');
  v.setComposer('请独立审查分页逻辑。'); v.onComposerChange();
  v.selectSession(v.sessions.find(s => v.keyOf(s) === key), cx);
  if (!await until(() => v.selectedKey === key && !v.previewLoading)) throw new Error('Codex session not restored');
  if (queue()[0]?.text !== '再检查一下空状态' || v.composer.value() !== '还需要兼容批量操作。') throw new Error('lost queued text or draft');
  await shot('running');
  v.stopSelected(cx);
  if (!await until(() => v.live[key] !== 'working' && !v.stopping.has(key)) || queue().length !== 1) throw new Error('interrupt consumed the queue');
  patch([item('4', 'tool', 'npm test -- Orders', { name: 'shell', category: 'command', status: 'cancelled' })]);
  await shot('paused');
  await v.queueAction('resume', '', undefined, cx);
  if (queue().length || v.items.at(-1)?.text !== '再检查一下空状态') throw new Error('resume did not deliver the queued message');
  patch([item('5', 'assistant', '已补充空状态和分页筛选的回归测试。'), { op: 'set', field: 'phase', value: 'idle' }]);
  if (v.composer.value() !== '还需要兼容批量操作。') throw new Error('background completion changed the draft');
  log('ok: first prompt, follow-up, queue, Pi switch, Codex draft, interrupt, manual resume');
  v.changed();
}
