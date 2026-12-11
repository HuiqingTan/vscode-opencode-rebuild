# Reverse-engineering report: VSCode Opencode v1.4.2

English | [简体中文](ARCHITECTURE.zh-CN.md)

This document records the reverse-engineering of `vyomeshupadhyay.vscode-opencode-1.4.2`, the architecture and protocols recovered from it, and the trade-offs this rebuild makes. Reading it before the code saves a lot of guessing.

---

## 1. Subject and method

Source extension (read-only):

```
D:\scoop\apps\vscode\1.149.0\data\extensions\vyomeshupadhyay.vscode-opencode-1.4.2
├─ package.json          manifest: the full contributes block (commands / menus / configuration / keybindings)
├─ README.md / CHANGELOG.md / LICENSE.txt
├─ media/icon.png        extension icon
├─ media/opencode.svg    activity bar icon
└─ dist/
   ├─ extension.js       135 KB, 63 lines, esbuild-minified (host side)
   ├─ webview.js         716 KB, minified (React front end)
   ├─ webview.css        85 KB
   └─ codicon-FSJRJUGQ.ttf
```

No `src/`, no `node_modules`, no sourcemaps: every bit of logic lives in those two bundles.

Method:

1. **Format**: install `prettier@3.4.2` inside the project only (under `.tools/`, nothing global) and pretty-print both bundles:
   - `analysis/raw/extension.pretty.js` (7,855 lines) ← `dist/extension.js`
   - `analysis/raw/webview.pretty.js` (~45k lines) ← `dist/webview.js`
2. **Identify modules**: minified class names are single letters (`k` / `Ae` / `Me` / `Ve` …). The wiring was recovered from "who constructs whom" plus method names, then semantics were filled in class by class.
3. **Check against the SDK**: `@opencode/client@2.4.5`'s `dist/promise/client.d.ts` and `generated/types.d.ts` are the authoritative signatures. Every `client.xxx.yyy(...)` found in the bundle was verified against them, so no interface is invented.
4. **Enumerate events**: a regex over `webview.pretty.js` collected every `case "session.…"`, producing the event list the reducer was then built from.
5. **Rewrite**: TypeScript rebuilt along the recovered module boundaries (`src/` and `webview/src/` here), with comments at the tricky spots explaining what upstream is doing.

---

## 2. Host architecture

### 2.1 Wiring chain

Upstream's `activate()` constructs components in a fixed order, each one usually a constructor argument of the next:

```
Connection (singleton)
  └─ EventStream            server event stream (WS/SSE + watchdog + backoff)
       └─ ChatView          a single chat view (webview controller)
            └─ ChatViews    the view set: sidebar view + any number of tab panels
                 ├─ StatusBar
                 ├─ Automation      auto approve / notifications / auto diff
                 ├─ McpBridge       MCP server exposing the IDE to OpenCode
                 └─ Terminals       PTY / TUI / shell terminals
```

`deactivate()` only releases what it created and **never stops the shared background service** — `opencode serve` may have been started by the user or be in use by another window.

### 2.2 Module matrix

| File in this project | Upstream responsibility | Key point |
| --- | --- | --- |
| `src/opencode/binary.ts` | Locate the `opencode` executable | setting → PATH → common install paths; Windows also tries `.exe` / `.cmd` |
| `src/opencode/service.ts` | Service discovery and lifecycle | reads `service.json`, probes `/api/info`, compares versions, `stop`, standalone spawn |
| `src/opencode/connection.ts` | Connection state machine | 4 modes, credential prompt on 401, lost-link marking, `explain()` for human-readable reasons |
| `src/opencode/rpc.ts` | Whitelisted SDK proxy for the webview | namespace patterns + dangerous verbs blocked + argument injection + response redaction |
| `src/core/eventStream.ts` | Event stream | 60 s idle watchdog, 500 ms → 15 s exponential backoff, two consecutive failures → error |
| `src/core/workspace.ts` | Directory choice in multi-root workspaces | `workspaceState` stores `opencode.activeDirectory` |
| `src/core/lastChoice.ts` | Per-directory model / agent / MCP memory | `globalState` key `opencode.lastChoice`, 50 entries max |
| `src/core/config.ts` | Read settings | `inspect()` takes only `globalValue ?? defaultValue`, so workspace settings cannot hijack it |
| `src/ui/chatManager.ts` | Webview controller + RPC dispatch | message queue, 20 s timeout, flush after `init`, about 30 host methods |
| `src/ui/diff.ts` | Virtual-document diff view | scheme `opencode-diff`; before / after produced by applying the patch backwards / forwards |
| `src/ui/terminals.ts` | PTY / TUI / shell | WS binary frames, control bit in the first byte, `shell.output` polling |
| `src/ui/mcpBridge.ts` | MCP server | long-lived WS, 9 IDE tools, realpath check on every tool argument |
| `src/ui/automation.ts` | Automation policy | auto approve, completion notification, auto-open diff |
| `src/ui/statusBar.ts` | Status bar | connection and busy state, `setContext` drives command enablement |

