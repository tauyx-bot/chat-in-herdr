export default async function check(v,{wait, until, log, panel, shot, patch}) {
  if (!v.fixture) throw Error('mock only');
  const cx = v.viewCx;
  const rows = n => Array.from({length:n},(_,i) => ({id:`same-${i}`,kind:i%2?'assistant':'user',text:i%2?
    `### 检查结果 ${i}\n\n- 保留 **已完成** 的步骤与 \`cursor-agent\` 输出\n- 重新连接后继续处理下一项\n- 运行失败时保留输入` : `检查第 ${i/2+1} 个任务的状态`}));
  const open = async s => { v.selectSession(s,cx); if(!await until(()=>!v.previewLoading,1000)) throw Error('preview timeout'); await wait(24); };
  let empty=0, gaps=0;
  const inspect = async label => {
    const t = v.timeline, laid=t.laid;
    if (!laid || !t.viewH || !t.shown.length) { if (!empty++) await shot('zero'); return; }
    const first = t.offsets.get(t.shown[0]), last = t.shown.at(-1);
    const bottom = t.offsets.get(last) + (t.heights.get(last) ?? 0);
    if (first > t.top+2 || (last !== laid.items.at(-1)?.id && bottom < t.top+t.viewH-2)) {
      log(`gap ${label}: ${first}..${bottom} viewport ${t.top}..${t.top+t.viewH}`);
      if (!gaps++) await shot('gap');
    }
  };
  for (const [i,n] of [100,500,5000].entries()) {
    await open(v.sessions[i]);
    const items = rows(n);
    items.splice(n-2,0,...Array.from({length:45},(_,j)=>({id:`tool-${j}`,kind:'tool',category:'read',status:'completed',text:`src/task-${j}.ts`})),
      {id:'final',kind:'assistant',turnDone:true,text:'### 处理结果\n\n1. **任务检查**\n\n- 已核实日志\n- 输出可用\n- 请查看详细结果。'});
    v.setBase(v.selectedKey, items); v.timelineLimit = Math.min(n, 120); v.pageMore=false; v.changed(); await wait(100);
    log(`${n}: viewport=${v.timeline.viewH} total=${v.timeline.total} rows=${v.timeline.shown.length}`);
    await inspect(n);
    for (const dy of [620,850,1700,-1100,250,-2200,4800,-3200,360,-180]) {
      v.timeline.scrollBy(dy); v.changed(); await wait(50); await inspect(`${n}:${dy}`);
    }
    v.timeline.toBottom(); v.changed(); await wait(60); v.toggleProcess('p:tool-0',cx); await wait(50); v.toggleProcess('p:tool-0',cx);
    v.timeline.scrollBy(460); v.changed(); await wait(50);
    patch([{op:'upsert', item:{id:'delta', kind:'assistant',text:'后台输出'}}]); await wait(50);
    if (v.timeline.sticky) throw Error('stole reading position');
    await inspect('stream'); await shot('scroll-'+n);
  }
  const code = '```ts\n' + 'const value = 13;\n'.repeat(801) + '```';
  patch([{ op:'upsert', item:{id:'large',kind:'assistant',text:code} }]);
  v.timeline.toBottom(); v.toggleCode('a-large:0',cx);
  if (!await until(()=>[...v.editors.values()].some(e=>e.state?.value().length>12000),1500)) throw Error('editor not mounted');
  for(const dy of [3000,-3100,2400,-2500]) {
    v.timeline.scrollBy(dy); v.changed(); await wait(80); await inspect('code');
  }
  v.toggleCode('a-large:0',cx);
  for (let i=0;i<50;i++) {
    if (i<30) { v.newSession(v.sessions[i%6].workspaceId,cx); await wait(20); }
    await open(v.sessions[(i+1)%v.sessions.length]);
    await inspect('switch-'+i);
  }
  log(`empty=${empty} gaps=${gaps} renders=${panel.renders}`);
  if (empty || gaps) throw Error('uncovered viewport');
}
