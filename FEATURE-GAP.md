# 与上游 vscode-opencode 1.4.3 的功能对照

对照基准：Marketplace 页面（等同源插件 `readme.md`，140 行）+ 反编译产物 `analysis/raw/1.4.3/webview.pretty.js` 里的文案校验（`Find in session` / `Regenerate` / `This week` / `Earlier` / `Insert at cursor` / `Open in new file` / `Load more` 均确实存在于 1.4.3）。

只统计**用户可感知**的差异；纯内部实现（SDK 版本、RPC 通道）已在前几轮对齐，不重复。

---

## 一、已对齐（本轮抽检通过）

| 上游功能 | 当前实现 |
| --- | --- |
| 流式文本 / 推理 / 工具调用，推理默认折叠 | `Message.tsx` `Reasoning` / `events.ts` 归约 |
| `@` 提及文件、目录、subagent、当前选区（fuzzy） | `Composer.tsx` mention 菜单 + `file.find` |
| `/` 服务端命令 + skills + 内置命令；同名以服务端为准 | `slashItems` |
| 附件：粘贴 / 拖拽 / 回形针 / 图片按钮、活动编辑器 chip | `attachFile` / `attachImage` / `context-chip` |
| agent、model 胶囊；`Tab` 循环 primary agent | `Composer.tsx` `cycleAgent` |
| MCP 按钮：实时状态、Start/Stop、数量徽章、Manage in settings | `Composer.tsx` mcp popup |
| 忙碌时 steer / queue、Esc 停止 | `delivery` 胶囊 + `/interrupt` |
| 侧栏 ↔ 编辑器 tab（Open in new tab / 一次只在一个 surface） | `openInTab` / `closePanel` |
| 权限请求内联：Allow once / Always allow / Reject | `PermissionPrompt.tsx` |
| 会话：搜索、重命名、归档、删除、fork、导入导出、Alt+↓/↑ 切换 | `SessionList.tsx` + `commands.ts` |
| `/compact`、`/fork`、`/rename`、`/export`、`/sessions` 等内置命令 | `Composer.tsx` `builtinCommands` |
| Settings：图标 rail + 搜索过滤、14 页（General/Providers/Models/MCP/Agents/Skills/Commands/Permissions/Worktrees/Automations/Processes/Usage/Context/Jobs） | `SettingsPanel.tsx` |
| 连接四模式 auto/service/standalone/url、URL 模式密码进 secret storage | `connection.ts` / `service.ts` |
| 16 项配置项（含 `statusBar.enabled`、`diff.autoOpen`、`notifications.onComplete`） | `package.json` + `statusBar.ts` / `automation.ts` |
| 快捷键表（Ctrl+Alt+O/N/K、Ctrl+Alt+Backspace、Alt+↓/↑） | `package.json` keybindings |
| Show Logs / Show Diagnostics | `logger.ts` / `diagnostics.ts` |
| IDE MCP 桥 9 个工具 | `mcpBridge.ts` L186–324 |
| diff 编辑器（右侧真实文件）、Review session changes、Working tree changes | `diff.ts` |
| 命令 42 条、视图 `opencode.chat` | `smoke.cjs` 通过 |

---

## 二、未对齐清单

### 2.1 聊天交互层（最容易被感知）

