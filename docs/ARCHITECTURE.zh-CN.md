# 逆向分析报告：VSCode Opencode v1.4.2

[English](ARCHITECTURE.md) | 简体中文

本文记录对 `vyomeshupadhyay.vscode-opencode-1.4.2` 的逆向过程、还原出的架构与协议，以及本项目在重建时做出的取舍。阅读代码前先看这份文档，能少走很多弯路。

---

## 1. 分析对象与方法

源插件（只读）：

```
D:\scoop\apps\vscode\1.149.0\data\extensions\vyomeshupadhyay.vscode-opencode-1.4.2
├─ package.json          清单：contributes 全量（命令/菜单/配置/keybindings）
├─ README.md / CHANGELOG.md / LICENSE.txt
├─ media/icon.png        扩展图标
├─ media/opencode.svg    activitybar 图标
└─ dist/
   ├─ extension.js       135 KB，63 行，esbuild 压缩（宿主端）
   ├─ webview.js         716 KB，压缩（React 前端）
   ├─ webview.css        85 KB
   └─ codicon-FSJRJUGQ.ttf
```

没有 `src/`、没有 `node_modules`、没有 sourcemap，所有逻辑都在两个 bundle 里。

分析步骤：

1. **格式化**：在项目内 `.tools/` 安装 `prettier@3.4.2`（不污染全局），把两个 bundle 格式化成可读代码：
   - `analysis/raw/extension.pretty.js`（7 855 行）← `dist/extension.js`
   - `analysis/raw/webview.pretty.js`（约 4.5 万行）← `dist/webview.js`
2. **认模块**：压缩后的类名是 `k`/`Ae`/`Me`/`Ve`… 这类单字母，先靠「谁 new 谁」+「方法名」把装配链还原出来，再逐个补语义。
3. **对 SDK**：`@opencode/client@2.4.5` 的 `dist/promise/client.d.ts` 与 `generated/types.d.ts` 是权威签名来源，凡是 bundle 里出现的 `client.xxx.yyy(...)` 都在类型定义里核对过，避免臆造接口。
4. **枚举事件**：用正则从 `webview.pretty.js` 里抽出全部 `case "session.…"`，得到事件名清单，再回填归约器。
5. **重写**：按还原出的模块边界重写 TypeScript（本项目 `src/` 与 `webview/src/`），并在关键处加中文注释说明「上游这里在做什么」。

---

## 2. 宿主端架构

### 2.1 装配链

上游在 `activate()` 里按固定顺序构造组件，前一个通常是后一个的构造参数：

```
Connection(单例)
  └─ EventStream            服务端事件流（WS/SSE + 看门狗 + 退避重连）
       └─ ChatView          单个聊天视图（webview 控制器）
            └─ ChatViews   视图集合：侧边栏 view + 任意多个 tab panel
                 ├─ StatusBar
                 ├─ Automation      自动批准 / 通知 / 自动开 diff
                 ├─ McpBridge       IDE → OpenCode 的 MCP server
                 └─ Terminals        PTY / TUI / shell 终端
```

`deactivate()` 只释放自己创建的资源，**不关闭共享的后台服务**——因为 `opencode serve` 可能是用户自己起的、或其它窗口正在用。

### 2.2 模块矩阵

| 本项目文件 | 上游职责 | 关键点 |
| --- | --- | --- |
| `src/opencode/binary.ts` | 定位 `opencode` 可执行文件 | 配置 → PATH → 常见安装路径；Windows 额外试 `.exe/.cmd` |
| `src/opencode/service.ts` | 服务发现与生命周期 | 读 `service.json`、`/api/info` 探测、版本比对、`stop`、standalone 启动 |
| `src/opencode/connection.ts` | 连接状态机 | 4 种模式、401 弹凭据、断线mark、`explain()` 给人类可读原因 |
| `src/opencode/rpc.ts` | webview 的 SDK 白名单代理 | 命名空间白名单 + 危险动词拦截 + 参数注入 + 返回脱敏 |
| `src/core/eventStream.ts` | 事件流 | 60 s 空闲看门狗、500 ms→15 s 指数退避、连续 2 次失败置 error |
| `src/core/workspace.ts` | 多根工作区目录选择 | `workspaceState` 记 `opencode.activeDirectory` |
| `src/core/lastChoice.ts` | 每目录的模型/agent/MCP 记忆 | `globalState` key `opencode.lastChoice`，最多 50 条 |
| `src/core/config.ts` | 读配置 | `inspect()` 只取 `globalValue ?? defaultValue`，避免被工作区级配置劫持 |
| `src/ui/chatManager.ts` | webview 控制器 + RPC 分发 | 消息队列、20 s 超时、`init` 后 flush、约 30 个 host 方法 |
| `src/ui/diff.ts` | 虚拟文档 diff 视图 | scheme `opencode-diff`，before/after 由反向/正向应用 patch 得到 |
| `src/ui/terminals.ts` | PTY / TUI / shell | WS 二进制帧、首字节控制位、`shell.output` 轮询 |
| `src/ui/mcpBridge.ts` | MCP server | WS 长连接、9 个 IDE 工具、工具参数 realpath 校验 |
| `src/ui/automation.ts` | 自动化策略 | 自动批准、完成通知、自动打开 diff |
| `src/ui/statusBar.ts` | 状态栏 | 连接态 + 忙碌态，`setContext` 驱动命令 enablement |

