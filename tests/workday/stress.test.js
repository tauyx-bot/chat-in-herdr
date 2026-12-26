import test from 'node:test';
import assert from 'node:assert/strict';
import { sizes, history, messages } from '../../scripts/dev/fixture.js';
import { create, timeGroups } from './host.js';

test('lazy history and exclusive attention grouping at 10k sessions', () => {
  for (const [size, count] of Object.entries(sizes)) assert.equal(history(size).length, count);
  const { view } = create('extreme');
  for (const row of view.sessions) {
    row.pinned = true;
    view.summaries[view.keyOf(row)] = { asks: 1 };
  }
  const groups = timeGroups(view);
  assert.equal(groups.length, 1); assert.equal(groups[0].sessions.length, 10000);
  assert.equal(view.previewCache.size, 0);
  assert.equal(messages('long','demo-0').length, 5000);
});

test('mixed load: warmed previews, background traffic and split stream tokens', async t => {
  const { view, select, patch, flush } = create('heavy');
  const start = performance.now();
  for (let lap = 0; lap < 100; lap++) {
    const session = view.sessions[lap];
    await select(session);
    const key = view.selectedKey;
    patch({ op: 'upsert', item: { id:'a', kind:'assistant', text:'' } });
    const parts = ['```', 'ts\n', 'const ', 'a = ', '1;', '\n```'];
    for (const text of parts) patch({ op:'append', id:'a', text });
    view.fixture.patch(view.keyOf(view.sessions[(lap+1)%100]), [{ op:'set', field:'phase', value:'working' }]);
    assert.equal(view.selectedKey, key);
    assert.equal(view.items.at(-1).text, parts.join(''));
    assert.ok(view.previewCache.size <= 40);
    await flush();
    view.fixture.calls.length = 0;
  }
  t.diagnostic(JSON.stringify({ switches: 100, elapsed: performance.now()-start, rss: process.memoryUsage().rss }));
});
