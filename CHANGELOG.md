# 变更记录

本工程是对 `vyomeshupadhyay.vscode-opencode` 的逆向重建，版本号跟随被分析的上游版本。

## 1.4.3

对齐上游 1.4.3（`dist/extension.js` 135,570 → 136,679 字节，`dist/webview.js` 716,393 → 723,331 字节；`webview.css`、`media/*` 无变化）。

### 新增

- **composer 的 `@` 引用菜单**（`webview/src/components/Composer.tsx`）：输入 `@` 列出技能、agent、文件三组候选，`↑/↓/Enter/Tab/Esc` 操作，鼠标悬停同步高亮。
  - 技能来自 `skill.list`；选中后正文插入 `@<skill-id> `，并作为胶囊挂在输入框上，已挂的技能不再出现在菜单里（与上游「already-attached skills show only as chips」一致）。
  - 文件来自 `file.find`，查询词 ≥ 2 字符才发请求，160 ms 防抖。
  - 发送时 `session.prompt` 带结构化的 `skills: [{ id, mention: { start, end, text } }]` 与 `agents: [{ name, mention }]`，mention 区间由正文里 `@xxx` 的位置算出。
  - `/` 菜单保持只有命令，技能不再混进去。
- **设置页新增 Context 页签**（`webview/src/components/ContextPane.tsx`）：读取服务端两个只读实验接口
  `experimental.session.contextUsage` / `contextRaw`，展示
  - 估算 prompt 对窗口上限的占用条（含 compaction 触发阈值刻度、`measured` / `estimated` 来源、`compacted ×N` 状态）；
  - cache 的 input / cacheRead / cacheWrite / misses；
  - 媒体数量、体积、尺寸；
  - 按 bucket 拆分的 token 占用（baseline / chat / codemode / compaction / files / media / reasoning / shell / skills / agents / mcp …），可展开看每条 item 的字符数与 token；
  - 按需点「Raw prompt」时再请求 `contextRaw`，避免每次进设置页都拉整段 prompt。
  - 服务端不提供该接口（404 / `NotFound` / `UnsupportedContentType`）时显示说明文字，不报错。
- **MCP 页签展示资源模板**：新增 `mcp.resource.catalog` 调用，列出模板的 `name` / `uriTemplate` / `server` / `mimeType` / `description`。
- **RPC 代理层补开方法**：`file.find`、`skill.list`、`mcp.resource.catalog`、`experimental.session.contextUsage` / `contextRaw`。

### 变更

- **SDK 升级**：`@opencode/client` 2.4.5 → 2.5.0（新增 MCP Apps 端点与 `mcp_apps` 配置位；本工程与上游一致，暂不暴露）。- **`src/opencode/rpc.ts` 重写**：由「命名空间白名单 + 危险动词黑名单 + 参数/返回脱敏」改为与上游 bundle 一致的三段式——
  33 条正则的允许清单、拒绝清单（`server.pair|connect`、`debug.*`、`event.*`、`experimental.persistentPty.shutdown|handoff`）、
  密钥字段集合；命中 `model|provider|config|integration|credential|agent` 命名空间时把 `apiKey/password/secret/token/...` 与 `headers` 打码为 `••••`（深度上限 12），
  返回值是 `AsyncIterable` 的一律拒绝。顺带保留了本工程独有的 `location.directory` 自动注入（`message.*` 除外）。
  旧的 `sanitizeArgs`（>2 KB 的 data 替换成占位符）与 `sanitizeResponse`（剥掉 `patch`/`created`/`modified`）已删除——它们会静默破坏数据，且上游并没有这层处理。
- 设置面板页签由 4 个变 5 个：General / Models / MCP / Context / About。（已被下一节的 14 页 rail 取代。）

### 修复

- **连不上后端（401 Authentication required / No models configured）**：`src/opencode/service.ts` 的 `basicAuth()` 原来要求 `service.json` 里有 `username` 才发认证头，而服务端只写 `password`（用户名固定 `opencode`），于是所有请求都不带 `Authorization`，被服务端 401 拒绝，界面表现为红色 "Authentication required" 横幅 + "No models configured"，发消息也全部失败。现在改为「有 password 就发 Basic 头，用户名默认 opencode」。用 SDK 实测：`server.info` / `model.list`（94 个模型）/ `agent.list` / `session.list` 全部 200。
- **欢迎页与输入区视觉对齐上游**：页面结构改为 上游 1.4.3 的形态（方形 logo、`OpenCode` 标题、目录胶囊、`agent · model` 行、三个建议胶囊、`/ ! @ Tab` 快捷键提示、Recent sessions 列表），占位符改成 `Ask OpenCode anything… (@ to mention files, agents and skills, / for commands, ! for shell)`，输入区底部按「agent → model → 图标组 → 发送」排布，顶栏收敛为「标题 + 历史 + 更多」三个元素（新建会话、设置移进更多菜单）。
- 新增 host 方法 `attachImage`（工具栏「Attach images」按钮，只列图片类型）。
- **agent 用 id 而不是展示名**：`agent.list` 返回 `{id: "build", name: "Build"}`，而 `session.prompt` / `session.switchAgent` / `session.create` 认的是小写 id。此前一律传展示名，切 agent 和 prompt 都会偏。现在 `AgentInfo` 补了 `id`，输入区、`@agent` 提及、发送参数统一用 id，展示仍然用 `name`。
- **默认 agent 是 Build**：目录加载后若用户没选过，自动落到 `build`（与上游 `Qo()` 一致），并写回宿主草稿；输入区胶囊不再显示字面量 `agent`。
- **Tab 轮换 agent**：空输入框里 Tab 在可切换 agent（Build / Plan …）之间循环，Shift+Tab 反向；按过 Esc 后 Tab 恢复为移动焦点（与上游提示一致）。agent 菜单只列 `mode !== "subagent"` 且未隐藏的项，并高亮当前项。
- `/` 菜单在服务端没有返回任何命令时显示 "No slash commands returned by the server"，避免看起来像按键没反应。
- **`/` 菜单补齐内置命令表**：原来只有服务端 `command.list` 返回的 4 条（init / review / goal / automation），所以看起来「只显示很少一部分」。现在按上游 `Jb` 表补了 18 条内置命令（new / clear / compact / btw / fork / rename / export / models / agents / sessions / changes / terminal / settings / mcp / connect / web），同名以服务端为准（项目 `.opencode/command` 或配置里的自定义命令会覆盖同名内置项），带参数的命令只把 `/name ` 填进输入框，其余立即执行，整体截断 50 条。
- **`@` 菜单与原插件一致**：三组候选依次是「技能（`skill.list`，已挂的只留胶囊）→ agent（primary 与 subagent 全部列出，subagent 单独标注）→ 当前目录的文件与目录（`file.find`）」。文件搜索改为与上游同参数：空查询用 `"."` 也能出结果、80 ms 防抖、`limit 30`、结果含目录（label 用相对路径，目录补 `/`），整体截断 60 条。此前只在查询词 ≥2 字符时请求、且过滤掉目录，所以刚敲 `@` 时基本是空的。
- **IDE MCP 桥的 WebSocket 补认证**：`/api/experimental/client-mcp` 的握手不经过 SDK，原来没带 `Authorization`，服务端持续 401（每 10 s 一轮重连）。现在 `Connection` 暴露 `authHeaders`，`startClient` 把它塞进 WebSocket 的 init，实测握手 101；socket 异常关闭时把 close code 写进日志。
- **`permission.list` 不再打空 sessionID**：无活动会话时前端仍调用 `permission.list({})`，服务端报 `Expected a string starting with "ses"`（日志里是 `GET /api/session/undefined/permission`）。现在无 sessionID 直接清空权限列表。
- **打开面板不再自动落回上次的会话**：webview 初始化时只用「显式要求打开的 sessionID」，不再回退到上一次上报的 `state.sessionID`；侧边栏收到不带 id 的 `openSession` 时回到首页。避免重建 webview 时被直接丢进一个可能正在跑的会话里（看起来像「一打开插件就在和模型对话」）。同时在宿主侧给 `session.prompt|command|shell|compact|…` 这类会驱动模型的调用留一行日志，便于区分是谁发起的。

