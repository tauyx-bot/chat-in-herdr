// Shared by Node and QuickJS. No filesystem, network or fallback to a real Runtime.
export const sizes = { empty: 0, small: 10, daily: 100, heavy: 1000, extreme: 10000, long: 1 };
const names = ["管理后台", "API 服务", "旧版客户端", "桌面工具", "组件库", "发布脚本"];
const topics = ["订单列表的分页与筛选", "定位接口超时", "审查 README 和调用链", "修复 Windows 路径引用", "初始化工程", "回归测试"];
const now = Date.now();
export function history(size, machine = "local") {
  if (!(size in sizes)) throw new Error(`Unknown fixture: ${size}`);
  return Array.from({ length: sizes[size] }, (_, i) => {
    const n = [0,1,2,0,1,2,0,3,4,5][i % 10];
    const provider = i === 6 && size === 'small' ? 'cursor' : i % 2 ? 'pi' : 'codex';
    const titles = ['订单列表的分页与筛选','排查支付接口超时','审查旧版客户端启动流程','补充筛选条件的测试','错误码与重试策略','整理依赖升级清单','修复登录页表单校验','修复 Windows 路径引用','初始化工程','发布前回归测试'];
    return { provider, machine, id: `demo-${i}`, title: titles[i % 10] + (i >= 10 ? ` · ${Math.floor(i / 10) + 1}` : ''), workspaceId: `ws-${machine}-${n}`, projectKey: `${machine}-${provider}-${n}`,
      projectName: names[n], cwd: (machine === "local" ? "C:/项目/" : "/srv/") + names[n], updatedAt: now - i * 3600000 };
  });
}

export function messages(size, id) {
  const i = Number(id.split("-")[1]) || 0;
  const count = { empty: 0, small: 10 + i % 11 * 2, daily: 30 + (i % 86) * 2, heavy: 100 + (i % 201) * 2, extreme: 30, long: 5000 }[size];
  const dialogue = [
    `帮我看看${topics[i % 6]}，先不要修改。`, '我会先确认触发条件，然后检查请求参数和页面状态。',
    '只有切换筛选后才会出现，首次进入没问题。', '找到了。列表停留在第 4 页时切换状态，接口只返回两页数据，当前页自然是空的。',
    '能保留排序和每页条数吗？', '可以。只重置 `page`，让 `sort` 和 `pageSize` 保持原值。',
    '按这个方案改一下。', '已更新筛选回调。\n\n```ts\nsetQuery(prev => ({ ...prev, status, page: 1 }));\n```',
    '回归测试覆盖了哪些情况？', '**已通过 3 个用例**\n\n- 从末页切换筛选\n- 清除筛选后保留排序\n- 暂无匹配订单时展示空状态',
  ];
  return Array.from({ length: count }, (_, j) => ({ id: `${id}-${j}`, kind: j % 2 ? "assistant" : "user",
    text: dialogue[j % dialogue.length],
    time: now - (count - j) * 60000 }));
}

