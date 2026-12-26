# Chat in Herdr：开发指南

给在这个仓库里干活的人和 Agent。先读"底线"和"怎样算做完"，其余按需查。

Herdr 桌面里的原生聊天页：左边选机器、Agent、会话，右边看历史、发消息、审批。后面接官方的 Codex、Pi、Cursor。
产品目标和取舍见 `plan.md`。它是最初的计划，和代码不一致时以代码为准（例如里面写的 WebSocket 已换成 TCP）。

## 研发与协作规范

本轮目标、分工、操作剧本、验收矩阵与实测记录见 [DSH 对齐计划](DSH-ALIGNMENT.md)。此处只维护长期规则。

- 主 Agent 负责调度、修改产品与正式测试代码、复现和最终验收。设计、测试两个协作者独立工作、复用上下文，只读产品；测试可在隔离目录实验。设计给参考源码位置、具体行为和验收条件，测试给可复现步骤、种子和证据。
- 只改本仓库。DSH Web 仅作交互参考；Desktop 只读源码，不启动。仅复用 Herdr 已提供的 Agent 能力，不能为 DSH 单独接协议、SDK、进程、会话存储或模拟终端。
- 全程禁止 Computer Use、系统键鼠和坐标点击。用已有脚本驱动隔离宿主、检查渲染状态及截图。不要操作或截图用户窗口。
- 验收只跑短时、确定性的模拟测试，不读用户历史、不启动真实 Agent、不请求模型、不做长时间负载。宿主用 `live.mjs --mock`，具体入口见执行手册。
- 区分模拟、源码推断、宿主实测和真实模型证据。记录未验证、失败及阻塞项，不能用模拟通过替代真实验收。每次修复补可重复回归。

## 底线

- **别碰用户正在用的东西。** 开发时用隔离窗口（见"测 UI"）。不要在用户的真实会话里发测试消息，不要重启 herdr-core。
- **装到用户的 Herdr 之前**，先确认没有对话在运行：安装会重启 Runtime，中断正在跑的任务。
- **只读 Agent 的数据。** Codex、Pi、Cursor 的会话文件和数据库是事实来源，不能写。我们自己的数据只放在状态目录里。
- **点开会话只是看历史。** 不启动、不连接 Agent；用户发送消息或点"连接"时才启动。
- **自研后端只有一个 Runtime 进程。** 不按机器、页面或会话另起进程。远端只走 herdr-core，不加 SSH、隧道或常驻脚本。
- **不改 Herdr 自带的文件。** `AGENTS.md`、`*.d.ts`、`frame/`、`layouts/main.json` 会被它重写。
- `runtime.json` 里有 token；截图和基准输出里有用户的真实对话。都不要提交或外传（`dist/` 已被忽略）。

## 结构

```text
mods/chat-in-herdr（QuickJS + GPUI，纯 JS，不编译）
        │  本机 TCP，一行一个 JSON，先发 hello + token
packages/runtime（Node，唯一的后端进程）
        │  `hc connect` 管道
herdr-core ── 本机 Agent / 远端机器上的 Agent
```

| 位置 | 负责 |
|---|---|
| `mods/chat-in-herdr/main.js` | 页面状态、连接、收事件、切换会话 |
| `mods/chat-in-herdr/transport.js` | 到 Runtime 的 TCP 连接 |
| `mods/chat-in-herdr/render/` | 各部分怎么画；颜色、字号、圆角在 `tokens.js`，虚拟列表在 `vlist.js` |
| `packages/protocol` | mod 和 Runtime 之间的消息类型 |
| `packages/runtime` | `server.ts` 请求分发，`sessions.ts` 运行中的会话，`peers.ts` TCP，`event-batcher.ts` 合并流式增量 |
| `packages/providers` | 三种 Agent 的官方协议适配 |
| `packages/history` | 读本机和远端历史、会话内容，带版本号的缓存 |
| `packages/storage` | 自己的 SQLite：会话索引、草稿、偏好 |
| `packages/core-client` | 和 herdr-core 通信 |
| `packages/renderer` | 公式转 SVG，存到磁盘缓存 |

默认位置：mod 装在 `~/.config/herdr-app/mods/chat-in-herdr`，状态目录是 `~/.config/chat-in-herdr`。

## 日常命令

```powershell
npm run build                                # 类型检查、编译到 dist/、生成 buildId
node --test "dist/tests/**/*.test.js"        # 全部测试；跑的是 dist，先 build
herdr-app check mods/chat-in-herdr           # mod 能否加载
npm run test:acceptance                      # 短时模拟回归，不接用户会话
npm run test:visual                          # 隔离窗口，浅色模拟截图
npm run install:local                        # 备份后装进用户的 Herdr
npm run rollback:local                       # 退回最近一次备份
```

