import test from 'node:test';
import assert from 'node:assert/strict';
import { create } from './host.js';

test('ordinary empty and multiline composer reserves no vertical navigation bindings', async () => {
  const { view:v, cx, type, select, send, patch } = create(); await select(v.sessions[0]); await send('历史记录');
  for (const text of ['', '第一行\n第二行\n第三行', 'const n = 42;\n'.repeat(20)]) {
    type(text);
    const active = cx.bindings.filter(b => b.context === 'cih-root' || b.context === `${v.composerContext()} > Input`);
    assert.deepEqual(active.filter(b => /(?:up|down|home|end)$/.test(b.keystroke)), []);
    patch({op:'upsert',item:{id:'stream', kind:'assistant',text:'新消息'}});
    assert.equal(v.composer.value(), text);
  }
  for (const name of ['fileMenu','commandMenu']) {
    v[name] = {items:['one','two']}; assert.equal(v.composerContext(),'cih-suggest');
    v.moveMenu(1,cx); assert.equal(v.menuIndex,1); v.moveMenu(-1,cx); assert.equal(v.menuIndex,0);
    v[name]=null;
  }
});

test('a new timeline inherits the last viewport but has its own host identity and saved range',async () => {
  const {view:v,select}=create('daily'); const [a,b]=v.sessions;
  await select(a); const list=v.timeline; list.viewPt=640; list.sticky=false; list.top=421; v.timelineLimit=130;
  const generation=list.generation; await select(b);
  assert.notEqual(list.generation,generation); assert.notEqual(v.timeline.id,list.id); assert.equal(v.timeline.viewPt,640);
  await select(a); assert.equal(v.timelineLimit,130); assert.equal(v.timeline.top,421); assert.equal(v.timeline.sticky,false);
  list.scrollBy(NaN); assert.equal(list.top,421);
  list.heights.set('bad', Infinity); assert.equal(list.h({id:'bad',kind:'user'}),72);
});

test('cached preview notifies only its retained layer and does not touch the draft', async () => {
  const {view:v,select,type,cx}=create(); await select(v.sessions[0]); type('草稿');
  const source='inline:sample-a'; v.visibleMedia=new Set([source]);
  v.thumbnails.set(source,{path:'data/sample-a.png'});
  const changed=[]; cx.notify = target => changed.push(target);
  const calls=v.fixture.calls.length;
  v.openImage([source],0); v.openImage([source],0); v.handleEscape(cx);
  assert.deepEqual(changed,[v.previewLayer,v.previewLayer]); assert.equal(v.composer.value(),'草稿');
  assert.equal(v.fixture.calls.length,calls);
});