### Settings 界面重做（对齐上游 14 个子页）

原设置面板是「5 个文字页签 + 单列表单」，与上游 1.4.3 的形态完全不同。本轮按上游 shell 与其 14 个子页重写：

- **外壳**（`webview/src/components/SettingsPanel.tsx`）：`div.settings` > `div.header`（`codicon-arrow-left` 返回 + “Settings” + 右侧 `Search settings…`，有值时显示清除按钮）> `div.settings-split` > `nav.rail`（46 px 纯图标竖排）+ `div.settings-body`。rail 项 hover 300 ms 出浮动 tooltip（`.rail-tip`，按按钮 rect 定位），支持 `.rail-dot` 告警点（General 连接错误、MCP 有 error）。
- **搜索**：按上游关键词表过滤 rail（label 或 keywords 命中），当前页被过滤掉时自动跳第一个命中页；rail 空显示 “No settings match.”，正文显示 `No settings match “<q>”.`；切页时页内 Filter 重置为顶栏搜索词。
- **14 个子页**（顺序与图标同上游 `dp`）：General / Providers / Models / MCP / Agents / Skills / Commands / Permissions / Worktrees / Automations / Jobs / Context / Processes / Usage。通用零件（`settings/parts.tsx`）一一对应上游 `He`(Section) / `Ho`(Field) / `Wr`(ToggleRow) / `vt`(PaneHead) / `rr`(ShowMore) / `so`(Stat) / `Kt`(AsyncGate) / `Fi`(ErrorRetry) / `mt`(useAsync) / `ht`(usePaneFilter)。
- **General**：Server（状态、地址、版本+模式、工作区、内嵌连接子表单 Mode / URL / Username / Password（带 eye 切换，空白=沿用已存密码）或 Binary，改动后才出现 `✓ Save & reconnect`，四个操作按钮 Reconnect / Restart / Reload config / Logs）、Behavior（6 个开关 + `⚙ Open settings.json`）、Appearance（字号 10–24，默认 13）。
- **Providers**：Configured（`provider.list`，activation 徽章）、Credentials（`credential.list`，Activate / 删除）、Add provider（`integration.list`，Env / API key 按钮，`Show N more…` 每次 +30）。API key 走宿主输入框 + `integration.connect.key`。
- **Models**：Default（`model.default`）、Available（94 条，`N ctx`、default / in use 徽章、Use / Make default，首屏 8 条 `Show N more…`）。Make default 只提示「本版本未接」，不改用户配置。
- **MCP**：Servers（状态图标 + tools 数 + 错误行 + Disconnect/Connect/编辑/删除）、Add server（`form-grid`：name / local(命令) 或 remote(URL) / env textarea / Add，name 需 `^[\w-]+$`）、Resources（`mcp.resource.catalog` 的 template / resource 行，带 uri 与描述）。
- **Agents / Skills / Commands**：catalog 列表；Commands 点击把 `/<name> ` 填入输入框并回到聊天。
- **Permissions**：`permission.saved.list`，空态沿用上游原文，可按条删除。
- **Worktrees**：`location.get` 取 projectID 后 `worktree.list`，删除二次确认；Create worktree 走 `worktree.create`。
- **Automations / Jobs**：`experimental.automation.*` / `experimental.job.*`；接口 404 时按上游显示 “The connected server (OpenCode x) doesn’t expose …”；Automations 列表 + 折叠式「New automation」表单（in / at / every / cron）。
- **Processes**：Shell commands（`shell.list`，Output / 删除）、Server terminals（`pty.list`，Attach / 删除，`＋ New` 弹 Title + Command 对话框）。
- **Usage**：`experimental.session.stats({tools:"summary"})` 的 8 个统计卡 + 模型用量行，Limits 读 `experimental.usage.limits`（本机 `data:null` → “No limits configured.”）。
- **Context**：保留原有 `ContextPane`（更完整的 breakdown / raw prompt），外层套进新的 PaneHead + “Context window” Section，接口缺失时仍显示降级说明。
- **样式**：`webview/src/styles.css` 的设置段整段替换为上游 `webview.css` 的类名（`.pgroup/.prow/.toggle/.value-chip/.list/.list-row/.badge/.stat/.meter/.form-grid/.automation-grid/.rail*/.pane-head` …），统一加 `.settings` 前缀限定作用域，避免影响聊天区同名类。
- **宿主新增 callHost 方法**（`src/ui/chatManager.ts`）：`getConnection` / `setConnection` / `reconnect` / `restartServer` / `openSettingsJson` / `openShell` / `openPty` / `promptText` / `setModelDefault`（后者明确抛错：不改用户配置）。`Connection` 导出 `PASSWORD_KEY` 供连接表单读写 SecretStorage。