- 没有 `npm test`。单独一组用 `npm run test:p1` 这类命令（p0–p6、p8）。
- 远端测试默认跳过，设 `CHAT_IN_HERDR_P0_REMOTE=<机器名>` 才跑。
- 删除或改名 `.ts` 后先删掉 `dist/` 再 build，否则旧产物还在，会被测试跑到、被安装带走。
- `herdr-app check` 会真的执行 `init()`。有副作用的代码要用 `checking()` 挡住，否则检查一次就可能停掉用户的 Runtime。
- 它还会在 mod 目录里生成 `gpui-kit.d.ts`。`render/` 下的那份没有被忽略，别提交。

## 测性能

思路：**先量出时间花在哪，再改；改完用同一个脚本再量一次。** 不要凭感觉优化。

### 1. 一层一层量

一次"打开会话"要经过下面几层。每层单独计时，慢的那层会自己露出来。

| 层 | 怎么量 | 参考值 |
|---|---|---|
| 读文件、查库 | 在 Node 里直接调用 `dist/packages/history` 的函数，对真实数据计时 | 本机最多约 31 ms |
| Runtime 处理 | 写个 Node 小脚本连 `tcpPort`，发请求计时 | 本机 0.5–12 ms；远端首次 130–230 ms，缓存后约 2 ms |
| 传输 | **在 mod 里面**连发 20 次 `ping` | 见下 |
| 渲染 | 在 mod 里统计渲染次数和 JS 耗时 | 一次 1–4 ms |
| 用户感受 | 从点击到内容画出来 | 约 15–45 ms |

最容易漏的是传输：上次从 Node 测 Runtime 只要几毫秒，界面却很慢。到 mod 里一量，Herdr 的 WebSocket 每个来回约 70 ms，换成 TCP 后 20 次请求从 1525 ms 降到 5 ms。**Node 里快不代表 mod 里快，一定要在真实宿主里测。**

### 2. 在真实窗口里跑基准

```powershell
npm run build
node scripts/dev/live.mjs scripts/dev/day-perf.js --mock --out before
# 改代码
npm run build
node scripts/dev/live.mjs scripts/dev/day-perf.js --mock --out after
```

结果在 `dist/live/<名字>.txt` 和 `.png`。`day-perf.js` 使用模拟历史，统计到面板重绘的延迟。下列是原有 `bench.js` 指标的说明，不是本轮的测试入口：

- `shown`：从操作到画出来。再次打开多在 15–30 ms，偶尔到 40 ms。
- `panelRenders`：右侧重画了几次。一次操作超过 3–4 次，说明有多余的 `changed()`。流式测试绕过了 Runtime 的合并，每条增量画一次是正常的。长回答用 `long-stream.js`，它看界面线程最长被占住多久。
- `panelJs`：右侧搭建界面的 JS 总耗时，不含 GPUI 的布局和绘制。
- 别给它接 `| Select-Object -First`：会提前掐断脚本，临时目录来不及清理。
- 数字会波动，只看一次不算数；对比时同一台机器各跑几次。

基准没有覆盖的要另外写 drive 脚本，例如滚动、打字、远端机器、快速连点。

### 3. 常见原因，按这个顺序查

1. 请求来回太多，或者本可并行的在排队。
2. 重复劳动：同一文件反复解析，同一段 Markdown 反复切分。用版本号或 `WeakMap` 缓存。
3. 重画范围太大：流式输出一个字，侧栏也跟着重建。
4. 推送太碎：每个增量单独发一次。
5. 界面在等远端：应该先显示缓存，再在后台核对。

## 测 UI

思路：**不靠手点。用脚本把界面直接推到要看的状态，截图，看图，再改。** 一轮只要几秒，还不影响用户的窗口。

写一个 drive 脚本，放在临时目录即可：

```js
// view 就是 main.js 里的页面对象，状态随便改，改完调 changed()
export default async (view, { wait, until, log }) => {
  view.selectSession(view.filteredSessions()[2], view.viewCx);
  await until(() => !view.previewLoading);
  view.permMenuOpen = true;   // 打开权限菜单
  view.changed();
};
```

```powershell
node scripts/dev/live.mjs $env:TEMP\ui.js --mock --out menu  # 截图到 dist/live/menu.png
```

