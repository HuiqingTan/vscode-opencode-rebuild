/**
 * Message protocol between the extension host and the webview front end.
 *
 * Reverse-engineering finding: upstream uses no RPC framework, just a tiny protocol of its own:
 * - webview -> host: { type: "ready" | "state" | "call" }
 * - host -> webview: { type: "init" | "command" | "event" | "result" | ... }
 * `call` has two targets:
 * - "api" : forwarded to the OpenCode server SDK (whitelist applies, see opencode/rpc.ts)
 * - "host": uses VS Code capabilities (open file, diff, terminal, clipboard, settings, ...)
 */
/**
 * 扩展宿主（extension host）与 Webview 前端之间的消息协议。
 *
 * 逆向结论：上游插件没有使用任何 RPC 框架，而是自己实现了一套极简协议：
 *   - Webview -> 宿主：{ type: "ready" | "state" | "call" }
 *   - 宿主 -> Webview：{ type: "init" | "command" | "event" | "result" | ... }
 * 其中 `call` 有两种 target：
 *   - "api"  ：转发到 OpenCode 服务端 SDK（受白名单约束，见 opencode/rpc.ts）
 *   - "host" ：调用 VS Code 能力（打开文件、diff、终端、剪贴板、设置……）
 */

/** The two hosting shapes of the webview: sidebar view / standalone editor tab */
/** Webview 的两种承载形态：侧边栏视图 / 独立编辑器标签页 */
export type Surface = "sidebar" | "panel";

/** Connection state (mirrors upstream connection.state) */
/** 连接状态（对应上游 connection.state） */
export interface ConnectionState {
  status: "connecting" | "connected" | "error";
  message?: string;
  /** Server URL with username and password stripped, for display */
  /** 去掉用户名密码后的服务地址，用于展示 */
  url?: string;
  /** opencode CLI / server version */
  /** opencode CLI / server 版本 */
  version?: string;
  /** The connection mode actually in effect */
  /** 实际生效的连接方式 */
  mode?: "service" | "standalone" | "url";
}

/** UI settings that must apply immediately in the webview (mirrors upstream io()) */
/** 需要在 webview 中即时生效的界面设置（对应上游 io() 函数） */
export interface ChatSettings {
  showReasoning: boolean;
  expandToolOutput: boolean;
  enterToSend: boolean;
  defaultDelivery: "steer" | "queue";
  includeActiveEditorContext: boolean;
  autoApprove: boolean;
  fontSize: number;
}

/** File / selection attached to a message (mirrors upstream Attachment) */
/** 附加到消息里的文件/选区（对应上游 Attachment） */
export interface Attachment {
  uri: string;
  name: string;
  path?: string;
  mime?: string;
  description?: string;
  range?: { startLine: number; endLine: number };
}

/** Current editor context (active file / selection) */
/** 当前编辑器上下文（活动文件 / 选区） */
export interface EditorContext {
  path: string;
  relative: string;
  languageId: string;
  selection?: { startLine: number; endLine: number; text: string };
}

/** Payload of the `init` message: everything the webview needs for its first frame */
/** `init` 消息的载荷：webview 首帧渲染所需要的一切 */
export interface InitPayload {
  surface: Surface;
  sessionID?: string;
  route?: string;
  directory: string;
  directories: string[];
  settings: ChatSettings;
  connection: ConnectionState;
  platform: NodeJS.Platform;
  lastChoice: { model?: ModelRefLike; agent?: string };
  capabilities: string[];
}

export interface ModelRefLike {
  id: string;
  providerID: string;
  variant?: string;
}

/** Every message the host sends to the webview */
/** 宿主下发给 webview 的所有消息 */
export type HostMessage =
  | { type: "init"; payload: InitPayload }
  | { type: "command"; command: { name: string; [key: string]: unknown } }
  | { type: "event"; event: { type: string; data?: any; created?: number } }
  | { type: "connection"; state: ConnectionState }
  | { type: "directory"; directory: string; lastChoice: { model?: ModelRefLike; agent?: string } }
  | { type: "directories"; directories: string[] }
  | { type: "lastChoice"; choice: { model?: ModelRefLike; agent?: string } }
  | { type: "settings"; settings: ChatSettings }
  | { type: "editorContext"; context: EditorContext | null }
  | { type: "autoApprove"; sessionID: string; enabled: boolean }
  | { type: "result"; id: number; ok: true; data: unknown }
  | { type: "result"; id: number; ok: false; error: { name: string; tag?: string; message: string; status?: number } };

/** UI state reported by the webview, used by the host for status bar, command context and title */
/** webview 向宿主上报的界面状态，宿主用它更新状态栏/命令上下文/标题 */
export interface ReportedState {
  sessionID?: string;
  title?: string;
  busy?: boolean;
  agent?: string;
  model?: string;
  pending?: number;
  draft?: { text?: string; model?: ModelRefLike; agent?: string };
}

/** Messages the webview sends to the host */
/** webview 发给宿主的消息 */
export type WebviewMessage =
  | { type: "ready" }
  | ({ type: "state" } & ReportedState)
  | { type: "call"; id: number; target: "api" | "host"; method: string; args?: any }
  /** Reply channel for reverse requests such as `collectState` */
  /** 宿主调用 `collectState` 等「反向请求」时，前端用这个回包 */
  | { type: "result"; id: number; ok: boolean; data?: unknown };
