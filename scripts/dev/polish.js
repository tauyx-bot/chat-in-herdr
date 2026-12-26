export default async function polish(v, { shot, patch, until, log }) {
  if (!v.fixture) throw new Error('mock only');
  const cx = v.viewCx;
  const item = (id, kind, text, extra = {}) => ({ op:'upsert', item:{ id, kind, text, time: Date.now(), ...extra } });
  const check = (ok, label) => { if (!ok) throw new Error(label); log(`ok ${label}`); };
  v.pickDirectory = async () => v.sessions[0].cwd;
  await v.editProject('add');
  await shot('sample-a');
  v.setComposer('检查导入任务中失败行的处理，保留原始顺序。'); v.send(cx);
  check(await until(() => !v.selected.draft && v.items.length), 'first send');
  const source = Array.from({ length: 801 }, (_, n) => `\tconst row${n} = parseRow(${n}, "订单");`).join('\n');
  patch([item('long-code', 'assistant', '```ts\n' + source + '\n```', {turnDone:true}), {op:'set',field:'phase',value:'idle'}]);
  check(await until(() => [...(v.editors?.values() ?? [])].some(e => e.state)), 'native readonly editor');
  v.toggleCode('a-long-code:0', cx);
  check(await until(() => [...v.editors.values()].some(e => e.state?.value() === source)), '801 lines, tabs and Unicode');
  await shot('expanded');
  v.toggleCode('a-long-code:0', cx);
  patch([{op:'remove', id:'long-code'}, item('answer','assistant','已检查 `parseRow` 和重试逻辑。\n\n- 失败行保留原始行号\n- 空字段不会覆盖旧值\n- 导入完成后返回汇总',{turnDone:true})]);
  v.models = ['DeepSeek V4.1 Flash','DeepSeek V4.1','DeepSeek V4 Pro','DeepSeek V3','Qwen Plus','Qwen Flash','Kimi'].map((name,i) => ({name,id:`fixture/${i}`,reasoning:['low','medium','high','xhigh']}));
  v.modelId = v.models[0].id; v.thinking = 'medium'; v.modelMenuOpen = true; v.changed();
  await shot('models'); v.modelMenuOpen = false;
  v.hoverProject = v.projects[0].id; v.projectMenu = v.hoverProject; v.changed(); await shot('project');
  v.projectMenu = v.hoverProject = null; v.changed(); await shot('sample-b');
  patch([item('photos', 'user', '对照这两张图检查导入流程。', {images:2,imageRefs:['sample-a','sample-b']})]);
  check(await until(() => v.thumbnails?.get('inline:sample-b')?.path), 'thumbnail loaded');
  await shot('photos'); v.openImage(v.mediaSources(v.items.at(-1)), 0); await shot('viewer');
  v.stepImage(1); check(v.imageViewer.index === 1,'next image'); v.handleEscape(cx); check(!v.imageViewer,'close viewer');
  v.setComposer('先检查字段映射'); v.send(cx);
  check(await until(() => v.live[v.selectedKey] === 'working'), 'task started');
  for (const text of ['检查异常行', '补充单元测试', '更新导入文档']) {
    v.setComposer(text); v.send(cx); await until(() => v.stateByKey[v.selectedKey].queue.some(q => q.text === text));
  }
  const queue = () => v.stateByKey[v.selectedKey].queue;
  const id = queue()[1].id;
  await v.queueAction('up', id); check(queue()[0].id === id, 'move up');
  await v.queueAction('down', id); check(queue()[1].id === id, 'move down');
  v.queueMenu = id; v.changed(); await shot('queue'); v.handleEscape(cx);
  v.setComposer('请把失败行汇总为表格。\n保留原始文件，先不要提交。'); v.changed();
}