### 修复：Providers / Processes（以及同类）整页黑屏

- **根因**：服务端多数接口的返回是 `{ location, data }` 包装（`provider.list` / `integration.list` / `shell.list` / `pty.list` / `mcp.resource.catalog` / `model.default` / `experimental.usage.limits`），只有 `credential.list` / `worktree.list` / `permission.saved.list` / `experimental.automation.list` / `experimental.job.list` 是裸数组。新写的 Providers / Processes 页把包装对象直接当数组调 `.filter`，抛 `TypeError` 后整个 React 树被卸载，于是整块界面全黑（不只是这一页）。
- **修复**：`settings/data.ts` 新增 `unwrapData` / `unwrapArray`，所有设置页的列表请求统一走它们解包 + 兜底成空数组；`mcp.resource.catalog` 与 `usage.limits` 同样先解包再用。
- **加固**：`parts.tsx` 新增 `PaneBoundary`（React 错误边界），在 `SettingsPanel` 里按页签 key 包住正文；某一页渲染抛错时只在正文显示 “This settings page failed to render: …” + Try again，不再让整个面板白屏。
- **预览工具同步**：`.tools/preview/main.tsx` 的假数据改成与真实服务端同形状（`{location,data}` 包装 / 裸数组 / 裸对象三种并存），以后能提前暴露这类「形状不一致」的崩溃。

### 修复：`/` 菜单排版与回车行为对齐上游

- **单行紧凑排版**：原来每个候选项是「命令名一行 + 说明一行」的两行卡片、带 “Slash commands” 小标题。改为上游 `div.suggestions > div.suggestion` 结构：`codicon` + 命令名 + 说明同一行（服务端命令用 `symbol-event`，内置命令用 `zap`），`padding: 3px 6px`、`gap: 6px`、`max-height: 260px`，去掉标题栏；`@` 引用菜单共用同一套样式（技能 / agent / 目录 / 文件各用自己的图标）。
- **键盘**：`/` 菜单打开时 `↑` `↓` 移动选中项（带 `.selected` 高亮）、`Enter` / `Tab` 执行选中项、`Esc` 关闭菜单（文本不变，再输入才重新弹出）。此前只有鼠标点击能执行，按回车会把 `/mcp` 当成普通消息发给模型——这也是 `/mcp` 不打开 MCP 设置页的原因。
- **兜底**：正文恰好是 `/<内置命令>`（菜单被 Esc 关掉、粘贴后直接回车）时，`submit` 里也先执行内置命令，不再当消息发出；`/mcp` → Settings 的 MCP 页，`/settings` → General，`/models` `/agents` 打开对应选择器，`/new` `/clear` `/compact` `/fork` `/rename` `/export` `/sessions` `/changes` `/terminal` `/web` 各自生效。
- **输入法**：`isComposing` 期间不拦截按键，中文输入法回车上屏不会误触执行。

### 修复：各页的 Filter 输入框不生效

- **根因**：`usePaneFilter(initial)` 把传进来的值存进了自己的 `useState`，之后只用这份快照算 `match`。Filter 的值其实由 `SettingsPanel` 受控持有，输入框改的是外层 state，hook 里的快照不变，所以列表一律按空串匹配——看起来「打字没反应」。
- **修复**：`parts.tsx` 的 `usePaneFilter(value)` 改成纯派生：`match` 直接用当前值计算（去掉内部 state），Filter 依旧是受控输入，切页时仍由 `SettingsPanel` 重置为顶栏搜索词。
- **补齐 General 的分节过滤**：Server（server / connection / status / version / workspace / mode / url / username / password / binary / reconnect / restart / logs）与 Appearance（appearance / font / font size / text size / size）原来没有包 `match(...)`，无论输什么都整段显示；现在与上游一致按关键词显示或隐藏整节。
- **预览工具**：`harness.html` 增加 `?typing=xxx`，按原生 setter + `input` 事件模拟在页内 Filter 打字，用于回归这类「输入框能改、列表不动」的问题。

### 对齐上游：首页最近会话、MCP 运行状态、附件按钮

- **RECENT SESSIONS 变干净**：原来没有标题的会话会直接把 `ses_…` 这种 ID 当标题显示。现在按上游 `ga()` 处理——`title` 为空时显示 “New session”，多余空白折叠，超过 60 字截断加省略号；列表仍只取顶层（非 subagent）、未归档的会话，并按 `time.updated` 倒序取前 6 条。
- **输入区新增 MCP 运行状态按钮**（上游 `lT`）：`codicon-server` + 已连接数量徽章，tooltip 为 “MCP servers: N of M connected — click to start or stop (runtime only)”；有失败时图标转红、有连接时转绿。点开弹层列出每个 server（状态图标 + 名称 + Start / Stop / Retry，进行中显示 Starting… / Stopping… 并禁用按钮），底部 “⚙ Manage in settings” 跳到 Settings → MCP。Start/Stop 走 `mcp.connect` / `mcp.disconnect`（仅运行时生效）。
- **附件按钮对齐**：文件按钮改用上游的 `codicon-attach`（原来是 `codicon-paperclip`），两个按钮的 tooltip 就是 “Attach files” / “Attach images”，图片按钮只列 png/jpg/jpeg/gif/webp/bmp。
- **自动批准按钮的 tooltip 改成上游原文**：“Auto-approve for the session started by your next message (click to enable, off by default)”。