### 2.3 服务发现与连接状态机

`service.json` 位置：`$XDG_STATE_HOME/opencode/service.json`，默认 `~/.local/state/opencode/service.json`。结构：

```json
{ "id": "...", "version": "0.x.y", "url": "http://127.0.0.1:PORT", "pid": 12345 }
```

探测 `GET {url}/api/info` 的判定：

| 结果 | 语义 | 动作 |
| --- | --- | --- |
| 200 且版本主版本一致 | 可用 | 复用 |
| 200 但主版本不一致 | 不兼容 | `stop` 后按需重启 |
| 404 | 端点不存在（旧版/别的服务） | 视为不兼容 |
| 401 / 403 | 需要凭据 | 提示输入用户名密码 |
| 其它状态码 / 超时 / 连接失败 | 不可用 | 按模式回落 |

四种模式（`opencode.server.mode`）：

- `auto`（默认）：先找现有服务，找不到就自己 spawn
- `service`：必须复用现有服务，找不到就报错
- `standalone`：永远自己 spawn `opencode serve --port 0 --hostname 127.0.0.1`，从 stdout 正则抓 `http://127.0.0.1:\d+`
- `url`：连 `opencode.server.url` 指定的远端

`ensure()` 以 30 s 为上限轮询，等待 `service.json` 出现且探测通过。

### 2.4 事件流

- 用 SDK 的 `client.event.subscribe({ signal, onActivity })` 拿到异步迭代器，宿主把每个事件原样转发给所有 webview。
- **60 s 空闲看门狗**：超过 60 s 没有任何活动就主动断开重连（防止半开连接静默失效）。
- **退避**：500 ms 起，翻倍到 15 s 封顶。
- **连续 2 次失败**即置为 `error`，状态栏变红，webview 显示 banner。
- `session.updated`、`session.index` 这类高频无信息量事件在转发前被丢弃（`isDroppedEvent`）。

### 2.5 webview RPC 协议（安全模型的核心）

前端不能直接调 SDK，只能发：

```jsonc
{ "type": "call", "id": "c1", "target": "api", "method": "session.list", "args": { } }
```

宿主回：

```jsonc
{ "type": "result", "id": "c1", "ok": true, "data": … }
{ "type": "result", "id": "c1", "ok": false, "error": "…" }
```

`target: "api"` 走 `callApi()`，规则见 `src/opencode/rpc.ts`（与上游 1.4.3 逐条对齐，对应 bundle 里的 `rn` / `an` / `ht`）：