| # | 上游行为 | 当前 | 位置 |
| --- | --- | --- | --- |
| A1 | 失败（error）或截断（`finish=length`）的回复下方有 **Retry / Regenerate**，重发产出该回复的 prompt 并先丢掉坏回复 | 只在 footer 打一行 `truncated (max tokens)`，没有按钮；`message.error` 只有红字 | `Message.tsx` L65、L229 |
| A2 | 头部 🔍 **Find in session**：搜已加载消息，`n / total`、跳到匹配、短暂高亮，Enter/↑/↓ 切换 | 完全没有 | `Header.tsx` L44–55 |
| A3 | 输入区显示**上下文窗口占用**与会话累计成本，点开有 token 分类明细 | ~~完全没有~~ **部分对齐（2026-12-11）**：输入区右下角已有圆环 + 百分比 + 会话花费，悬停原生 tooltip 三行 `Context / Session / Cost`（子会话没有 cost 时只剩百分比）。**仍缺**：点开的分项弹层（token 分类明细现在去 Settings → Context 看） | `ContextMeter.tsx`、`Composer.tsx` |
| A4 | 滚动长会话时，消息区右上角冻结「当前这段属于哪一轮用户提问」的胶囊，悬停 `Expand and jump to prompt`，点击展开并跳回该 prompt | **已对齐（2026-12-11）**：`.pinned-prompt` + `PinnedPrompt.tsx`，用户气泡本体还在视口时自动淡出，贴底认最后一轮，换轮次自动收起 | `PinnedPrompt.tsx`、`App.tsx` |
| A5 | `/undo`（回退并**把 prompt 放回输入框**）、`/redo` | 只有消息 hover 的 “Revert to here” → `session.revert.stage`，只 toast 一句、不回填输入框；没有 `/undo` `/redo` 命令 | `actions.ts` L512、`Message.tsx` L181 |
| A6 | Question 表单：单选/多选/自由文本/数字/布尔/条件字段；回答后工具卡回显所选，不露原始 JSON | `question` 工具走通用 ToolCard，直接显示输入 JSON，无法作答 | `ToolCard.tsx` L52–97、`events.ts` 无 `question.*` |
| A7 | 以 `!` 开头的消息直接跑 shell 命令 | 没有 `!` 前缀处理 | `Composer.tsx` `submit` L317、`actions.ts` `send` L406 |
| A9 | 输入框 `↑`/`↓`（在首行/末行）调出历史 prompt | 无历史栈，↑/↓ 只服务 `/` `@` 菜单 | `Composer.tsx` L238 |

### 2.2 富文本、代码块、工具卡

| # | 上游行为 | 当前 | 位置 |
| --- | --- | --- | --- |
| A8 | 代码块三个按钮：Copy / **Insert at cursor** / **Open in new file** | 只有 Copy | `Markdown.tsx` L30 |
| A10a | 文件编辑类工具**内联 diff** | 只有 patch part 的 `+n −n` chip，点开走 diff 编辑器；edit/write 工具只有 JSON input | `ToolCard.tsx` |
| A10b | todo 列表工具渲染成清单 | 通用卡片 + JSON | `ToolCard.tsx` L15–32 |
| A10c | subagent task 卡可点进子会话，子会话有**返回父会话**按钮 | ~~无入口~~ **已对齐（2026-12-11）**：`SubagentCard` 有 agent 胶囊 / 描述 / `N tool calls` / `→ Open`（原位切到子会话）/ `⧉`（新标签页）/ 完成绿勾 / Prompt 折叠；运行中另有 `N subagents running` 托盘。**仍缺**：子会话等权限时的 `Awaiting` 徽章（子会话视图的「返回父会话」箭头已补，2026-12-11） | `SubagentCard.tsx`、`App.tsx`、`Header.tsx` |
| A10d | 工具输出 / 命令 / diff 上都有 Copy | 只有 Input 有 Copy，Output 没有 | `ToolCard.tsx` L68、L76–85 |
| A10e | 运行中的 shell 工具可 **Follow**，把输出流到终端 | 宿主侧有 shell 跟随能力（`terminals.ts` L21/L227），但工具卡上没有入口 | `terminals.ts` / `ToolCard.tsx` |
| A12 | 正文里的文件路径可点；图片链接开内置预览，其它二进制 reveal 到资源管理器 | Markdown 只处理 `http(s)`，`file:`/相对路径被 `preventDefault` 后什么都不做；`openFile` 一律 `openTextDocument`（图片会抛错） | `Markdown.tsx` L64–72、`chatManager.ts` L213 |

### 2.3 会话列表与导航