### 2.3 Service discovery and the connection state machine

`service.json` lives at `$XDG_STATE_HOME/opencode/service.json`, by default `~/.local/state/opencode/service.json`:

```json
{ "id": "...", "version": "0.x.y", "url": "http://127.0.0.1:PORT", "pid": 12345 }
```

Probing `GET {url}/api/info`:

| Result | Meaning | Action |
| --- | --- | --- |
| 200 and the same major version | usable | reuse it |
| 200 but a different major version | incompatible | `stop` then restart as needed |
| 404 | endpoint missing (older build / another service) | treat as incompatible |
| 401 / 403 | credentials required | prompt for username and password |
| any other status / timeout / connection failure | unusable | fall back per mode |

The four modes (`opencode.server.mode`):

- `auto` (default): look for an existing service, otherwise spawn one
- `service`: an existing service is mandatory, otherwise error out
- `standalone`: always spawn `opencode serve --port 0 --hostname 127.0.0.1` and grab `http://127.0.0.1:\d+` from stdout
- `url`: connect to the remote endpoint in `opencode.server.url`

`ensure()` polls for up to 30 s, waiting for `service.json` to appear and the probe to succeed.

### 2.4 Event stream

- `client.event.subscribe({ signal, onActivity })` from the SDK yields an async iterator; the host forwards every event verbatim to all webviews.
- **60 s idle watchdog**: with no activity for 60 s the connection is dropped and rebuilt (half-open sockets otherwise fail silently).
- **Backoff**: starts at 500 ms, doubles to a 15 s ceiling.
- **Two failures in a row** sets state `error`: the status bar turns red and the webview shows a banner.
- High-frequency, information-free events such as `session.updated` and `session.index` are dropped before forwarding (`isDroppedEvent`).

### 2.5 Webview RPC protocol (the core of the security model)

The front end cannot call the SDK directly; it may only send:

```jsonc
{ "type": "call", "id": "c1", "target": "api", "method": "session.list", "args": { } }
```

and the host answers:

```jsonc
{ "type": "result", "id": "c1", "ok": true, "data": … }
{ "type": "result", "id": "c1", "ok": false, "error": "…" }
```

`target: "api"` goes through `callApi()`; the rules live in `src/opencode/rpc.ts` (aligned item by item with upstream 1.4.3, matching `rn` / `an` / `ht` in the bundle):