### 修复：思考过程默认折叠、发送后回到最新消息、附件图标

- **思考过程（Thought process）默认折叠**：原来流式时初始化为展开并一直保持打开，历史消息会满屏展开。现在默认收起，只显示一行标题 + 折叠箭头；流式结束时自动收起，需要时再点开（与上游 `Pr` 的“live 结束即 a(false)”一致）。
- **发送后自动聚焦到最新消息**：回车或点 Send 后，聊天区强制滚回底部并恢复“贴底”跟随，即使用户此前上滚过；会话切换时也会重置贴底状态。
- **附件图标看得清了**：`@vscode/codicons` 从 0.0.36 升到 0.0.45，旧字体里没有 `codicon-attach` 这个字形（渲染成方块/空白），现在渲染为上游同款回形针；图片按钮仍是 `codicon-file-media`。

### 修复：流式跟随、agent 模型、消息底部用量行

- **流式输出时聊天区持续跟随**：原来 `.chat` 上带 `scroll-behavior: smooth`，逐帧改 `scrollTop` 会不断重启平滑动画，永远追不上新内容；而且只在 `messages` 变化时滚一次，Markdown 延迟渲染把高度撑开的那一帧没人管。现在去掉容器上的 smooth（回底按钮单独用 `scrollTo({behavior:"smooth"})`），`App.tsx` 用 `ResizeObserver` 盯 `.messages` 高度、变化时同步贴底；`wheel`（deltaY<0）/`touchmove` 一发生就同步解除贴底，用户上滚后不再被拽回；切会话重置贴底；发送消息仍用 `scrollNonce` 强制回底。
- **根目录 `opencode.json` 里配置的 agent 模型生效**：此前初始化把「上次选择」的模型当成既成事实写进 composer，`session.create` 又显式传 model，压过了 agent 自己配的 model。现在加 `modelPicked` 标记，只有用户亲手挑过模型才在 `session.create` / `switchModel` 里传值；没挑过时交给 agent 配置，界面显示用 `effectiveModel`（手挑 → 会话 → agent → 上次选择）。切 agent 时一并带上该 agent 的 model 并串行 `switchAgent` → `switchModel`。输入区模型胶囊改显示模型名（如 `DeepSeek V4.1 Flash Free`）而不是 `provider/id`，agent 图标改为 `codicon-hubot`。
- **助手消息悬停显示用量行**（对齐上游 `.message-footer`）：消息下方一行小字 `deepseek-v4.1-flash-free · build · 106k in / 19 out · $0.0008 · 4.3s`，平时 `opacity: 0`，悬停整条消息时淡入；右侧是复制按钮（tooltip `Copy response`，点击后图标短暂变对勾，走宿主 `copyToClipboard`）。`finish === "length"` 时追加 `· truncated (max tokens)`。`events.ts` 的 `normalizeMessage` 补齐了 `tokens` / `cost` / `finish` / `time.completed` 四个字段（`session.messages` 与 `message.list` 的实际返回里都有）。
- **预览工具**：`?view=chat&hover=1` 强制点亮 footer 便于截图核对；`.tools/probe-message.mjs` 打印一条真实助手消息的 `model / agent / tokens / cost / finish / time`，确认字段形状。

### 修复：打开会话的模型显示、`@` 提及、复制按钮、`/rename`

- **打开会话时模型显示不对**：打开会话（`selectSession` / 带 sessionID 的 `init`）现在走新的 `adoptSessionChoice()`，把该会话自己的 `agent` / `model` 同步到输入区并清掉「用户亲手挑过模型」的标记。之前这个标记会残留，`effectiveModel` 于是优先返回上次手挑的模型，把会话 / agent 的模型盖住，胶囊看起来就是错的。`effectiveModel` 的优先级同时改成与上游 `yo()` 一致：会话模型 → 草稿手挑 → agent 配置 → 上次选择。`setModel` / `setAgent` 会同步乐观更新会话列表项，避免服务端事件回来前胶囊闪回旧值。
- **`@` 选中 agent 变成 `@@reviewer`**：候选项 label 本身已带 `@`，`applyMention` 又无条件拼了一个。现在按 label 是否已带 `@` 决定是否补前缀。
- **`@` 临时指定 agent 不再切换主工作区 agent**：agent 候选项不再调用 `setAgent`，只把 `@id` 写进正文，由 `session.prompt` 的 `agents` 参数作为这一条消息的临时 mention；发送时的 agent 过滤也去掉了 `mode !== "subagent"`，subagent（general / explore / quick-answer）同样可以被 `@` 指派。
- **复制按钮缺失**：消息底部 footer 的复制按钮原来只在「有正文」时渲染，纯工具调用的轮次（如 `execute / Step interrupted`）就没有按钮。现在每轮都渲染，复制内容是这条消息全部正文段落。
- **`/rename <标题>` 不生效**：`submit()` 原来只认「正文正好是 `/命令`」，带参数的写法会被当成普通消息发给模型。现在按 `/<命令> <参数>` 解析，参数直接交给内置命令执行。

### 修复：agent 没配模型时回落默认模型、当前会话缺用量行

- **agent 没有显式指定模型时用系统默认模型**：`setAgent()` 按上游 `ih()` 的写法取 `[agent.model, defaultModel]`（并要求该模型在当前 `model.list` 里存在），agent 没配 model 时就把草稿与会话的模型落到服务端默认，并 `switchModel` 过去。之前只在 agent 有 model 时才改，没 model 时会残留上一个 agent 的模型——于是把 agent 切到 `reviewer` 时胶囊还显示 `SubQ Savant 1.4 Free`。`State` 新增 `defaultModel`（`reloadCatalog` 每次都取 `model.default` 记一份），`effectiveModel` 的兜底链补上它：会话模型 → 草稿手挑 → agent 配置 → 服务端默认 → 上次选择。
- **当前会话的消息底部没有用量行**：流式事件（`session.text.*` / `tool.*`）只带正文，`tokens` / `cost` / `finish` / `time.completed` 只在 `message.list` 里有，所以重开插件（走 `message.list`）才有、当前会话里没有。新增 `refreshMessageUsage()`：在 `session.idle` 与 `session.execution.(succeeded|failed|interrupted)` 时拉一次 `message.list`，只按 id 合并用量字段（不动正文，避免刚流出来的内容闪一下），失败静默。

