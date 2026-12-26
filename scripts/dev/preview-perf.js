export default async (v, {wait, panel, until, log, shot}) => {
  if (!v.fixture) throw Error('mock only');
  v.selectSession(v.sessions[0],v.viewCx);
  await until(()=> !v.previewLoading); await shot('sample-a');
  v.setComposer('预览后应保留的草稿'); v.onComposerChange(); v.focusComposer(); await shot('sample-b');
  const sources=['inline:sample-a','inline:sample-b'];
  v.attachments = sources; v.changed();
  if (!await until(()=>sources.every(id=>v.thumbnails.get(id)?.path))) throw Error('thumbnail missing');
  await wait(180);
  const count=()=>v.fixture.calls.filter(op=>op==='attach.preview').length;
  const calls=count(), startRenders=panel.renders;
  const breakdown = {};
  const measure=async (name,fn,times) => {
    const renders = panel.renders;
    const before=panel.overlays, start=Date.now(); fn();
    if (!await until(()=>panel.overlays>before,1000)) throw Error(`${name} did not repaint`);
    times.push(Date.now()-start);
    breakdown[name] = (breakdown[name] || 0) + panel.renders - renders;
  };
  const open=[], close=[], switchImage=[];
  for(let i=0;i<30;i++) {
    await measure('open',()=>{v.openImage(sources,0);v.openImage(sources,0);},open);
    if(i===0) await shot('opened');
    await measure('switch',()=>v.stepImage(1),switchImage);
    await measure('close',()=>v.handleEscape(v.viewCx),close);
  }
  await wait(100);
  for (const [label,times] of Object.entries({open,close,switchImage})) {
    times.sort((a,b)=>a-b);
    log(`${label} n=30 P50=${times[14]} P95=${times[28]} max=${times[29]} ms`);
    if(times[28]>50) throw Error(`${label} exceeded 50 ms`);
  }
  log(`panel redraws=${panel.renders-startRenders}, duplicate requests=${count()-calls} ${JSON.stringify(breakdown)}`);
  if(panel.renders!==startRenders || count()!==calls || v.composer.value()!=='预览后应保留的草稿') throw Error('preview isolation');
};
