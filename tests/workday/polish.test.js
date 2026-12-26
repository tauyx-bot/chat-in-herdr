import test from 'node:test';
import assert from 'node:assert/strict';
import { create, matchingModels, processGroups, codeWindow, codeLanguage } from './host.js';
import { mergeTimeline } from '../../mods/chat-in-herdr/store.js';

test('archive is reversible, keeps the draft and refuses a pending approval', async () => {
  const disk = new Map(); const { view:v, select, type, flush, patch } = create('small',disk);
  const a = v.sessions[0]; await select(a); type('明天继续'); await flush();
  patch({ op:'asks', list:[{id:'approval'}] }); await v.toggleArchive(a);
  assert.equal(v.filteredSessions().includes(a),true);
  patch({ op:'asks', list:[] }); await v.toggleArchive(a);
  assert.notEqual(v.selectedKey, v.keyOf(a)); assert.equal(v.filteredSessions().includes(a),false);
  const next = create('small',disk); await next.view.loadHistory(next.cx);
  next.view.archivedOnly = true; assert.equal(next.view.filteredSessions().length,1);
  const restored = next.view.filteredSessions()[0]; await next.view.toggleArchive(restored);
  next.view.archivedOnly = false; await next.select(restored); assert.equal(next.view.composer.value(),'明天继续');
});

test('local project names, pins and read markers persist across refresh', async () => {
  const { view:v, cx, settle } = create('small');
  v.pickDirectory = async () => v.sessions[0].cwd;
  await v.editProject('add');
  const group = v.groups()[0]; const session = group.sessions[0];
  await v.editProject('update', group.id, { pinned:true,name:'新的项目名' });
  v.toggleUnread(session); await settle(); await v.loadHistory(cx);
  assert.equal(v.groups()[0].name,'新的项目名'); assert.ok(v.isUnread(session));
  v.filterSidebar('新的项目名'); assert.equal(v.filteredSessions().length,group.sessions.length);
  v.toggleUnread(session); await settle(); assert.equal(v.isUnread(session),false);
});

test('native editor keeps exact Unicode, tabs, tail and empty trailing lines', () => {
  const code = ('\tlet s = "中文";\n').repeat(810);
  const block = { code, lines:code.split('\n') };
  assert.equal(codeWindow(block,false).count,24); assert.equal(codeWindow(block,true).text,code);
  assert.equal(codeLanguage('TSX'),'js'); assert.equal(codeLanguage('python'),'py'); assert.equal(codeLanguage('bash'),'sh');
});

test('model search checks names, provider and id; rejection keeps previous choice', async () => {
  const { view:v, select, settle, cx } = create('small'); await select(v.sessions[0]);
  const models = [{name:'Alpha',id:'fixture/one',provider:'Local'},{name:'Beta',id:'two'}];
  for (const term of ['alpha','ONE','local']) assert.deepEqual(matchingModels(models,term),[models[0]]);
  const old = v.modelId; const request = v.request;
  v.request = (op,...args) => op === 'session.control' ? Promise.reject(new Error('设置失败')) : request(op,...args);
  v.setControl('set_model',{modelId:'bad'},cx); await settle(); assert.equal(v.modelId,old); assert.equal(v.modelPending,null);
});

test('tool grouping keeps interleaved thoughts, and late layout does not cross sessions', async () => {
  const read = {kind:'tool',category:'read'};
  assert.deepEqual(processGroups([read,read,{kind:'thinking'},read]).map(g => g.length),[2,1,1]);
  const { view:v, select } = create('small'); const [a,b] = v.sessions; await select(a);
  const first = v.timeline; first.heights.set('same',150); await select(b);
  first.heights.set('same',190); assert.equal(v.timeline.heights.has('same'),false);
  await select(a); assert.equal(v.timeline.heights.get('same'),190);
});

test('image-only echo inherits history references without duplicating the message', () => {
  const row = { id:'i',kind:'user',images:1,text:'',time:2000,imageRefs:['img'] };
  const result = mergeTimeline([row],[{ id:'live',kind:'user',images:1,text:'',time:1999,imageRefs:['img'] }]);
  assert.equal(result.length,1); assert.deepEqual(result[0].imageRefs,['img']);
  const second = { id:'second',kind:'user',images:1,text:'',time:2001,imageRefs:['different'] };
  assert.deepEqual(mergeTimeline([row],[second]).map(m => m.id), ['i','second']);
  assert.equal(mergeTimeline([row],[{...second,imageRefs:undefined}]).length,2);
  const legacy = [{id:'old',kind:'user',text:'<image name=x>\n分析图片',time:2000}];
  assert.equal(mergeTimeline(legacy,[{...second,text:'分析图片',time:2000}]).length,2);
  assert.equal(mergeTimeline(legacy,[{...second,text:'分析图片',imageRefs:undefined}]).length,2);
});