### 修复：文件路径可点、图片/二进制打开、会话行忙碌态、标签页 More、Revert 回填

按上游 readme 逐条核对后修掉的 5 处缺陷（见 `FEATURE-GAP.md` 第三节）：

- **正文里的文件路径可点**：行内代码命中上游那条路径正则（`webview.pretty.js` L28405 `GI`）时渲染成 `.file-link`，点击按 `路径:行:列` 交给宿主 `openFile` 打开并定位（对齐上游 `iu`）。链接（`[x](file:///…)`）也会被还原成磁盘路径打开，不再被 `preventDefault` 之后什么也不做。
  - 一处故意收紧：上游会把 `/hello` 这种斜杠命令也当成绝对路径，这里要求 `/` 之后还有 `/` 或 `.` 才算路径，避免把斜杠命令染成链接。
- **图片/二进制文件能打开**：宿主 `openFile` 按扩展名分流——图片走 `vscode.open`（内置预览），压缩包/音视频/字体等走 `revealInExplorer`，其余按文本打开；`openTextDocument` 抛错时也退化成 reveal，不再把异常丢回前端。
- **会话列表的忙碌转圈**：`SessionList` 的 `busy` 判定里有个 `session.outcome === undefined && false` 的死条件，去掉后只按 `time.busy && !time.idle` 判断。
- **编辑器标签页的 More 菜单**：补上 **Move to side panel**（宿主新增 `moveToSidebar` 通道，转调 `opencode.moveToSidebar`），侧边栏那边则补 **Open in new tab**。
- **Revert to here 之后 prompt 回到输入框**：`revertTo()` 除了 `session.revert.stage`，还会把被回退那条用户消息的正文填回 composer（对齐上游 Undo 语义），改完直接再发即可。

### 新增：子会话（subagent）卡片与运行中托盘

按上游截图对齐 subagent 调用的两种入口（原位打开 / 新标签页打开）和结束态卡片：

- **新组件 `webview/src/components/SubagentCard.tsx`**（对齐上游 `KS` / `z2` / `_T`）：
  - `subagent` / `task` 两种工具名都走这张卡，不再落到通用工具卡（原来会把 2.4 KB 的 prompt 当 Input JSON 铺开）。
  - 头部：折叠箭头 + `agent` 胶囊（用服务端 `color` 上色）+ 描述（截断 110 字）+ `N tool calls` 徽章 + **→ Open**（原位打开子会话）+ **⧉**（新标签页打开，tooltip “Open the subagent session in a new tab”）+ 状态位（运行中转圈 / 完成绿勾 / 失败红叉）。
  - 运行中再显示一行活动：`codicon` + 当前动作（`Thinking…` / `Running <tool>…` / `Writing…`）+ `· N tool calls`，并每秒走一次已运行时长。
  - 展开后是 `Prompt`（`<details>` 折叠，正文按 Markdown 渲染）+ 子会话输出；还在跑且没输出时显示 `Working…`。
  - 子会话 ID 取 `state.metadata.sessionID`（真实服务核实：`state.input` 里没有会话 ID）；工具调用数与当前动作来自对子会话的一次 `message.list`，运行中每 2.5 s 刷新。
- **运行中托盘**（`SubagentTray`，挂在输入区上方）：`˅ 🤖 N subagents running` 折叠头 + 每个运行中的子会话一行（同一套胶囊 / 描述 / 时长 / Open / 新标签按钮），对应上游图 1、图 2。
- **配套数据**：`MessagePart.time` 保留 `time.created`（算时长用）、`AgentInfo.color` 供胶囊上色；会话列表过滤掉 `parentID` 有值的子会话（只能从子会话卡片进入，对齐上游），但 `state.sessions` 仍保留全量，打开后标题/模型可正常显示。

### 修复：输入区的 steer/queue 菜单向下弹、被面板下沿挡住

点 `steer ⌄` 后投递选项（Steer / Queue）向下展开，正好落在 VS Code 面板底部之外，看不到也点不到。原因不是定位思路错了（代码本来就给输入区菜单传了 `up`），而是「向上弹」只写在 `.menu.right.up` 这条复合选择器里，而上一版打出来的 `dist/webview.css` 里这条规则缺失，于是退回 `.menu.right` 的 `top: calc(100% + 4px)`，也就是向下弹。

- `webview/src/styles.css` 补一条独立的 `.menu.up { top: auto; bottom: calc(100% + 6px) }`，`.menu.right.up` 只留 `min-width: 300px`。这样只要传了 `up` 就一定向上弹，不再依赖两个类同时命中。
- 输入区所有菜单（model / agent / delivery / MCP）本来就传了 `up`，一并受益；顶栏 More 菜单仍向下。
- 重新构建并核对：`dist/webview.css` 与新打的 vsix 内都含 `.menu.up`（上一版 vsix 里确实没有，用户遇到的就是这个）。

### 修复：改 opencode 配置后插件不生效（agent / command 等目录不刷新）

