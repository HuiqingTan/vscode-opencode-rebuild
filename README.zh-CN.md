# VSCode Opencode（重建版）

[English](README.md) | 简体中文

对 [`vyomeshupadhyay.vscode-opencode`](https://marketplace.visualstudio.com/items?itemName=vyomeshupadhyay.vscode-opencode) 的**逆向重建工程**：把原先只有压缩 bundle 的插件还原成可直接阅读、可构建、可调试的 TypeScript 源码。当前对齐 **1.4.3**（`@opencode/client` 2.5.0）。

- 宿主端：TypeScript，编译成 CJS，跑在 VS Code 扩展主机里
- 前端：React 19 + `marked` + `highlight.js` + `DOMPurify`，打成 IIFE 塞进 webview
- 后端：通过 `@opencode/client` 连接本地或远端的 `opencode` 服务

逆向细节、协议表和差异说明见 `docs/ARCHITECTURE.zh-CN.md`（英文版：`docs/ARCHITECTURE.md`），版本变化见 `CHANGELOG.md`。

**原插件地址**：<https://marketplace.visualstudio.com/items?itemName=vyomeshupadhyay.vscode-opencode>（作者 `vyomeshupadhyay`，MIT）。原始设计与交互全部归原作者所有。

**缘起**：我很欣赏原插件展示出来的功能，它和 opencode v2 的工作流非常契合；为了弄清它是怎么实现的，我借助 AI 工具对公开发布的、采用 MIT 许可的 bundle（压缩后的 `dist/`）做了逆向重建，纯粹是学习。没有替代或竞争原插件的意思。

> **免责声明 —— 仅供学习使用**
>
> 本仓库**只用于学习与研究**：它是针对上游插件压缩产物的非官方逆向重建，目的是搞清楚这类插件是怎么实现的。本项目**与原作者无关，也未获其授权或背书**，不属于该插件的官方发布。
>
> 插件本身的功能建议、Bug 反馈、使用与发布相关问题，请一律提交给**原作者**，而不是本仓库：<https://marketplace.visualstudio.com/items?itemName=vyomeshupadhyay.vscode-opencode>。
>
> 若原作者认为本仓库不妥，请提 issue，收到后会立即下架处理。

---

## 需要什么

| 依赖 | 说明 |
| --- | --- |
| Node.js ≥ 18 | 构建用（开发机实测 Node 22） |
| VS Code ≥ 1.95 | `engines.vscode` 下限，与上游一致 |
| OpenCode CLI | 插件本身不是 AI，它只是客户端。`auto` / `standalone` 模式下会在 PATH 里找 `opencode`，也可以显式配置 `opencode.binaryPath` |

如果只用 `opencode.server.mode = "url"` 连一个已经跑起来的服务，可以完全不装 CLI。

## 构建

```powershell
npm install
node esbuild.mjs              # 开发构建（带 sourcemap）
node esbuild.mjs --watch      # 增量监听
node esbuild.mjs --production # 压缩，用于发布
```

产物：

```
dist/extension.js     宿主端 bundle（external: vscode）
dist/webview.js       前端 bundle
dist/webview.css      前端样式（含 codicon 字体）
dist/codicon-*.ttf    字体，构建时从 @vscode/codicons 复制
```

## 类型检查与自测

```powershell
npx tsc -p . --noEmit            # 宿主端
npx tsc -p webview --noEmit      # 前端
node .tools/smoke.cjs            # 无 UI 冒烟：用 vscode 桩跑 activate()
```

冒烟脚本不启动 VS Code，只验证「能不能 require、装配链会不会炸、命令和视图是否都注册上」。它会在 `activate()` 后等 1.2 s，让首次连接失败的异步流程跑完，避免误判为通过。

## 调试

在 VS Code 里打开本目录，按 `F5`（`Run Extension`）。`.vscode/launch.json` 已配好 `preLaunchTask: build`，会自动先构建再启动扩展开发宿主。

前端调试：`Ctrl+Shift+P` → `Developer: Open Webview Developer Tools`。

## 打包

```powershell
node esbuild.mjs --production
npx vsce package --no-dependencies --allow-missing-repository
```

`--no-dependencies` 是必须的：所有运行期依赖都已经被 esbuild 打进 bundle，`node_modules` 不需要随包发布。

## 目录结构

```
.
├─ src/                        宿主端（Node / VS Code API）
│  ├─ extension.ts             activate / deactivate，装配所有组件
│  ├─ protocol.ts              host ↔ webview 的消息类型定义
│  ├─ core/
│  │  ├─ logger.ts             OutputChannel + 环形日志缓冲
│  │  ├─ config.ts             读配置（只取 globalValue / default）
│  │  ├─ workspace.ts          多根工作区的活动目录
│  │  ├─ autoApprove.ts        自动批准登记表
│  │  ├─ lastChoice.ts         每目录记忆模型/agent/MCP
│  │  └─ eventStream.ts        事件流 + 看门狗 + 退避重连
│  ├─ opencode/
│  │  ├─ binary.ts             CLI 定位
│  │  ├─ service.ts            service.json 发现 / 探测 / 启停
│  │  ├─ connection.ts         连接状态机（4 种模式）
│  │  └─ rpc.ts                webview 的 SDK 白名单代理（正则允许/拒绝清单 + 密钥打码）
│  └─ ui/
│     ├─ chatManager.ts        webview 控制器 + host 方法分发
│     ├─ commands.ts           全部命令注册
│     ├─ diff.ts               虚拟文档 diff
│     ├─ terminals.ts          PTY / TUI / shell
│     ├─ mcpBridge.ts          IDE 能力 MCP server（9 个工具）
│     ├─ editorContext.ts      选区 / 文件 / 诊断上下文
│     ├─ automation.ts         自动批准、完成通知、自动开 diff
│     ├─ statusBar.ts          状态栏
│     ├─ webviewHtml.ts        CSP + 资源 URI
│     └─ diagnostics.ts        诊断报告
├─ webview/src/                前端（React）
│  ├─ main.tsx                 挂载
│  ├─ store.ts                 外部 store + useStore(selector)
│  ├─ events.ts                服务端事件归约器
│  ├─ actions.ts               用户动作（发消息、改设置、会话操作…）
│  ├─ host.ts                  RPC 封装（call / api / host）
│  ├─ types.ts                 前端类型
│  ├─ styles.css               全部样式（纯 var(--vscode-*) 变量）
│  └─ components/              App/Header/Composer/Message/ToolCard/ContextPane/…
├─ media/                      icon.png / opencode.svg
├─ docs/ARCHITECTURE.md        逆向分析报告（英文）
├─ docs/ARCHITECTURE.zh-CN.md  逆向分析报告（中文）
├─ CHANGELOG.md                1.4.2 → 1.4.3 的改动记录
├─ analysis/raw/               格式化后的原始 bundle（gitignore）
├─ .tools/                     prettier 与冒烟脚本（gitignore）
├─ esbuild.mjs                 构建脚本（host + webview + 静态资源）
├─ tsconfig.json               宿主端 TS 配置
└─ webview/tsconfig.json       前端 TS 配置
```

## 功能对照

| 功能 | 实现位置 |
| --- | --- |
| 侧边栏聊天视图 + 任意多个 tab 面板 | `chatManager.ts` / `commands.ts` |
| 会话：新建/切换/重命名/删除/归档/fork/导出导入 | `commands.ts` + `actions.ts` |
| 流式文本与推理、工具调用卡片 | `events.ts` + `Message.tsx` / `ToolCard.tsx` |
| 权限请求（once / always / reject）与自动批准 | `PermissionPrompt.tsx` + `automation.ts` |
| diff 虚拟文档（单文件 / 整会话） | `diff.ts` |
| 终端：PTY attach / TUI / shell | `terminals.ts` |
| IDE 能力反哺给 agent（9 个 MCP 工具） | `mcpBridge.ts` |
| 模型 / agent / 斜杠命令切换 | `Composer.tsx` + `actions.ts` |
| `@` 引用菜单：技能 / agent / 文件，技能胶囊与 mention 传参（1.4.3） | `Composer.tsx` + `actions.ts` |
| 上下文占用页：窗口仪表、缓存、媒体、按桶拆分、raw prompt（1.4.3） | `ContextPane.tsx` |
| MCP 服务器状态查看与连接、资源模板（含 mimeType） | `SettingsPanel.tsx` |
| 诊断报告 | `diagnostics.ts` |

## 已知限制

- MCP 桥目前不带 `Authorization` 头（Node 内置 `WebSocket` 不支持自定义 header），basic auth 场景下 IDE 工具不可用。
- `applyPatch()` 是简化实现，只覆盖 unified diff 的常见 hunk。
- 事件归约里保留了几个服务端已不再派发的历史事件分支（如 `session.renamed`），属于兼容性冗余，不影响运行。

完整清单见 `docs/ARCHITECTURE.zh-CN.md` 第 6 节。

## 许可与来源

原始插件由 `vyomeshupadhyay` 以 MIT 许可发布，地址 <https://marketplace.visualstudio.com/items?itemName=vyomeshupadhyay.vscode-opencode>。本工程是其逆向重建版本，同样遵循 MIT（见 `LICENSE.txt`）：上游版权声明原样保留，重建方的修改在声明下方另行署名。仅用于学习与自用，请勿用于规避原作者的分发渠道。

上面的免责声明只说明用途，不在 MIT 之外附加任何限制。打进 `dist/` 的第三方组件（React、`marked`、`highlight.js`、`DOMPurify`、`@vscode/codicons`、`@opencode/client`）各自保留自己的许可，清单与全文见 `THIRD-PARTY-NOTICES.md`。