1. 方法名必须是 `a.b.c` 点分标识符（`^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)*$`）；
2. 命中**拒绝清单**直接报错：`server.pair|connect`、`debug.*`、`event.*`、`experimental.persistentPty.(shutdown|handoff)`；
3. 必须命中**允许清单**里某条正则，否则拒绝。清单共 33 组，覆盖 agent/command/config/credential/integration/mcp/model/permission/provider/pty/session/shell/skill/vcs/worktree 等，`experimental.*` 里只开了 mcp 增删连、automation、job、session 的 export/import/stats/**contextUsage/contextRaw**、usage.limits；
4. 沿**自有属性**逐段解析（`hasOwnProperty` 校验），最终必须是函数，`this` 绑定到父对象；
5. 返回值若是 `AsyncIterable`（事件流、日志流）不许走 RPC；
6. **返回脱敏**：方法名以 `model|provider|config|integration|credential|agent` 开头时，把 `apiKey/apikey/api_key/password/secret/token/accessToken/refreshToken/access/refresh` 这些字段和 `headers` 的全部值替换成 `••••`，深度上限 12；
7. **参数注入**（本项目补充）：除 `message.*` 外自动补 `location: { directory }`。

`target: "host"` 走 `chatManager` 的 host 方法（见 4.2）。

> 注意：宿主自己的命令（重命名/删除/归档会话）是直接调 SDK 的，不受白名单约束——白名单只约束不可信的 webview。
>
> 1.4.2 时代的重建版本用的是「命名空间白名单」（`ROUTES` + `SAFE_METHODS` + 危险动词）；对照 1.4.3 的 bundle 后已改成上面的正则清单，语义更贴近上游，也顺手打开了 `file.find`、`skill.list`、`mcp.resource.catalog` 与两个 context 接口。

### 2.6 PTY 协议

打开终端面板的完整链路：

```
client.pty.connect.token({ ptyID, location, "x-opencode-ticket": "1" })
  → 返回 ticket
WS: {base}/api/pty/{ptyID}/connect?location[directory]=<dir>&ticket=<ticket>
  → 双向流
```

- 发送：纯文本（按键/粘贴），不做 JSON 包装。
- 接收：字符串或 `ArrayBuffer`。**`ArrayBuffer` 首字节为 `0` 的是控制帧，必须跳过**，否则终端里会出现乱码控制字符。
- 尺寸同步：`client.pty.update({ ptyID, size: { rows, cols } })`，在 `Pseudoterminal` 的 `setDimensions` 里调用。
- TUI 模式：另开一个终端跑 `opencode`（attach 到当前目录），shell 模式：`client.shell.create` + 轮询 `shell.output`（500 ms 一次，30 分钟超时兜底）。

### 2.7 IDE MCP 桥

方向是**反向**的：扩展作为 MCP **server**，主动连到 OpenCode：

```
WS: {base}/api/experimental/client-mcp?name=<name>&location[directory]=<dir>
```

协议版本 `2025-11-25`，实现 `initialize` / `ping` / `tools/list` / `tools/call`，暴露 9 个工具：

| 工具 | 作用 |
| --- | --- |
| `get_diagnostics` | 取工作区/文件诊断 |
| `get_open_editors` | 当前打开的编辑器列表 |
| `get_selection` | 当前选区文本与位置 |
| `open_file` | 在编辑器打开文件（可带行列） |
| `workspace_symbols` | 工作区符号搜索 |
| `document_symbols` | 单文件符号 |
| `go_to_definition` | 跳定义 |
| `find_references` | 找引用 |
| `hover` | 悬停信息 |

要点：

- 会话关联靠 `params._meta["ai.opencode/sessionID"]`，用于把工具结果记到对应会话。
- 所有文件路径必须 `realpath` 后仍然落在当前工作目录内，否则拒绝（防止 agent 借 IDE 之手越界读写）。
- 连接 key 是 `url|name|directory` 三元组，任一变化就重建；断线指数退避重连。
- 局限：Node 内置 `WebSocket` 不支持自定义 header，所以 basic auth 场景没有传 `Authorization`（上游同样只在 URL 里带凭据）。代码里保留了注释说明。

### 2.8 diff 视图

- 虚拟文档 scheme：`opencode-diff`，URI 形如 `opencode-diff:/<before|after>/<file>?<base64url JSON>`。
- `before` = 反向应用 patch 得到，`after` = 正向应用 patch 得到；`parsePatch()` 只处理 unified diff 的常见形态。
- `session.diff` 返回 `FileDiffInfo[]`：`{ file, patch, additions, deletions, status }`，`status ∈ added|deleted|modified`。
- 多文件时弹 QuickPick 选文件，然后 `vscode.diff` 打开。

### 2.9 上下文占用接口（1.4.3 新增）

服务端 2.5.0 里多了两个只读实验接口，`context` 页签全靠它们：

```
GET /api/experimental/session/{id}/context/usage?topItems=&includeText=
  → SessionContextUsageInfo
GET /api/experimental/session/{id}/context/raw?includePrompt=
  → SessionContextUsageRawInfo
```

`SessionContextUsageInfo` 的结构（`@opencode/client` 的 `generated/types.d.ts`）：

| 字段 | 含义 |
| --- | --- |
| `estimatedTotal` | 估算的 prompt 总 token |
| `window.measured` / `window.limit` | 上一轮实测值 / 模型窗口上限 |
| `window.compactionTrigger` / `reserve` | 触发压缩的阈值 / 预留余量 |
| `window.lastOutput` / `lastReasoning` | 上一步的输出与推理 token |
| `cache.last` / `cache.session` / `misses` | 输入、cacheRead、cacheWrite 与未命中次数 |
| `media.count/bytes/dims` | 图片等媒体的数量、体积、尺寸 |
| `prompt.source` | `live`（实测）或 `estimated`（估算） |
| `buckets[]` | 按 `SessionContextUsageBucketID` 拆分：`baseline / chat / codemode / cm_catalog / compaction / files / media / notices / reasoning / shell / skills / agents(_global/_local) / mcp` |
| `compacted` / `compactionCount` | 是否已压缩、压缩次数 |

前端只在用户点开「Raw prompt」时才请求 `contextRaw`，避免每次进设置页都传一大段 prompt。服务端不提供该接口（404 / `NotFound` / `UnsupportedContentType`）时，页签显示一条说明而不是报错。

---

## 3. Webview 端架构

### 3.1 状态管理

不依赖 Redux/Zustand，而是自研外部 store：

- `store.ts` 维护一个不可变根状态，`setState` 触发通知；
- `useStore(selector)` 用 `useSyncExternalStore` 订阅，选择器结果按引用比较；
- 状态分片：`connection` / `sessions` / `messages`（按 sessionID 索引）/ `permissions` / `agents` / `models` / `commands` / `mcp` / `composer`（输入框、附件、当前模型/agent）/ `panel` / `panelTab` / `toasts`。

### 3.2 事件归约

`events.ts` 是单个大 `switch (event.type)`，把服务端事件映射成状态变更。覆盖的事件族：

| 族 | 事件 |
| --- | --- |
| 会话 | `session.created` / `updated` / `deleted` / `archived` / `unarchived` / `renamed` / `moved` / `status` / `idle` / `usage.updated` / `viewed` / `agent.selected` / `model.selected` / `metadata.updated` |
| 消息 | `session.message.created` / `updated` / `content.updated` |
| 文本 | `session.text.started` / `delta` / `ended` |
| 推理 | `session.reasoning.started` / `delta` / `ended` |
| 工具 | `session.tool.input.started` / `input.delta` / `input.ended` / `called` / `progress` / `success` / `durable` / `failed` |
| 执行 | `session.execution.started` / `succeeded` / `failed` / `interrupted` |
| 压缩 | `session.compaction.started` / `ended` / `failed` |
| 权限 | `permission.asked` / `replied` |
| MCP | `mcp.status.changed` |

增量事件靠 `(sessionID, assistantMessageID, ordinal)` 定位到具体内容块，再拼接 `delta`。

### 3.3 消息模型

直接采用服务端 `message.list` 的形态，不做二次建模：

```ts
// 用户消息
{ id, time, type: "user", text, files: [...], agents?, skills? }
// 助手消息
{ id, time, type: "assistant", agent, model,
  content: [ { type: "text", text } | { type: "reasoning", text } |
             { type: "tool", id, name, state } ],
  cost?, tokens?, error? }
// 工具状态
{ status, input, content, metadata, error, time }
```

渲染时按 `content[]` 顺序展开：文本走 Markdown，推理走折叠块，工具走 `ToolCard`。

### 3.4 主要组件

| 组件 | 职责 |
| --- | --- |
| `App.tsx` | 布局、面板切换（chat / sessions / settings）、快捷键、滚动跟随 |
| `Header.tsx` | 标题、连接状态点、新建会话/会话列表/设置入口 |
| `Composer.tsx` | 自适应高度输入、附件/技能胶囊、`@` 引用菜单（技能/agent/文件）、`/` 命令联想、模型/agent 菜单、发送/停止 |
| `Message.tsx` | 单条消息：用户气泡 / 助手内容序列 / 错误 / token 与耗时 |
| `ToolCard.tsx` | 工具卡：名称、一行摘要、状态徽标、可折叠的输入/输出 |
| `Markdown.tsx` | `marked` 解析 + `highlight.js` 高亮 + `DOMPurify` 清洗 + 代码块复制 |
| `SessionList.tsx` | 会话列表：搜索、重命名、归档、删除、fork |
| `SettingsPanel.tsx` | 设置外壳：顶栏（返回 + 搜索）、图标 rail、14 个子页路由、搜索过滤与 tooltip |
| `settings/parts.tsx` | 设置页通用零件（Section / Field / ToggleRow / PaneHead / ShowMore / Stat / AsyncGate / useAsync / usePaneFilter），与上游同名组件一一对应 |
| `settings/*Pane.tsx` | 14 个子页的实现；`settings/data.ts` 放各页取数与 `compact` / `money` / `relative` 等格式化 |
| `ContextPane.tsx` | 上下文窗口占用：仪表、缓存、媒体、按桶拆分、raw prompt（1.4.3 新增） |
| `PermissionPrompt.tsx` | 权限请求：once / always / reject |
| `Toasts.tsx` | 轻量提示 |

### 3.5 `@` 引用与 `/` 命令（1.4.3 起与 TUI 对齐）

- `@` 打开引用菜单，三组候选按顺序排列：**技能**（来自 `skill.list`，已挂的只留 chip）→ **agent**（`agent.list`，primary 与 subagent 全列，subagent 单独标注）→ **文件与目录**（`file.find`：空查询用 `"."`、80 ms 防抖、`limit 30`、含目录，label 用相对路径且目录补 `/`），整体截断 60 条。
- 选中技能：正文插入 `@<skill-id> `，同时把技能挂到输入框的 chip 上；已挂的技能不再出现在菜单里，只显示 chip（与上游描述一致）。
- 选中文件：插入 `@<相对路径> ` 并挂成附件；目录只插入提及。
- 发送时 `session.prompt` 带 `skills: [{ id, mention:{start,end,text} }]`，mention 区间是正文里 `@id` 的位置；agent 同理走 `agents`。
- `/` = 服务端 `command.list`（含项目 `.opencode/command` 与配置里的自定义命令）+ 上游内置命令表（new / clear / compact / btw / fork / rename / export / models / agents / sessions / changes / terminal / settings / mcp / connect / web），同名以服务端为准，截断 50 条；带参数的命令只把 `/name ` 填进输入框，其余立即执行。
- 菜单打开时 `↑/↓` 移动、`Enter`/`Tab` 选中、`Esc` 关闭，鼠标悬停也会同步高亮项。

---

## 4. host ↔ webview 消息表

### 4.1 宿主 → 前端

| type | 说明 |
| --- | --- |
| `init` | 首次挂载：连接状态、设置、目录列表、能力标记 |
| `event` | 转发服务端事件（原样） |
| `state` | 连接态/忙碌态/目录变化 |
| `settings` | 配置变更推送 |
| `command` | 宿主发起的前端动作（`ask` / `openSettings` / `sessionDeleted` / `sessionArchived` …） |
| `result` | RPC 回包 |

### 4.2 前端 → 宿主（`target: "host"`）

| method | 作用 |
| --- | --- |
| `openFile` / `revealInExplorer` | 打开文件 / 在资源管理器定位 |
| `openDiff` / `openSessionDiff` | 打开单文件 / 整会话 diff |
| `readFile` | 读取文件内容（附件预览） |
| `openExternal` / `copyToClipboard` | 外部链接 / 复制 |
| `setSetting` / `setAutoApprove` | 改配置 / 设置自动批准 |
| `selectDirectory` / `setDirectory` | 选择/切换工作目录 |
| `newTerminal` / `openTui` / `openWebUi` | 终端相关入口 |
| `showLogs` / `openSettings` | 日志 / 设置 |
| `getConnection` / `setConnection` | 读/写连接表单（mode / url / username / password / binary，密码进 SecretStorage） |
| `reconnect` / `restartServer` / `openSettingsJson` | 设置页 General 的四个操作按钮 |
| `openShell` / `openPty` | Processes 页：打开 shell 输出 / 附着到已有终端 |
| `promptText` | 让宿主弹输入框（Providers 连 API key） |
| `setModelDefault` | Models 页的 Make default（本版本明确抛错，不改用户配置） |
| `exportSession` / `importSession` | 会话导出导入 |
| `log` / `notify` | 前端日志 / 系统通知 |
| `attachSelection` / `attachFile` | 把选区/文件加为附件 |
| `setModel` / `setAgent` | 切换模型 / agent |
| `closePanel` | 关闭当前面板 |

---

## 5. 配置项（17 项，与上游一致）

| 配置 | 作用 |
| --- | --- |
| `opencode.server.mode` | `auto` / `service` / `standalone` / `url` |
| `opencode.server.url` | `url` 模式下的地址 |
| `opencode.server.username` | 服务端 basic auth 用户名 |
| `opencode.binaryPath` | 指定 CLI 路径 |
| `opencode.autoApprove` | 自动批准所有权限请求 |
| `opencode.ide.enableMcpBridge` | 是否启动 IDE MCP 桥 |
| `opencode.ide.mcpName` | MCP 客户端名 |
| `opencode.chat.fontSize` 等 | 聊天界面微调 |
| `opencode.diff.autoOpen` | 有变更时自动打开 diff |
| `opencode.notifications.onComplete` | `never` / `whenHidden` / `always` |
| `opencode.showEditorTitleButton` | 编辑器标题栏按钮 |
| `opencode.statusBar.enabled` | 状态栏显示 |

---

## 6. 重建时的差异与简化

如实记录，避免误导：

1. **不重打包第三方 UI 库**：上游 bundle 里混着一些内部组件，本项目用 React 19 + 手写组件重建，UI 细节不会像素级一致，但信息结构与交互一致。
2. **MCP 桥不带 Authorization**：见 2.7，受 Node `WebSocket` 限制，仅注释说明。
3. **patch 应用是简化实现**：`applyPatch()` 支持 unified diff 的常见 hunk，遇到二进制/重命名等边界情况会提示失败而不是硬算。
4. **事件名以 SDK 类型为准**：上游 webview 里出现过一些服务端已不再派发的历史事件（如 `session.renamed`），本项目保留归约分支但不主动依赖。
5. **未实现**：上游的多根工作区高级联动、部分实验性 `experimental.persistentPty.*` 细节、遥测上报（上游也没有明显遥测）。
6. **配置读取策略**：只用 `globalValue ?? defaultValue`，不读工作区级覆盖——避免仓库里的 `.vscode/settings.json` 把用户指向陌生服务（这是有意的安全选择，也符合上游行为）。

### 6.1 关于 1.4.3 四条功能改动的落地情况

| 上游改动 | 本项目 | 说明 |
| --- | --- | --- |
| `@` 菜单列出技能，插入 `@skill-id` 并附加，已附加只留 chip；`/` 只留命令 | ✅ 已实现 | `Composer.tsx` 的 mention 菜单 + `attachSkill` / `removeSkill`；`send()` 带 `skills`/`agents` 的 mention 区间 |
| Providers 设置页按 provider 名过滤时整页清空 | ✅ 已按上游语义实现 | 顶栏搜索 + 页内 Filter 双层：搜索命中 label/keywords 决定 rail，页内 `match()` 为「任一字段 includes」；Models 页当前页被过滤掉时自动跳第一个命中页 |
| Automations：Run now 跳转会话、`in …` 延迟格式、创建后刷新列表 | 🟡 部分实现 | Automations 页已重建（列表 / 暂停恢复 / 删除 / 新建表单 / 404 降级文案）；`Run now` 只调 `experimental.automation.run` 后刷新，不跳会话；延迟写法原样透传服务端 |
| Settings 新增 Context 页签 | ✅ 已实现 | `ContextPane.tsx`：占用仪表、measured/estimated、压缩阈值与状态、cache 读写、媒体、按桶拆分、按需 raw parts |
| SDK 2.5.0 / MCP 模板 mimeType | ✅ 已升级/已展示 | `@opencode/client` 2.5.0；MCP 页签拉 `mcp.resource.catalog` 并显示模板的 `mimeType`；`experimental.mcp.app.*` 与 `mcp_apps` 配置按上游一样暂不暴露 |

---

## 7. 验证记录

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 宿主类型检查 | `npx tsc -p . --noEmit` | 0 error |
| 前端类型检查 | `npx tsc -p webview --noEmit` | 0 error |
| 构建 | `node esbuild.mjs` | `dist/extension.js` 204 KB、`dist/webview.js` 1.9 MB、`dist/webview.css` 70 KB |
| 激活冒烟 | `node .tools/smoke.cjs` | `activate()`/`deactivate()` 通过，清单 41 条命令全部注册（+1 条内部别名 `opencode.diagnostics.report`），视图 `opencode.chat` 注册成功 |
| 打包 | `npx vsce package --no-dependencies --allow-missing-repository` | `opencode-vscode-1.4.3.vsix`，12 个文件（`.vscodeignore` 已排除源码、分析产物和 sourcemap） |

冒烟测试用桩实现替换 `vscode` 模块（`EventEmitter`/`Uri`/`window`/`workspace`/`commands`/`secrets` 等），只验证「装配链能跑通、命令与视图都注册上」，不覆盖真实 UI 行为。