- 现象：把 `opencode.json` 里某个 agent 的 `mode` 从 `all` 改成 `subagent` 后，它仍然和 build / plan 一起出现在 agent 切换菜单里，必须重开插件才消失；改 `/` 命令、技能、模型是同一类问题。
- 根因：webview 只在 `boot()` / 重连时调一次 `reloadCatalog()`（`webview/src/actions.ts`）。服务端在配置文件变化后会推 `config.updated` / `agent.updated` / `command.updated` / `skill.updated` / `model.updated` / `provider.updated`，宿主 `chatManager` 也原样转发了这些事件，但 webview 没人处理，目录一直是启动时那份。
- 修法（对齐上游 1.4.3 的 `pz()`，400 ms 去抖）：`applyServerEvent` 收到上述事件后转 `refreshCatalogSoon()` → `reloadCatalog()`，重拉 `agent.list` / `model.list` / `command.list` / `skill.list` 与 `model.default`。这类事件是全局的、不带 sessionID，判断放在「其它会话事件直接 return」之前。
- 配套缺陷：若当前选中的 agent 被删掉或改成 `subagent`（不能再当主 agent），`reloadCatalog()` 会回落到 build（或第一个非 subagent）并同步 `setAgent` 给宿主，避免胶囊上留着一个已失效的名字。
- 验证：真实服务探针 `.tools/probe-config-events-demo.mjs` 改 `demo/opencode.json` 后约 250 ms 收到 `config.updated` / `agent.updated` / `model.updated` / `provider.updated`；预览页按同一事件路径重放，事件前菜单为 Build / Plan / Reviewer，事件后只剩 Build / Plan（`.tools/preview/shots/catalog-before.png`、`catalog-after.png`）。

### 修复：子会话还在跑却显示绿色勾（DONE）

- 现象：subagent 卡片（例如 reviewer 正在「再次审查 test.py」）右下角已经是绿色勾 / DONE，点开子会话却还在输出；运行托盘里也看不到它。
- 根因：服务端的 `subagent` 工具是**派发型**的——工具调用在把子会话拉起来后约 2 s 就变成 `state.status = "completed"`，而子会话真正跑完可能还在几分钟之后（实测那条：工具 1796959396775 完成，子会话 1796959553446 才 idle）。卡片只按工具状态判断「运行中」，于是立刻显示绿勾。上游不只看工具状态，还看一张全局 `running` 表（`session.execution.started` 置位、`session.execution.* end` / `session.idle` 清除），子会话也在这张表里。
- 修法：`webview/src/events.ts` 增加 `applyRunning()` 维护 `state.running`（开关事件与上游一致）；`actions.ts` 的 `applyServerEvent` 在「其它会话事件直接 return」之前先跑它，这样子会话的 execution 事件不会被会话过滤吃掉；`SubagentCard` 的「运行中」= 工具状态 || `running[childID]` || 子会话最后一条消息还没收尾（跳过 `agent-switched` 这类事件消息，遇到 `idle` 或已完成的 assistant 就判定结束，用于面板是在子会话开跑之后才打开的情况）。托盘同样按 `running` 表收集。
- 验证：`.tools/check-running.ts`（esbuild 打包后跑）覆盖 started/idle/failed/重复事件/无 sessionID 等 8 个用例全部通过；预览重放「工具 completed + 子会话未收尾」显示转圈 + `Running read… · 6 tool calls`（`subagent-child-live.png`），子会话真收尾后才变绿勾（`subagent-child-done.png`）；真实会话 `ses_da0dd448…` 渲染仍为绿勾（子会话已 idle，`subagent-live-completed.png`）。

### 修复：主会话只有文字提示、没有等待态

- 现象：让主 agent 把任务派给 reviewer 子 agent 后，主会话里只有一句「已按你的要求重新派发……结果出来我转给你」，页面上看不到任何「还在跑」的提示，用户不知道要不要等。
- 原因：主会话自己的 busy 只跟本会话的 execution 事件走，后台子会话在跑并不会让它变忙；上游的等待态本来只由 subagent 托盘（`N subagents running` + 每行子卡片）承担，而托盘的行是按全局 `running` 表过滤的——上一节把 `running` 表补齐后托盘才有内容。
- 现状：托盘挂在输入区上方（`App.tsx` 的 `SubagentTray`），子会话在跑时显示「1 subagent running」+ 该行转圈、`Running xxx… · N tool calls`；子会话 idle 后托盘自行消失。上一节之前它是空的，所以看起来「什么都没有」。
- 验证：预览 `?view=chat&subagent=done&child=done&childrunning=1`（工具调用已 completed、子会话消息也已收尾，但 `running` 表里还有这条子会话）→ 托盘出现「1 subagent running」、行内与卡片同时转圈（`.tools/preview/shots/subagent-waiting.png`）。

### 修复：点开子会话后没有回到父会话的入口

- 现象：在 subagent 卡片上点 `Open` 进入子会话后，整个面板变成子会话，没有返回原来主任务的方式，只能从会话列表里翻回去。
- 修法（对齐上游 Header 的 `Back to parent session`）：`webview/src/components/Header.tsx` 在当前会话有 `parentID` 时于标题左侧显示 `codicon-arrow-left` 箭头（`title="Back to parent session"`），点击 `selectSession(parentID)` 回到父会话；父会话 ID 来源两处——`session.list` 行里的 `parentID`（`reloadSessions` 顺手收进 `state.parents`）与 `session.get` 兜底（`ensureParent`，用于会话列表里没有的老子会话）。`types.ts` / `store.ts` 增加 `parents` 表，`styles.css` 补 `.header-back`。
- 验证：真实服务 `session.get` 返回顶层 `parentID`（探针 `.tools/probe-session-get.mjs`：子会话 `ses_d9cdf9c8…` → 父 `ses_da0dd448…`，`session.list` 60 行里 9 行带 `parentID`）；预览点箭头后宿主收到 `open session ses_1`（`header-back-click.png`）；真实子会话「再次审查 test.py」顶栏出现箭头（`header-back-live.png`，`focus=found`）。

### 修复：`package.json` 里视图缺 `icon` 的告警

- 现象：在 VS Code 里打开本工程 `package.json`，「问题」面板报 `缺少属性 "icon"`（`contributes.views.opencode[0]`），红叉/黄三角一直挂着。
- 说明：上游 1.4.3 的 `package.json` 同样没写这个字段（对照只读源插件后确认），所以这是上游就带着的告警，不影响运行；既然要清零就补上——`"icon": "media/opencode.svg"`（与活动栏容器同一个图标，该文件本来就在包内）。视图图标同时会出现在视图标题栏左侧。