| # | 上游行为 | 当前 | 位置 |
| --- | --- | --- | --- |
| A4a | 按 **Today / Yesterday / This week / Earlier** 分组 | 平铺列表 | `SessionList.tsx` L37–92 |
| A4b | 行首显示 agent 颜色点、有未发送草稿时显示点 | 无 | 同上 |
| A4c | 搜索 ≥2 字符走**服务端搜索**并带 **Load more** | 只在前端过滤已加载列表 | `SessionList.tsx` L24–28 |
| A4d | 行内还有 open in new tab、fork | 只有 rename/archive/delete | `SessionList.tsx` L78–88 |
| A4e | 列表底部 **Import…** 与 **New session** | 无（导入只有命令面板 `opencode.importSession`） | `SessionList.tsx` L94–97 |
| A4f | 历史按钮弹 **popover** | 切换成整页 sessions 面板 | `Header.tsx` L45–52 |

### 2.4 模型选择

| # | 上游行为 | 当前 |
| --- | --- | --- |
| A11 | 两步选择：先按 provider 分组，再选 variant（reasoning effort）或 default | 单层平铺列表（provider 只作为副标题），`ModelRef.variant` 字段存在但选择时没有第二步 |

---

## 三、明显缺陷（建议修，风险低）

> **2026-12-11 更新：下面 5 条已全部修掉**（详见 `CHANGELOG.md` 同名小节）。保留原始记录便于回溯。

| # | 现象 | 根因 | 位置 |
| --- | --- | --- | --- |
| B1 | 回复里的文件路径点了没反应，`file:` 链接成死链 | 点击处理只认 `^https?:`，其余 `preventDefault()` 后直接 return | `webview/src/components/Markdown.tsx` L64–72 |
| B2 | 点图片/二进制文件报错（webview 静默无感） | `openFile` 一律 `workspace.openTextDocument(uri)`，二进制会抛错；README 要求图片走内置预览、其它 reveal | `src/ui/chatManager.ts` L213 |
| B3 | 会话行的转圈几乎不出现 | `busy` 判定里 `session.outcome === undefined && false` 恒假（死代码），且只看 `time.busy`，服务端只给 `idle` 时间戳时不成立 | `webview/src/components/SessionList.tsx` L41 |
| B4 | 编辑器 tab 里的聊天没有 **Move to side panel** 按钮 | 面板模式 More 菜单只给了 Close tab；`opencode.moveToSidebar` 命令存在但从 UI 不可达 | `webview/src/components/Header.tsx` L99–102 |
| B5 | Revert 后输入框是空的 | `revertTo()` 只 stage + toast，没有把被回退的 prompt 填回 composer（上游 Undo 语义） | `webview/src/actions.ts` L512–518 |

以上 5 条都是「上游有、当前无/错」且改动局部，我倾向于修。其余未对齐项属于「补功能」，不是缺陷。

---

## 四、建议动手顺序（等你点头再动）

1. **B1 + B2**：路径点击接 `openFile` / `revealInExplorer`，`openFile` 按扩展名分流（文本 → 编辑器，图片 → 内置预览，其它 → reveal）。纯增量，不改现有行为。
2. **B3 + B4 + B5**：三处小修，各十几行。
3. **A9 `!` shell、A5 `/undo` `/redo`**：命令层面，能复用现成的 `openShell` 与 `revert.stage`/`revert.clear`。
4. **A3 用量表**：会话 `tokens`/`cost` 已经在 `state` 里（`refreshMessageUsage` 刚打通），只缺 UI。
5. **A1 Retry**：需要「找到产出该回复的 prompt 并重发」，服务端无 retry 接口，得自己回退+重发，稍复杂。
6. **A10 工具卡增强、A4 会话列表、A6 Question 表单、A11 模型两步、A12 富媒体**：工作量偏大，建议按你实际使用频率再决定。

## 五、如实说明

- 本清单基于源码静态核对 + README 文案在反编译产物中的存在性验证，没有逐条在真实 VS Code 里跑一遍（例如 A6 Question 需要模型真的发起 `question` 工具；B2 需要真的点一张图）。
- 上游 changelog（35 KB）里可能还有 README 未列的小改动（例如某些 tooltip 文案），本轮未逐条比对 changelog。