export function installFixture(view, size = "small", drafts = new Map()) {
  const projects = (sessions) => Array.from(new Map(sessions.map(s => [s.projectKey, { key: s.projectKey, name: s.projectName, provider: s.provider }])).values());
  const states = new Map();
  const calls = [];
  const answers = [];
  let next = 0;
  const machines = ["local", "linux", "slow", "offline"].map((name, i) => ({ name, label: ["本机", "Linux", "慢速远端", "离线缓存"][i] }));
  const state = key => {
    if (!states.has(key)) states.set(key, { key, epoch: "mock", rev: 0, items: [], asks: [], queue: [], phase: "idle", settings: { model: "DeepSeek", thinking: "low" } });
    return states.get(key);
  };
  function patch(key, ops) {
    const old = state(key);
    const event = { event: "session.patch", key, epoch: old.epoch, from: old.rev, rev: old.rev + 1, ops };
    states.set(key, view.applyFixtureOps(old, ops));
    view.onRuntimeEvent(event, view.viewCx);
  }
  const created = [];
  let registered = drafts.get('pref:registered-projects') || [];
  const identity = cwd => view.sessions.find(s => s.cwd === cwd)?.workspaceId ?? `ws:${cwd}`;
  view.fixture = { state, calls, answers, patch, created };
  view.pickDirectory = async () => null;
  view.request = async (op, data = {}, onData) => {
    calls.push(op);
    const key = data.key ?? `${data.machine}:${data.provider}:${data.sessionId}`;
    switch (op) {
      case 'workspace.identify': return { workspaceId:identity(data.cwd) };
      case 'project.add': case 'project.update': case 'project.remove': case 'project.list': {
        const workspaceId = data.cwd && identity(data.cwd);
        const match = registered.find(p => p.workspaceId === workspaceId);
        let id = data.projectId;
        if (op === 'project.add') {
          id = match?.id || `registered-${++next}`;
          if (!match) registered = [...registered, { id, workspaceId, cwd:data.cwd, name:data.cwd.split(/[\\/]/).pop(), available:true }];
        }
        if (op === 'project.remove') registered = registered.filter(p => p.id !== id);
        if (op === 'project.add' || op === 'project.update') {
          if (match && match.id !== id) throw new Error('文件夹已绑定其他项目');
          registered = registered.map(p => p.id === id ? { ...p, ...data, ...(workspaceId ? { workspaceId } : {}), ...(op === 'project.add' ? { collapsed:false } : {}) } : p);
        }
        if (op !== 'project.list') drafts.set('pref:registered-projects',registered);
        return { projectId:id, projects:registered };
      }
      case 'history.page': return { items:[], more:false };
      case "history.list": {
        const sessions = history(size, data.machine);
        return { sessions, projects: projects(sessions) };
      }
      case "machines.list": return { machines };
      case "session.open": onData({ state: state(key) }); return {};
      case 'workspace.agent': {
        const key = `workspace-agent:${data.workspaceId}`;
        if (data.provider) drafts.set(key, data.provider);
        return { provider: drafts.get(key) || 'codex' };
      }
      case 'session.new': {
        const cwd = data.cwd ?? registered.find(p => p.id === data.projectId)?.cwd ?? view.sessions.find(s => s.workspaceId === data.workspaceId)?.cwd;
        if (!cwd) throw new Error('请选择工作目录');
        created.push({ ...data, cwd });
        return { id: `new-${++next}`, cwd, workspaceId: data.workspaceId };
      }
      case "preview.get": return data.rev ? { unchanged: true } : { items: messages(size, data.sessionId), rev: "fixture" };
      case "draft.get": return { text: drafts.get(key) };
      case "draft.set": drafts.set(key, data.text); return {};
      case "pref.set": drafts.set(`pref:${key}`, data.value); return {};
      case "pref.get": return { value: drafts.get(`pref:${key}`) };
      case 'session.label': {
        const name = `pref:sessionLabels:${data.machine}`;
        const labels = drafts.get(name) || {};
        const { machine, key: ignored, ...patch } = data;
        const label = { ...labels[key], ...patch };
        drafts.set(name, { ...labels, [key]: label });
        return { label };
      }
      case "models.list": return { models: [{ id: "DeepSeek", name: "DeepSeek", reasoning: ["low", "high"] }] };
      case "session.send": {
        const item = { id: data.clientId, kind: "user", text: data.text, images: data.attachments.length, time: Date.now() };
        if (state(key).phase === "working") patch(key, [{ op: "queue", list: [...state(key).queue, { ...item, attachments: data.attachments }] }]);
        else patch(key, [{ op: "upsert", item }, { op: "set", field: "phase", value: "working" }]);
        return {};
      }
      case "session.queue": {
        const queue = state(key).queue;
        if (data.action === 'resume') {
          if (queue.length && state(key).phase === 'idle') patch(key, [
            { op: 'queue', list: queue.slice(1) }, { op: 'upsert', item: queue[0] }, { op: 'set', field: 'phase', value: 'working' },
          ]);
          return {};
        }
        const removed = queue.find(x => x.id === data.queueId);
        if (['up','down','promote'].includes(data.action)) {
          const index = queue.indexOf(removed);
          const target = data.action === 'promote' ? 0 : index + (data.action === 'up' ? -1 : 1);
          if (index < 0 || target < 0 || target >= queue.length) return {};
          const list = queue.slice(); list.splice(index, 1); list.splice(target, 0, removed);
          patch(key, [{ op: 'queue', list }]);
          if (data.action === 'promote' && state(key).phase === 'idle') return view.request('session.queue', { key, action: 'resume' });
          return {};
        }
        if (data.action === 'update') {
          if (removed) patch(key, [{ op: 'queue', list: queue.map(x => x === removed ? { ...x, text: data.text } : x) }]);
          return { updated: Boolean(removed) };
        }
        if (data.action !== "remove") throw new Error("Unsupported queue action");
        patch(key, [{ op: "queue", list: queue.filter(x => x !== removed) }]);
        return { removed };
      }
      case "session.interrupt": patch(key, [{ op: "set", field: "phase", value: "idle" }]); return {};
      case "session.answer": answers.push(data); patch(key, [{ op: "asks", list: state(key).asks.filter(x => x.id !== data.askId) }]); return {};
      case "session.control": {
        const settings = { ...state(key).settings };
        if (data.op2 === "set_thinking") settings.thinking = data.payload.level;
        if (data.op2 === "set_permission_mode") settings.permission = data.payload.mode;
        patch(key, [{ op: "set", field: "settings", value: settings }]); return {};
      }
      case "session.close": case "attach.release": return {};
      case 'attach.preview': {
        const ref = data.imageRef || data.path;
        if (ref === 'sample-a' || ref === 'sample-b') return { path: `data/${ref}.png` };
        throw new Error('Fixture: unavailable thumbnail');
      }
      default: throw new Error(`Unsupported fixture request: ${op}`);
    }
  };
  view.ws = { close() {} };
  view.machines = machines;
  view.sessions = history(size);
  view.applyProjects(registered);
  view.state = "ready";
  view.changed();
}
