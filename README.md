# VSCode Opencode (rebuild)

English | [简体中文](README.zh-CN.md)

A **reverse-engineered rebuild** of [`vyomeshupadhyay.vscode-opencode`](https://marketplace.visualstudio.com/items?itemName=vyomeshupadhyay.vscode-opencode): the original extension ships only a minified bundle, so this project restores it into readable, buildable, debuggable TypeScript source. Currently tracking **1.4.3** (`@opencode/client` 2.5.0).

- Host side: TypeScript, compiled to CJS, runs inside the VS Code extension host
- Front end: React 19 + `marked` + `highlight.js` + `DOMPurify`, bundled as an IIFE into the webview
- Back end: talks to a local or remote `opencode` service through `@opencode/client`

Reverse-engineering notes, protocol tables and known gaps live in `docs/ARCHITECTURE.md` (Chinese: `docs/ARCHITECTURE.zh-CN.md`); version history in `CHANGELOG.md`.

**Upstream extension**: <https://marketplace.visualstudio.com/items?itemName=vyomeshupadhyay.vscode-opencode> (author `vyomeshupadhyay`, MIT). All credit for the original design and behaviour goes to the upstream author.

**Why this exists**: I genuinely like what the original extension does — it fits the opencode v2 workflow very well — and I wanted to understand how it is built. So I reverse-engineered the publicly published, MIT-licensed bundle (the minified `dist/`) with the help of AI tools, purely as a study exercise. It is not an attempt to replace or compete with the original extension.

> **Disclaimer — study use only**
>
> This repository exists **only for learning and research**: it is an unofficial, reverse-engineered rebuild of the upstream extension's minified bundle, written to understand how such an extension is put together. It is **not affiliated with, authorised by, or endorsed by** the upstream author, and it is not an official release of the extension.
>
> For anything about the extension itself — feature requests, bug reports, usage questions, publishing or support — please contact the **upstream author** instead of this repository: <https://marketplace.visualstudio.com/items?itemName=vyomeshupadhyay.vscode-opencode>.
>
> If the upstream author considers this repository inappropriate, please open an issue and it will be taken down on request.

> **免责声明 —— 仅供学习使用**
>
> 本仓库**只用于学习与研究**：它是针对上游插件压缩产物的非官方逆向重建，目的是搞清楚这类插件是怎么实现的。本项目**与原作者无关，也未获其授权或背书**，不属于该插件的官方发布。
>
> 插件本身的功能建议、Bug 反馈、使用与发布相关问题，请一律提交给**原作者**，而不是本仓库：<https://marketplace.visualstudio.com/items?itemName=vyomeshupadhyay.vscode-opencode>。
>
> 若原作者认为本仓库不妥，请提 issue，收到后会立即下架处理。

---

## Requirements

| Dependency | Notes |
| --- | --- |
| Node.js ≥ 18 | Build only (developed on Node 22) |
| VS Code ≥ 1.95 | `engines.vscode` floor, same as upstream |
| OpenCode CLI | The extension is not an AI by itself, it is a client. In `auto` / `standalone` mode it looks for `opencode` on `PATH`, or you can point `opencode.binaryPath` at it |

If you only use `opencode.server.mode = "url"` against an already running service, the CLI is not needed at all.

## Build

```powershell
npm install
node esbuild.mjs              # dev build (with sourcemaps)
node esbuild.mjs --watch      # incremental watch
node esbuild.mjs --production # minified, for publishing
```

Outputs:

```
dist/extension.js     host bundle (external: vscode)
dist/webview.js       webview bundle
dist/webview.css      webview styles (includes the codicon font)
dist/codicon-*.ttf    font, copied from @vscode/codicons at build time
```

## Type checking and self test

```powershell
npx tsc -p . --noEmit            # host side
npx tsc -p webview --noEmit      # webview side
node .tools/smoke.cjs            # headless smoke: runs activate() against a vscode stub
```

The smoke script does not start VS Code; it only proves that the bundle can be `require`d, that the wiring does not throw, and that every command and view gets registered. It waits 1.2 s after `activate()` so the first failed-connection async path can settle instead of producing a false pass.

## Debugging

Open this folder in VS Code and press `F5` (`Run Extension`). `.vscode/launch.json` already sets `preLaunchTask: build`, so the extension is built before the Extension Development Host starts.

For the front end: `Ctrl+Shift+P` → `Developer: Open Webview Developer Tools`.

## Packaging

```powershell
node esbuild.mjs --production
npx vsce package --no-dependencies --allow-missing-repository
```

`--no-dependencies` is required: every runtime dependency is already bundled by esbuild, so `node_modules` does not need to ship.

## Layout

```
.
├─ src/                        host side (Node / VS Code API)
│  ├─ extension.ts             activate / deactivate, wires every component
│  ├─ protocol.ts              host ↔ webview message types
│  ├─ core/
│  │  ├─ logger.ts             OutputChannel + ring buffer
│  │  ├─ config.ts             config reads (globalValue / default only)
│  │  ├─ workspace.ts          active folder in multi-root workspaces
│  │  ├─ autoApprove.ts        auto-approve registry
│  │  ├─ lastChoice.ts         per-folder memory of model / agent / MCP
│  │  └─ eventStream.ts        event stream + watchdog + backoff reconnect
│  ├─ opencode/
│  │  ├─ binary.ts             CLI discovery
│  │  ├─ service.ts            service.json discovery / probing / start & stop
│  │  ├─ connection.ts         connection state machine (4 modes)
│  │  └─ rpc.ts                SDK whitelist proxy for the webview (regex allow/deny lists + secret masking)
│  └─ ui/
│     ├─ chatManager.ts        webview controller + host method dispatch
│     ├─ commands.ts           all command registrations
│     ├─ diff.ts               virtual document diffs
│     ├─ terminals.ts          PTY / TUI / shell
│     ├─ mcpBridge.ts          IDE capability MCP server (9 tools)
│     ├─ editorContext.ts      selection / file / diagnostics context
│     ├─ automation.ts         auto approve, completion notices, auto open diff
│     ├─ statusBar.ts          status bar item
│     ├─ webviewHtml.ts        CSP + resource URIs
│     └─ diagnostics.ts        diagnostics report
├─ webview/src/                front end (React)
│  ├─ main.tsx                 mount
│  ├─ store.ts                 external store + useStore(selector)
│  ├─ events.ts                server event reducer
│  ├─ actions.ts               user actions (send, settings, session ops…)
│  ├─ host.ts                  RPC wrappers (call / api / host)
│  ├─ types.ts                 webview types
│  ├─ styles.css               all styles (only var(--vscode-*) variables)
│  └─ components/              App/Header/Composer/Message/ToolCard/ContextPane/…
├─ media/                      icon.png / opencode.svg
├─ docs/ARCHITECTURE.md        reverse-engineering report (English)
├─ docs/ARCHITECTURE.zh-CN.md  reverse-engineering report (Chinese)
├─ CHANGELOG.md                1.4.2 → 1.4.3 change log
├─ analysis/raw/               formatted original bundles (gitignored)
├─ .tools/                     prettier and smoke scripts (gitignored)
├─ esbuild.mjs                 build script (host + webview + static assets)
├─ tsconfig.json               host TS config
└─ webview/tsconfig.json       webview TS config
```

## Feature map

| Feature | Where |
| --- | --- |
| Sidebar chat view + any number of tab panels | `chatManager.ts` / `commands.ts` |
| Sessions: new / switch / rename / delete / archive / fork / export & import | `commands.ts` + `actions.ts` |
| Streaming text and reasoning, tool call cards | `events.ts` + `Message.tsx` / `ToolCard.tsx` |
| Permission requests (once / always / reject) and auto approve | `PermissionPrompt.tsx` + `automation.ts` |
| Diff virtual documents (single file / whole session) | `diff.ts` |
| Terminals: PTY attach / TUI / shell | `terminals.ts` |
| IDE capabilities exposed back to the agent (9 MCP tools) | `mcpBridge.ts` |
| Model / agent / slash command switching | `Composer.tsx` + `actions.ts` |
| `@` mention menu: skills / agents / files, skill chips and mention arguments (1.4.3) | `Composer.tsx` + `actions.ts` |
| Context usage page: window meter, cache, media, per-bucket split, raw prompt (1.4.3) | `ContextPane.tsx` |
| MCP server status, connect, resource templates (including mimeType) | `SettingsPanel.tsx` |
| Diagnostics report | `diagnostics.ts` |

## Known limitations

- The MCP bridge does not send an `Authorization` header (Node's built-in `WebSocket` cannot take custom headers), so the IDE tools are unusable behind basic auth.
- `applyPatch()` is a simplified implementation that only covers the common unified diff hunks.
- The event reducer keeps a few branches for events the server no longer emits (for example `session.renamed`); they are compatibility dead code and do not affect behaviour.

The full list is in section 6 of `docs/ARCHITECTURE.md`.

## License and provenance

The original extension is published by `vyomeshupadhyay` under the MIT license and is available on the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=vyomeshupadhyay.vscode-opencode). This rebuild follows the same MIT license (see `LICENSE.txt`): the upstream copyright notice is kept verbatim and the rebuild's own modifications are credited underneath it. It is meant for study and personal use; please do not use it to bypass the original author's distribution channel.

The disclaimer above states the project's purpose; it does not add restrictions on top of MIT. Third-party components bundled into `dist/` (React, `marked`, `highlight.js`, `DOMPurify`, `@vscode/codicons`, `@opencode/client`) keep their own licenses, listed with full texts in `THIRD-PARTY-NOTICES.md`.