### 修复：输入区宽度不跟随窗口

- 现象：VS Code 窗口（编辑器面板）拉宽后，消息列铺开了，但底部的输入框仍卡在中间约 860px，两侧留大片空白，看着像「宽度没跟着窗口变」。
- 根因：`.is-panel .dock { padding: 8px max(10px, calc((100% - 860px) / 2)) 12px }` 这条居中定宽规则（早先为了和「居中的消息列」对齐而加）。上游 1.4.3 的 `.composer` 只有 `margin: 6px 10px 10px`，没有任何宽度上限。
- 修法：删掉这条覆盖，`.dock` 恢复全宽（`padding: 8px 10px 10px`），输入区、上下文胶囊、子会话托盘、权限提示都跟消息列一起铺满面板。
- 验证：预览量尺（`?view=app&metrics=1`，把容器左右边界写到页面左上角）——窗口 1470px 时 `.composer` 从 305..1165（w860）变成 10..1460（w1450），消息列 `.messages` 为 12..1458；窗口 870px 时 `.composer` 为 10..860（w850）。截图 `dock-1500-before.png` / `dock-after-1500.png` / `dock-after-900.png`。

### 新增（对齐上游）：输入区的上下文用量 / 花费，子会话顶栏徽章与停止按钮

- **输入区右下角用量指示**（`webview/src/components/ContextMeter.tsx`，对应上游 `uT`）：一圈进度环 + 百分比，右边跟本次会话累计花费；悬停走原生 `title`，三行 `Context: 60k / 200k (30%)` / `Session: 2.2M in · 12k out · 4.6k reasoning` / `Cost: $0.0074`。占比 >65% 转黄、>85% 转红；没有上限模型时显示 token 数；用量与花费都为 0 时整块不渲染。子会话会话行的 `cost` 为 0，所以只显示百分比、tooltip 里也没有 Cost 行（与上游一致）。
  - 数据来源：占比用「最后一条带 tokens 的助手 / 压缩消息」的 `input + cache.read + cache.write + output` 除以当前模型 `limit.context`；`Session` 行与 `Cost` 用会话行的累计 `tokens` / `cost`（`refreshMessageUsage` 已在维护）。
- **子会话（新标签页）顶栏**：标题后加 `subagent` 徽章（上游 Header 的 `.badge`），配合上一版的返回父会话箭头。
- **子会话标签页的强制结束按钮**：`loadMessages()` 不再无条件把 `busy` 写成 false——新标签页打开一个还在跑的子会话时，按「全局 `running` 表 || 会话行 `time.busy > time.idle`」判定（新导出的 `sessionLooksBusy()`），于是输入区立刻出现 `Stop`（`session.interrupt` 打的就是当前会话，子会话也能结束）与 `Working…`。
- 验证：真实服务会话 `ses_da0dd448…` → `30% $0.0074`，tooltip `Context: 60k / 200k (30%) | Session: 2.2M in · 12k out · 4.6k reasoning | Cost: $0.0074`（`context-meter-debug.png`）；真实子会话 `ses_d9cdf9c8…` → 只有 `10%`，tooltip 无 Cost 行（`subagent-meter-live.png`）；预览把当前会话说成子会话并置忙 → 顶栏 `← ● 标题 [subagent] ⟳`、输入区红色 Stop（`subagent-tab-header.png`）。
- **消息区顶部「这一轮是谁问的」悬浮条**（`webview/src/components/PinnedPrompt.tsx`，对应上游 `.pinned-prompt` / `bT`）：一轮里工具调用多的时候，往上翻会分不清眼下这段属于哪次提问。滚动 / 拖动时按「最后一条整体在视口上沿之上的用户消息」把该轮 prompt 冻在消息区右上角，单行省略号；鼠标悬停出原生 tooltip `Expand and jump to prompt`，点击展开全文（`Collapse and jump to prompt`）并平滑滚回那条消息本身。
  - 细节对齐上游：用户那条气泡本体还在视口里时整条淡出（`.off`，`opacity:0` + 上移 6px，且不吃鼠标事件），免得和真气泡重复；贴底时认最后一轮；换轮次自动收起展开态；`attachments` 类没有文本的提问显示 `attachment(s)`（弱化色）。
  - 结构补齐：每条消息外面包一层 `.message-wrap`（用户消息额外 `user-prompt`）、带 `data-msg-id`，作为测量锚点；滚动容器是 `.chat`，悬浮条是 `.content` 内的绝对定位层（`pointer-events:none`，只有胶囊本身可点），因此滚动时不会被带走。
- 验证：真实长会话 `ses_da0dd448…` 滚到中段 → 右上角显示 `@reviewer test.py` + tooltip `Expand and jump to prompt`（`pinned-prompt-live.png`）；预览里 24 张工具卡的一轮滚到 57% → 胶囊出现（`pinned-prompt-7.png`），点一下 → `expanded=1`、`title` 变 `Collapse and jump to prompt`、`scrollTop` 2773（提问气泡正好贴到视口上沿，随即淡出）（`pinned-prompt-click.png`）。

### 未落地（如实说明）

