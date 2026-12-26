export default async function projects(v, { shot, wait, log, until }) {
  if (!v.fixture) throw new Error('mock only');
  const cx = v.viewCx;
  const [a,b,c] = v.sessions;
  const names = ['更新订单导出格式','定位空列表原因','库存变更通知','同步搜索条件','优化商品排序','新增导入校验','核对配送时间','整理接口返回值','审批记录展示','批量操作回归','修复价格精度','订单状态筛选'];
  v.sessions = [...names.map((title,i) => ({...a, title, id:`task-${i}`, provider:i%2?'pi':'codex',updatedAt:Date.now()-i*3600000})),b,c];
  v.selectSession(v.sessions[0], cx);
  await shot('recent');
  for (const row of [a,b]) { v.pickDirectory = async () => row.cwd; await v.editProject('add'); }
  const [p,q] = v.projects;
  await v.toggleGroup(q.id);
  await shot('folders');
  v.moreSessions(p.id); await shot('more');
  const request = v.request;
  const entries = Array.from({length:100}, (_,i) => ({ id:`row-${i}`,kind:i%2?'assistant':'user',text:`第 ${Math.floor(i/2)+1} 轮 · ${i%2?'已复核导入记录，校验结果与原始数据一致。':'检查订单分页与筛选状态。'}` }));
  let pages = 0;
  v.request = async (op,data,...rest) => {
    if (op === 'preview.get') return {items:entries.slice(-30),rev:'page'};
    if (op === 'history.page') {
      pages++;
      const end = entries.findIndex(item => item.id === data.before);
      if (end < 1 || data.limit !== 50) throw new Error('bad page request');
      await wait(100);
      return {items:entries.slice(Math.max(0,end-50),end),more:end>50};
    }
    return request(op,data,...rest);
  };
  v.selectSession(v.sessions[1],cx);
  if (!await until(() => v.items.length === 30 && v.timeline.viewH > 0)) throw new Error('missing initial page');
  await wait(200);
  const list = v.timeline;
  list.scrollBy(list.total); list.top = 320; v.changed(); await wait(200);
  await shot('before');
  const anchor = list.rowsAt().find(row => row.y >= 60 && row.y < 320);
  if (!anchor) throw new Error('missing anchor');
  list.scrollBy(40); v.changed();
  if (!await until(() => v.items.length === 80 && !v.pageBusy,3000)) throw new Error('page not loaded');
  await shot('after');
  const current = list.rowsAt().find(row => row.id === anchor.id);
  log(`pages=${pages} anchor=${anchor.id} before=${anchor.y} after=${current?.y}`);
  if (pages !== 1 || !current || Math.abs(current.y-anchor.y-40)>2) throw new Error('scroll anchor moved');
}