1. the method name must be a dotted identifier `a.b.c` (`^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)*$`);
2. anything in the **deny list** fails immediately: `server.pair|connect`, `debug.*`, `event.*`, `experimental.persistentPty.(shutdown|handoff)`;
3. the name must match one pattern in the **allow list**, otherwise it is rejected. The list has 33 groups covering agent / command / config / credential / integration / mcp / model / permission / provider / pty / session / shell / skill / vcs / worktree and so on; from `experimental.*` only mcp add/remove/connect, automation, job, session export/import/stats/**contextUsage/contextRaw** and usage.limits are opened;
4. resolve segment by segment over **own properties** (`hasOwnProperty` check), require a function at the end, and bind `this` to the parent object;
5. an `AsyncIterable` return value (event stream, log stream) must never travel over RPC;
6. **response redaction**: when the method starts with `model|provider|config|integration|credential|agent`, fields `apiKey/apikey/api_key/password/secret/token/accessToken/refreshToken/access/refresh` and every value under `headers` become `••••`, capped at depth 12;
7. **argument injection** (added by this project): everything except `message.*` gets `location: { directory }` for free.

`target: "host"` goes to the `chatManager` host methods (see 4.2).

> Note: the host's own commands (rename / delete / archive a session) call the SDK directly and are not bound by the allow list — the list only constrains the untrusted webview.
>
> The 1.4.2-era rebuild used a "namespace allow list" (`ROUTES` + `SAFE_METHODS` + dangerous verbs). After diffing against the 1.4.3 bundle it was replaced with the pattern list above: closer to upstream in meaning, and it incidentally opened `file.find`, `skill.list`, `mcp.resource.catalog` and the two context endpoints.

### 2.6 PTY protocol

The full path behind the terminal panel:

```
client.pty.connect.token({ ptyID, location, "x-opencode-ticket": "1" })
  → returns a ticket
WS: {base}/api/pty/{ptyID}/connect?location[directory]=<dir>&ticket=<ticket>
  → bidirectional stream
```

- Send: plain text (keystrokes / paste), no JSON wrapping.
- Receive: a string or an `ArrayBuffer`. **An `ArrayBuffer` whose first byte is `0` is a control frame and must be skipped**, otherwise stray control characters show up in the terminal.
- Size sync: `client.pty.update({ ptyID, size: { rows, cols } })`, called from the `Pseudoterminal`'s `setDimensions`.
- TUI mode: open another terminal and run `opencode` (attached to the current directory). Shell mode: `client.shell.create` plus polling `shell.output` (every 500 ms, with a 30 minute timeout).

### 2.7 IDE MCP bridge

The direction is **reversed**: the extension is the MCP **server** and dials out to OpenCode:

```
WS: {base}/api/experimental/client-mcp?name=<name>&location[directory]=<dir>
```

Protocol version `2025-11-25`. It implements `initialize` / `ping` / `tools/list` / `tools/call` and exposes 9 tools:

| Tool | Purpose |
| --- | --- |
| `get_diagnostics` | workspace or file diagnostics |
| `get_open_editors` | currently open editors |
| `get_selection` | current selection text and position |
| `open_file` | open a file in the editor (line and column optional) |
| `workspace_symbols` | workspace symbol search |
| `document_symbols` | symbols in one file |
| `go_to_definition` | jump to definition |
| `find_references` | find references |
| `hover` | hover information |

Details worth knowing:

- Sessions are matched through `params._meta["ai.opencode/sessionID"]`, so tool results land in the right session.
- Every file path must still sit inside the current working directory after `realpath`, otherwise it is rejected (the agent must not read or write outside the workspace through the IDE).
- The connection key is the triple `url|name|directory`; any change rebuilds it, and reconnect uses exponential backoff.
- Limitation: Node's built-in `WebSocket` cannot set custom headers, so basic auth sends no `Authorization` header (upstream also only carries credentials in the URL). A comment in the code records this.

### 2.8 Diff view

- Virtual document scheme `opencode-diff`; the URI looks like `opencode-diff:/<before|after>/<file>?<base64url JSON>`.
- `before` is the patch applied backwards, `after` the patch applied forwards; `parsePatch()` only handles the common unified-diff shapes.
- `session.diff` returns `FileDiffInfo[]`: `{ file, patch, additions, deletions, status }` with `status ∈ added|deleted|modified`.
- With several files a QuickPick asks which one, then `vscode.diff` opens it.

### 2.9 Context usage endpoints (new in 1.4.3)

Server 2.5.0 adds two read-only experimental endpoints; the `context` tab is built entirely on them:

```
GET /api/experimental/session/{id}/context/usage?topItems=&includeText=
  → SessionContextUsageInfo
GET /api/experimental/session/{id}/context/raw?includePrompt=
  → SessionContextUsageRawInfo
```

`SessionContextUsageInfo` (from `@opencode/client`'s `generated/types.d.ts`):

| Field | Meaning |
| --- | --- |
| `estimatedTotal` | estimated prompt tokens |
| `window.measured` / `window.limit` | last measured value / model window limit |
| `window.compactionTrigger` / `reserve` | compaction threshold / reserved headroom |
| `window.lastOutput` / `lastReasoning` | output and reasoning tokens of the previous step |
| `cache.last` / `cache.session` / `misses` | input, cacheRead, cacheWrite and miss count |
| `media.count/bytes/dims` | count, size and dimensions of images and other media |
| `prompt.source` | `live` (measured) or `estimated` |
| `buckets[]` | split by `SessionContextUsageBucketID`: `baseline / chat / codemode / cm_catalog / compaction / files / media / notices / reasoning / shell / skills / agents(_global/_local) / mcp` |
| `compacted` / `compactionCount` | whether compaction happened, and how many times |

The front end only requests `contextRaw` when the user opens "Raw prompt", so entering the settings page does not drag a large prompt along. When the server lacks the endpoint (404 / `NotFound` / `UnsupportedContentType`) the tab shows an explanation instead of an error.

---

## 3. Webview architecture

### 3.1 State management

No Redux or Zustand — a hand-written external store:

- `store.ts` keeps one immutable root state; `setState` notifies subscribers;
- `useStore(selector)` subscribes with `useSyncExternalStore` and compares selector results by reference;
- slices: `connection` / `sessions` / `messages` (indexed by sessionID) / `permissions` / `agents` / `models` / `commands` / `mcp` / `composer` (composer text, attachments, current model / agent) / `panel` / `panelTab` / `toasts`.

### 3.2 Event reduction

`events.ts` is one big `switch (event.type)` mapping server events onto state changes. Event families covered:

| Family | Events |
| --- | --- |
| session | `session.created` / `updated` / `deleted` / `archived` / `unarchived` / `renamed` / `moved` / `status` / `idle` / `usage.updated` / `viewed` / `agent.selected` / `model.selected` / `metadata.updated` |
| message | `session.message.created` / `updated` / `content.updated` |
| text | `session.text.started` / `delta` / `ended` |
| reasoning | `session.reasoning.started` / `delta` / `ended` |
| tool | `session.tool.input.started` / `input.delta` / `input.ended` / `called` / `progress` / `success` / `durable` / `failed` |
| execution | `session.execution.started` / `succeeded` / `failed` / `interrupted` |
| compaction | `session.compaction.started` / `ended` / `failed` |
| permission | `permission.asked` / `replied` |
| MCP | `mcp.status.changed` |

Incremental events locate their content block through `(sessionID, assistantMessageID, ordinal)` and then append the `delta`.

### 3.3 Message model

The shape of the server's `message.list` is used as is, with no second model layer:

```ts
// user message
{ id, time, type: "user", text, files: [...], agents?, skills? }
// assistant message
{ id, time, type: "assistant", agent, model,
  content: [ { type: "text", text } | { type: "reasoning", text } |
             { type: "tool", id, name, state } ],
  cost?, tokens?, error? }
// tool state
{ status, input, content, metadata, error, time }
```

Rendering walks `content[]` in order: text through Markdown, reasoning through a collapsible block, tools through `ToolCard`.

### 3.4 Main components

| Component | Responsibility |
| --- | --- |
| `App.tsx` | layout, panel switching (chat / sessions / settings), shortcuts, scroll following |
| `Header.tsx` | title, connection dot, new session / session list / settings entries |
| `Composer.tsx` | auto-growing input, attachment and skill chips, `@` mention menu (skills / agents / files), `/` command completion, model / agent menus, send / stop |
| `Message.tsx` | one message: user bubble / assistant content sequence / errors / tokens and duration |
| `ToolCard.tsx` | tool card: name, one-line summary, status badge, collapsible input and output |
| `Markdown.tsx` | `marked` parsing + `highlight.js` highlighting + `DOMPurify` sanitizing + code block copy |
| `SessionList.tsx` | session list: search, rename, archive, delete, fork |
| `SettingsPanel.tsx` | settings shell: header (back + search), icon rail, 14 page routes, search filtering and tooltips |
| `settings/parts.tsx` | shared settings parts (Section / Field / ToggleRow / PaneHead / ShowMore / Stat / AsyncGate / useAsync / usePaneFilter), one to one with the upstream components of the same name |
| `settings/*Pane.tsx` | the 14 pages; `settings/data.ts` holds fetching plus `compact` / `money` / `relative` formatting |
| `ContextPane.tsx` | context window usage: gauge, cache, media, per-bucket split, raw prompt (new in 1.4.3) |
| `PermissionPrompt.tsx` | permission request: once / always / reject |
| `Toasts.tsx` | lightweight notifications |

### 3.5 `@` mentions and `/` commands (aligned with the TUI since 1.4.3)

- `@` opens the mention menu with three groups in order: **skills** (from `skill.list`; already attached ones appear only as chips) → **agents** (`agent.list`, primary and subagents both listed, subagents labelled) → **files and directories** (`file.find`: `"."` for an empty query, 80 ms debounce, `limit 30`, directories included, label is the relative path with a trailing `/` for directories), truncated to 60 rows overall.
- Picking a skill inserts `@<skill-id> ` into the text and attaches the skill as a chip; an attached skill disappears from the menu and lives on as a chip (matching the upstream description).
- Picking a file inserts `@<relative-path> ` and attaches it; picking a directory only inserts the mention.
- On send, `session.prompt` carries `skills: [{ id, mention:{start,end,text} }]` where the mention range points at the `@id` in the text; agents work the same way through `agents`.
- `/` is the server's `command.list` (including `.opencode/command` files and custom commands from the config) plus the upstream built-in table (new / clear / compact / btw / fork / rename / export / models / agents / sessions / changes / terminal / settings / mcp / connect / web); the server wins on name clashes, truncated to 50 rows. Commands taking arguments only fill `/name ` into the composer, the rest run immediately.
- While a menu is open, `↑/↓` moves, `Enter`/`Tab` selects, `Esc` closes, and hovering with the mouse highlights the same row.

---

## 4. host ↔ webview message table

### 4.1 Host → front end

| type | Meaning |
| --- | --- |
| `init` | first mount: connection state, settings, directory list, capability flags |
| `event` | forwarded server event (verbatim) |
| `state` | connection / busy / directory changes |
| `settings` | configuration change push |
| `command` | front-end action initiated by the host (`ask` / `openSettings` / `sessionDeleted` / `sessionArchived` …) |
| `result` | RPC reply |

### 4.2 Front end → host (`target: "host"`)

| method | Purpose |
| --- | --- |
| `openFile` / `revealInExplorer` | open a file / reveal it in the explorer |
| `openDiff` / `openSessionDiff` | single-file diff / whole-session diff |
| `readFile` | read file content (attachment preview) |
| `openExternal` / `copyToClipboard` | external link / copy |
| `setSetting` / `setAutoApprove` | change a setting / toggle auto approve |
| `selectDirectory` / `setDirectory` | pick / switch the working directory |
| `newTerminal` / `openTui` / `openWebUi` | terminal entries |
| `showLogs` / `openSettings` | logs / settings |
| `getConnection` / `setConnection` | read / write the connection form (mode / url / username / password / binary; the password goes to SecretStorage) |
| `reconnect` / `restartServer` / `openSettingsJson` | the four action buttons on the General page |
| `openShell` / `openPty` | Processes page: open shell output / attach to an existing terminal |
| `promptText` | ask the host for a line of input (Providers connecting an API key) |
| `setModelDefault` | Models page's Make default (this version raises explicitly and does not touch the user's config) |
| `exportSession` / `importSession` | session export and import |
| `log` / `notify` | front-end logging / system notification |
| `attachSelection` / `attachFile` | add a selection / file as an attachment |
| `setModel` / `setAgent` | switch model / agent |
| `closePanel` | close the current panel |

---

## 5. Settings (17 items, matching upstream)

| Setting | Purpose |
| --- | --- |
| `opencode.server.mode` | `auto` / `service` / `standalone` / `url` |
| `opencode.server.url` | endpoint used in `url` mode |
| `opencode.server.username` | basic auth user name for the server |
| `opencode.binaryPath` | explicit CLI path |
| `opencode.autoApprove` | auto approve every permission request |
| `opencode.ide.enableMcpBridge` | whether to start the IDE MCP bridge |
| `opencode.ide.mcpName` | MCP client name |
| `opencode.chat.fontSize` and friends | chat UI fine tuning |
| `opencode.diff.autoOpen` | open the diff automatically when something changed |
| `opencode.notifications.onComplete` | `never` / `whenHidden` / `always` |
| `opencode.showEditorTitleButton` | editor title bar button |
| `opencode.statusBar.enabled` | show the status bar item |

---

## 6. Differences and simplifications in the rebuild

Recorded honestly, so nobody is misled:

1. **Third-party UI libraries are not re-bundled**: the upstream bundle mixes in some internal components. This project rebuilds the UI with React 19 and hand-written components, so pixels are not identical, but the information structure and interactions are.
2. **The MCP bridge sends no Authorization header**: see 2.7 — a Node `WebSocket` limitation, documented in a comment.
3. **Patch application is simplified**: `applyPatch()` supports the common unified-diff hunks and reports a failure instead of guessing on binaries, renames and similar edge cases.
4. **Event names follow the SDK types**: the upstream webview contains a few historical events the server no longer emits (such as `session.renamed`). The reducer keeps those branches but does not depend on them.
5. **Not implemented**: the upstream advanced multi-root workspace linking, some `experimental.persistentPty.*` details, and telemetry (upstream has no obvious telemetry either).
6. **Settings reading policy**: only `globalValue ?? defaultValue`, never workspace-level overrides — a repository's `.vscode/settings.json` must not be able to point a user at some unknown server. This is a deliberate safety choice that also matches upstream behaviour.

### 6.1 Status of the four 1.4.3 changes

| Upstream change | This project | Notes |
| --- | --- | --- |
| `@` menu lists skills, inserts `@skill-id` and attaches it, attached ones stay as chips; `/` keeps commands only | ✅ implemented | mention menu plus `attachSkill` / `removeSkill` in `Composer.tsx`; `send()` carries mention ranges in `skills` / `agents` |
| The Providers page went blank when filtering by provider name | ✅ implemented with upstream semantics | two layers: header search decides the rail through label/keywords, the in-page `match()` is "any field includes"; when the current Models page is filtered out it jumps to the first match |
| Automations: Run now jumps to the session, `in …` delay format, refresh after creating | 🟡 partially implemented | the page is rebuilt (list / pause-resume / delete / create form / 404 fallback text); `Run now` only calls `experimental.automation.run` and refreshes without jumping; the delay string is passed through unchanged |
| Settings gains a Context tab | ✅ implemented | `ContextPane.tsx`: usage gauge, measured/estimated, compaction threshold and state, cache read/write, media, per-bucket split, on-demand raw parts |
| SDK 2.5.0 / MCP template mimeType | ✅ upgraded / displayed | `@opencode/client` 2.5.0; the MCP tab pulls `mcp.resource.catalog` and shows the template `mimeType`; `experimental.mcp.app.*` and the `mcp_apps` setting stay hidden, as upstream does |

---

## 7. Verification log

| Check | Command | Result |
| --- | --- | --- |
| Host type check | `npx tsc -p . --noEmit` | 0 error |
| Front-end type check | `npx tsc -p webview --noEmit` | 0 error |
| Build | `node esbuild.mjs` | `dist/extension.js` 204 KB, `dist/webview.js` 1.9 MB, `dist/webview.css` 70 KB |
| Activation smoke test | `node .tools/smoke.cjs` | `activate()` / `deactivate()` both pass, all 41 contributed commands registered (plus the internal alias `opencode.diagnostics.report`), view `opencode.chat` registered |
| Packaging | `npx vsce package --no-dependencies --allow-missing-repository` | `opencode-vscode-1.4.3.vsix`, 12 files (`.vscodeignore` excludes sources, analysis output and sourcemaps) |

The smoke test replaces the `vscode` module with stubs (`EventEmitter` / `Uri` / `window` / `workspace` / `commands` / `secrets` and so on). It only proves that the wiring runs and that commands and views register; it does not cover real UI behaviour.