- **Automations 的 `Run now` 跳转会话**：当前只调用 `experimental.automation.run` 并刷新列表，没有像上游那样把结果跳进会话视图；`in 5 minutes` 这类延迟写法按原样透传给服务端，没有做本地解析。
- **Make default（Models 页）**：上游会改写 opencode 配置文件，本工程明确不碰用户主目录，按钮点击后只提示未接。
- **Providers 的 OAuth 流程**：只接了 API key（`integration.connect.key`）与 Env 提示，`integration.oauth.*` / `integration.command.*` 代理层已放行但界面未接入。
- **MCP Apps**：`experimental.mcp.app.resource` / `app.call` 与 `mcp_apps` 配置需要 iframe 桥，上游自己也只是预留，本工程同样不暴露。
- **`!` 开头的 shell 命令**：输入区欢迎页的快捷键提示里写了「`!` Run a shell command」，但 composer 还没接这个前缀（字符会当正文发给模型）。本轮按「只修缺陷」原则没有动，属已知未对齐项。
- **readme 里其余未对齐项**（Find in session、Retry/Regenerate、上下文用量表、`/undo` `/redo`、Question 表单、会话列表分组与服务端搜索、模型 variant 两步选择、工具卡内联 diff / todo、代码块 Insert at cursor）见 `FEATURE-GAP.md` 第二节，均为补功能而非缺陷。
- **子会话的 `Awaiting` 权限徽章**：上游在子会话等待权限时于托盘行与卡片头部显示 `Awaiting` 按钮（点进去处理权限）。本工程的权限请求走父会话的 `permission` 事件流，本轮没有为子会话单独汇总，先不做。
- **子会话卡片的「点描述跳回该调用」**：上游点托盘里的描述会滚到对话中对应的工具调用；本工程的托盘行改成展开/收起卡片内容，没做跨面板滚动定位。

### 验证

- `npx tsc -p . --noEmit` / `npx tsc -p webview --noEmit`：0 error
- `node esbuild.mjs`：`dist/extension.js` 201 KB、`dist/webview.js` 1.9 MB、`dist/webview.css` 62 KB
- `node .tools/smoke.cjs`：`activate()` / `deactivate()` 通过，42/41 条命令注册，视图 `opencode.chat` 注册成功
- `node .tools/probe-mcp-ws.mjs`：不带认证握手失败，带 Basic 头 `OPEN (101)`
- `node .tools/probe-mentions.mjs`：`command.list` 4 条、`skill.list` 3 条、`agent.list` 7 条、`file.find({query:"."})` 30 条（含目录）
- `node .tools/probe-agents.mjs "D:\opencode\work\demo"`：`build` / `plan` 均带 `opencode/deepseek-v4.1-flash-free`、`opencode/subq-savant-1.4-free`
- `node .tools/probe-message.mjs "D:\opencode\work\demo"`：助手消息含 `tokens.input/output/cache`、`cost`、`finish`、`time.completed`
- 预览 `?view=app&stream=1`：流式过程中与结束时探针 `gap=0`（贴底跟随）
- `node .tools/probe-create.mjs` / `probe-prompt.mjs`：新建会话只带 `agent: "build"` 时，真实回复用的就是 `opencode/deepseek-v4.1-flash-free`，`switchAgent` 本身不改 model
- `node .tools/probe-rename.mjs`：`session.update({sessionID,title})` 改完 `session.get` / `session.list` 都返回新标题
- 预览（live 桥 + 真实会话）`?view=app&live=1&session=…&type=/rename e2e-rename-ok&press=Enter`：会话标题真的变成 `e2e-rename-ok`；`&type=@review&press=Enter` 插入的是 `@reviewer`（单个 `@`），输入区 agent 仍是 Build
- 预览（live 桥 + `demo` 目录）`?view=app&live=1&agent=reviewer` 与 `?press=Tab,Tab` 切到 `reviewer`：胶囊显示服务端默认模型 `deepseek-flash`（不再是 Plan 的 `SubQ Savant 1.4 Free`）
- 预览 `?view=app&stream=1&hover=1`：流式结束并派发 `session.idle` 后，底部出现 `deepseek-v4.1-flash-free · build · 106k in / 19 out · $0.0002 · 4.3s` 与复制按钮（用量来自 `message.list` 合并）
- 预览 `?view=chat`：`webview/src/actions.ts:512`、`src/ui/chatManager.ts` 被渲染成蓝色可点的 `.file-link`，`/hello` 仍是普通行内代码
- 预览 `?view=chat&click=.file-link`：点击记录到 `host={"method":"openFile","args":{"path":"webview/src/actions.ts","line":512}}`（行号解析与上游 `iu` 一致）
- 预览 `?view=app&click=…[title="More"]`：编辑器标签页菜单里出现 **Move to side panel**
- 预览 `?view=chat&subagent=done`：subagent 卡片呈完成态——`reviewer` 胶囊、描述、`6 tool calls`、`→ Open`、`⧉`、绿勾，展开有 `Prompt` 与输出
- 预览 `?view=chat&subagent=run`：上方托盘 `1 subagent running`，行内 `reviewer` + 描述 + `6 tool calls` + `1m 46s` + 当前动作 `Running read… · 6 tool calls`
- 预览 `?view=chat&subagent=done&click=.subagent-card .link-btn`：点击 Open 后记录 `host={"method":"log","args":{"message":"open session ses_child1"}}`（即 webview 内 `selectSession` 切到子会话）
- 预览 `?view=chat&subagent=done&click=.subagent-card .icon-button.tiny`：点击 ⧉ 后记录 `host={"method":"openInTab","args":{"sessionID":"ses_child1"}}`
- 预览 `?view=app&busy=1&click=.composer-right .pill.subtle`：回合进行中点 `steer ⌄`，菜单向上展开，`Steer / Inject into the running turn`、`Queue / Wait for this turn to finish` 两项都在输入区上方完整可见
- 解包 `opencode-vscode-1.4.3.vsix` 核对 `extension/dist/webview.css`：`has .menu.up: True`、`has .subagent-card: True`（上一版包里前者为 False）
- 预览（live 桥 + 真实会话 `ses_db1f5f965ffeqiqNNy2PZV87d3`）`?view=app&live=1&session=…&focus=.subagent-card`：真实那条 subagent 调用渲染为 `reviewer` 胶囊 + `Review hello.js plugin` + `6 tool calls` + `→ Open` + `⧉` + 绿勾（子会话 ID 取自 `state.metadata.sessionID`）

## 1.4.2

首个重建版本：宿主端（连接状态机、RPC 代理、PTY、diff、IDE MCP 桥、命令与视图）+ 前端（React store、事件归约、聊天/会话/设置面板）。详见 `docs/ARCHITECTURE.zh-CN.md`（英文：`docs/ARCHITECTURE.md`）。