- **一定要打开图片看**，脚本没报错不等于画对了。检查对齐、截断、溢出、遮挡、空白。
- 难复现的状态直接造数据：用 drive 的 `patch([...ops])` 模拟 Runtime 的推送（消息、审批、队列、计划都行，格式见 `packages/protocol` 的 `session.patch`）。这样不用启动真实 Agent，也不花模型额度。不要直接写 `view.items`、`view.ask`、`view.plan`，它们由会话状态推出来，下一次更新就被盖掉。
- 一个脚本看多个状态：中途调 `await shot("名字")`，图在 `dist/live/<out>-<名字>.png`。`killRuntime()` 结束隔离的 Runtime，用来测重连。
- UI 验收聚焦日常桌面浅色窗口：写消息、读长回复和代码、审批、停止、排队、切换任务和恢复输入。只跑短时模拟，不做窄窗口专项。
- 改 mod 不用重新 build，直接再跑一次；改 `packages/` 才要 build。
- 截图仅使用隔离窗口的 `shot`；不要把用户当前画面带入验收。

隔离窗口的原理：`live.mjs` 用临时的 `HERDR_APP_HOME`，mod 改名为 `cih-live`，结束后清理。`--mock` 在启动前接入模拟请求处理器，不启动 Runtime。旧版非模拟入口会连接同一个 herdr-core，本轮不要用。

## 写 mod 时的坑

- 宿主是 QuickJS，没有 JIT，比 Node 慢很多。单次渲染超过约 100 ms 会被打断，长计算放到 Runtime。
- `Buffer` 解码总是得到空字符串，也没有 `TextDecoder`。所以 Runtime 发出的 JSON 全是 ASCII（中文写成 `\uXXXX`），mod 用 `String.fromCharCode` 还原。
- `net` 读空闲连接约 30 秒会抛超时，连接其实还好，继续读就行。
- 改完状态调 `view.changed()`，不要直接 `cx.notify()`；侧栏是独立子视图，只在它读到的内容变化时重画。侧栏用到新状态时，要把它加进 `changed()` 里的列表。
- `changed()` 靠比较引用判断变化，所以列表和对象要**换新的**，不要原地修改。
- 异步结果回来时，用户可能已经切走。写入前核对 `previewSeq`、`selectedKey` 或 `activeMachine`。
- 延后的重画用 `this.viewCx`，事件回调里的 `cx` 过后可能失效。
- 保存任何 mod 文件都会热重载，但后台标签页要等再次显示才会加载新版。

## 写 Runtime 时的约定

- 加接口：在 `server.ts` 的 `onRequest` 加一个 `case`，成功用 `reply`，失败用 `fail`；在 `tests/` 里补一个真的走 TCP 的测试，可以用 `tests/line-socket.ts`。
- Runtime 是单线程。同步的长活会卡住所有会话，要分段让出。
- 远端读取要去重、能并行就并行，先回缓存再后台核对。返回旧数据时标 `stale`。
- 发给界面的内容要有上限；工具输出现在大多截到 16,000 字符。
- 改了消息格式，mod 和 Runtime 要一起改。两者靠 `buildId` 对齐，不一致时 mod 会重启 Runtime。

## 安装和排错

- 安装顺序不能变：**先 Runtime，`main.js` 最后写。** 写 mod 会立刻触发热重载并启动新 Runtime，文件没拷完就会启动失败。
- 新增的 mod 文件若不在 `render/` 或 `icons/` 里，要加进 `scripts/install.mjs`，否则装完就缺文件。
- 装完切到聊天标签页，然后核对：`runtime.json` 的 `buildId` 等于 `dist/build-info.json` 的，`herdr-app status` 的 `errors` 为空，再截一张图。

| 现象 | 先看 |
|---|---|
| 一直"正在读取历史"或空白 | `hc ls --all` 找 `chat-in-herdr-runtime`，再 `hc read <地址>` 看退出原因 |
| `name_taken` | 已有同名 Runtime 但连不上。确认没有对话在跑，再 `hc kill chat-in-herdr-runtime` |
| 改了没生效 | 标签页是否切到前台；`buildId` 是否一致；是否忘了 build |
| mod 加载失败 | `herdr-app status` 的 `errors` |

## 怎样算做完

- [ ] build、全部测试、`herdr-app check` 都通过。
- [ ] 修 bug 时补了一个能复现它的测试；界面问题没法自动测，就留改前改后的截图对比。
- [ ] 动了界面：看过相关状态的截图。
- [ ] 动了性能、渲染或传输：有改前改后的数字。
- [ ] 动了远端：在真实的远端机器上试过。
- [ ] 要装给用户：装完按上面核对过。
- [ ] 清掉临时文件和自己启动的进程，`git status` 里只有该有的改动。

汇报时写清楚：改了什么、实测结果、**哪些没有测**。没跑过的不要说成已验证，失败了就直说。

提交信息沿用现有格式：`fix(ui): ...`、`feat(runtime): ...`、`test(perf): ...`。用户没要求就不要提交或推送。
