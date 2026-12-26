export default async function perf(v, { until, panel, log, patch }) {
  if (!v.fixture) throw new Error('Requires --mock');
  const cx = v.viewCx;
  const sessions = v.filteredSessions();
  async function measure(label, count, action, limit = 100) {
    const samples = [];
    for (let i = 0; i < count; i++) {
      const renders = panel.renders;
      const start = Date.now();
      action(i);
      if (!await until(() => panel.renders > renders && !v.previewLoading, 3000)) throw new Error(`${label} render timeout`);
      samples.push(Date.now() - start);
    }
    samples.sort((a,b) => a-b);
    const p95 = samples[Math.ceil(count * .95) - 1];
    log(`${p95 > limit ? 'ERROR ' : ''}${label} n=${count} P50=${samples[Math.ceil(count/2)-1]} P95=${p95} max=${samples[count-1]} ms`);
  }
  for (const s of sessions) v.selectSession(s, cx);
  await until(() => !v.previewLoading);
  const type = i => { v.setComposer(`第 ${i} 次筛选`); v.onComposerChange(); v.changed(); };
  await measure('cached-switch', 100, i => v.selectSession(sessions[i % sessions.length], cx), 150);
  await measure('input', 30, type);
  await measure('button', 30, () => { v.modelMenuOpen = !v.modelMenuOpen; v.changed(); });
  for (const label of ['send', 'stop']) {
    const prepare = label === 'send' ? 'idle' : 'working';
    await measure(label, 30, i => {
      patch([{ op: 'set', field: 'phase', value: prepare }]);
      if (label === 'send') { type(i); v.send(cx); } else v.stopSelected(cx);
    });
  }
  patch([{ op: 'set', field: 'phase', value: 'working' }, { op: 'upsert', item: { id: 'stream', kind: 'assistant', text: '' } }]);
  await measure('stream-input', 30, i => { patch([{ op: 'append', id: 'stream', text: '增量' }]); type(i); });
}
