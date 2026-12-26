export default async function visual(v, { shot, patch, wait, until, log, panel }) {
  if (!v.fixture) throw new Error('Requires --mock');
  const cx = v.viewCx;
  const select = async s => {
    v.selectSession(s, cx);
    if (!await until(() => !v.previewLoading && !!v.stateByKey[v.selectedKey])) throw new Error('preview timeout');
  };
  const item = (id, kind, text, extra) => ({ op: 'upsert', item: { id, kind, text, ...extra } });
  const set = (field, value) => ({ op: 'set', field, value });
  v.pickDirectory = async () => v.sessions[0].cwd;
  await v.editProject('add');
  await shot('empty');
  v.agentMenu = true; v.changed(); await shot('agents'); v.agentMenu = false;
  v.workspaceMenu = true; v.changed(); await shot('workspaces'); v.workspaceMenu = false;
  await select(v.sessions[0]); await shot('history');
  v.sessionMenuKey = v.selectedKey; v.changed(); await shot('actions');
  v.beginRename(v.selected); await shot('rename'); v.handleEscape(cx);
  v.newSession(v.selected.projectKey, cx);
  if (!await until(() => v.selected?.fresh)) throw new Error('new session timeout');
  v.setComposer('分页筛选有问题，帮我看看。'); v.send(cx);
  if (!await until(() => !v.selected?.draft && v.stateByKey[v.selectedKey]?.items.length)) throw new Error('missing first turn');
  patch([item('b', 'assistant', '切换筛选时需要重置页码。'), set('phase','idle')]);
  await shot('short');
  patch([item('c', 'assistant', '分页状态和筛选条件可以一起更新：\n\n```ts\nconst updateFilters = (status: Status) => {\n  setFilters(previous => ({\n    ...previous,\n    status,\n    page: 1,\n  }));\n};\n```')]);
  await shot('code');
  patch([set('phase', 'working'), item('d', 'assistant', '检查 `src/page.ts` 中的查询参数…')]);
  await shot('stream');
  patch([item('e', 'tool', 'npm test', { name: 'shell', category: 'command', status: 'running' })]);
  v.setComposer('下一步补回归测试。\n保留现有排序，覆盖空列表和最后一页两种情况。'); v.changed(); await shot('tool');
  const queued = { id: 'demo', text: '检查其他页面' };
  patch([{ op: 'queue', list: [queued] }]); v.beginQueueEdit(queued); await shot('queue');
  await v.finishQueueEdit(false); patch([{ op: 'queue', list: [] }]);
  const ask = data => patch([{ op: 'asks', list: data ? [data] : [] }]);
  ask({ id: 'ask1', kind: 'permission', title: '运行测试？', command: 'npm test', cwd: 'C:/项目/管理后台', choices: [
    { id: 'yes', label: '允许一次', kind: 'allow' }, { id: 'no', label: '拒绝', kind: 'deny' }] });
  await shot('approval');
  ask({ id: 'long-cmd', kind: 'permission', title: '执行项目检查？', command: 'npm run test -- ' + 'src/orders/components/'.repeat(6) + 'Table.test.ts', cwd: 'C:/项目/管理后台/订单/筛选器/回归测试', choices: [
    { id: 'yes', label: '允许一次', kind: 'allow' }, { id: 'always', label: '本会话始终允许', kind: 'allow_always' }, { id: 'no', label: '拒绝', kind: 'deny' }] });
  await shot('long-command');
  ask({ id: 'ask2', kind: 'questions', title: '选择实现方案', questions: [{ id: 'q', question: '保留筛选条件吗？', options: [{ label: '保留' }, { label: '重置' }] }] });
  await shot('question'); ask(null); patch([set('phase', 'idle')]);
  v.modelMenuOpen = true; v.changed(); await shot('models'); v.modelMenuOpen = false;
  v.addDroppedFiles(['页面.png', '复现步骤.jpg', '订单筛选切换后页面列表内容变为空白的复现记录-2026.png'], cx); await shot('files');
  v.error = 'HTTP 429'; v.changed(); await shot('error');
  await select(v.sessions.find(s => s.id === 'demo-8')); await shot('long');
  v.selectMachine('offline', cx); await wait(100); v.error = '连接失败，历史仍可查看'; v.changed(); await shot('offline');
  v.reconnecting = true; v.reconnectHint = true; v.changed(); await shot('recover');
  log(`mock visual: ${panel.renders} panel renders`);
}
