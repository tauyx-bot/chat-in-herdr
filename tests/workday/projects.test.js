import test from 'node:test';
import assert from 'node:assert/strict';
import { create, sidebarRows, buildRows } from './host.js';
import { messages } from '../../scripts/dev/fixture.js';

async function add(v, cwd) {
  v.pickDirectory = async () => cwd;
  await v.editProject('add');
  return v.projects.find(p => p.cwd === cwd);
}

test('only registered local directories group tasks; exact match, recent and removal', async () => {
  const {view:v} = create('daily');
  v.sessions = v.sessions.map((s,i) => ({...s,cwd:`C:/project/${i}`,workspaceId:`w${i}`})).reverse();
  assert.equal(v.groups().length,1); assert.equal(v.groups()[0].sessions.length,100);
  assert.equal(v.groups()[0].sessions[0].id,'demo-0');
  const a = v.sessions[0]; const p = await add(v,a.cwd);
  await add(v,a.cwd); assert.equal(v.projects.length,1);
  v.sessions.push({...a,id:'child',cwd:a.cwd+'/child',workspaceId:'child'}, {...a,id:'remote',machine:'linux'}, {...a,id:'other',provider:'pi'});
  assert.equal(v.groups()[0].sessions.length,2); assert.equal(v.groups()[1].sessions.length,101);
  await v.editProject('remove',p.id); assert.equal(v.groups()[0].sessions.length,103);
  assert.equal(v.fixture.created.length,0);
});

test('temporary folders never register projects, even when starting a conversation', async () => {
  const {view:v,cx,settle,send} = create('small');
  v.newSession(null,cx); await settle();
  v.pickDirectory = async () => 'C:/temporary';
  assert.ok(await v.pickWorkspace()); await send('临时任务');
  assert.equal(v.projects.length,0); assert.equal(v.groups()[0].key,'recent');
  assert.equal(v.fixture.created[0].cwd,'C:/temporary');
});

for (const count of [9,10,11,35]) test(`project pagination: ${count} sessions`, async () => {
  const disk = new Map(); const {view:v} = create('small',disk);
  const [a,b] = v.sessions;
  const rows = (s,n) => Array.from({length:n},(_,i)=>({...s,id:`${s.id}-${i}`,title:`任务 ${i+1}`,updatedAt:n-i}));
  v.sessions = [...rows(a,count), ...rows(b,15)];
  const pa = await add(v,a.cwd), pb = await add(v,b.cwd);
  const visible = p => sidebarRows(v).filter(r=>r.session?.workspaceId === p.workspaceId);
  const more = () => sidebarRows(v).some(r=>r.id===`more:${pa.id}`);
  for (let limit=10; ; limit+=10) {
    assert.equal(visible(pa).length,Math.min(limit,count)); assert.equal(more(),limit<count);
    assert.equal(visible(pb).length,10);
    if (limit>=count) break;
    v.moreSessions(pa.id);
  }
  await v.toggleGroup(pa.id); assert.equal(visible(pa).length,0);
  v.filterSidebar(`任务 ${count}`); assert.equal(visible(pa).length,1);
  v.filterSidebar(''); assert.equal(visible(pa).length,0);
  const reopened = create('small',disk).view; reopened.sessions = v.sessions;
  assert.ok(reopened.collapsed.has(pa.id)); await reopened.toggleGroup(pa.id);
  assert.equal(sidebarRows(reopened).filter(r=>r.session?.workspaceId===pa.workspaceId).length,Math.min(10,count));
  await v.toggleGroup(pa.id); assert.equal(visible(pa).length,count);
});

test('local expansion still works after server exhaustion and never displays a history button', async () => {
  const {view:v,select,flush} = create('long'); await select(v.sessions[0]);
  v.pageMore = false;
  assert.equal(v.items.length,5000);
  for (let i=0;i<167;i++) { v.scheduleEarlier(true); await flush(); }
  assert.equal(buildRows(v).filter(row=>row.kind==='user').length,2500);
  assert.ok(!buildRows(v).some(row=>row.kind==='earlier'));
  assert.ok(!v.fixture.calls.includes('history.page'));
});

test('one page in flight, no automatic retry on error, overlap deduped and A→B→A invalidated', async () => {
  const {view:v,select,flush,cx} = create('small'); const [a,b] = v.sessions;
  await select(a); const request = v.request;
  let pending = Promise.withResolvers(), calls=0;
  v.request = (op,...args) => op === 'history.page' ? (++calls, pending.promise) : request(op,...args);
  const first = v.loadEarlier(cx); v.loadEarlier(cx); assert.equal(calls,1);
  pending.reject(new Error('离线')); await first;
  v.scheduleEarlier(false); await flush(); assert.equal(calls,1);
  pending = Promise.withResolvers(); v.scheduleEarlier(true); await flush(); assert.equal(calls,2);
  const prev = messages('small','older').slice(0,2);
  pending.resolve({items:[...prev,prev[0],v.items[0]],more:true}); await flush();
  assert.equal(v.items.length,12); assert.equal(v.error,null);
  pending = Promise.withResolvers(); const late = v.loadEarlier(cx); await select(b); await select(a);
  pending.resolve({items:[{id:'stale',kind:'user',text:'stale'}],more:false}); await late;
  assert.ok(!v.items.some(i=>i.id==='stale')); assert.equal(v.pageBusy,false);
});
