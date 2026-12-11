/**
 * Webview type definitions.
 *
 * The types are deliberately loose here: the server sends messages with many fields while the front end only
 * cares about what it renders, hence optional fields plus runtime fallbacks (pick in utils.ts).
 */
/**
 * Webview 端类型定义。
 *
 * 这里的类型刻意写得「宽松」：服务端返回的消息体字段很多，
 * 前端只关心渲染需要的部分，因此用可选字段 + 运行时兜底（utils.ts 的 pick）。
 */

export type Surface = "sidebar" | "panel";

export interface ConnectionState {
  status: "connecting" | "connected" | "error";
  message?: string;
  url?: string;
  version?: string;
  mode?: "service" | "standalone" | "url";
}

export interface ChatSettings {
  showReasoning: boolean;
  expandToolOutput: boolean;
  enterToSend: boolean;
  defaultDelivery: "steer" | "queue";
  includeActiveEditorContext: boolean;
  autoApprove: boolean;
  fontSize: number;
}

export interface ModelRef {
  id: string;
  providerID: string;
  variant?: string;
}

export interface Attachment {
  uri: string;
  name: string;
  path?: string;
  mime?: string;
  description?: string;
  range?: { startLine: number; endLine: number };
}

export interface EditorContext {
  path: string;
  relative: string;
  languageId: string;
  selection?: { startLine: number; endLine: number; text: string };
}

export interface InitPayload {
  surface: Surface;
  sessionID?: string;
  route?: string;
  directory: string;
  directories: string[];
  settings: ChatSettings;
  connection: ConnectionState;
  platform: string;
  lastChoice: { model?: ModelRef; agent?: string };
  capabilities: string[];
}

export type HostMessage =
  | { type: "init"; payload: InitPayload }
  | { type: "command"; command: { name: string; [key: string]: any } }
  | { type: "event"; event: { type: string; data?: any; created?: number } }
  | { type: "connection"; state: ConnectionState }
  | { type: "directory"; directory: string; lastChoice: { model?: ModelRef; agent?: string } }
  | { type: "directories"; directories: string[] }
  | { type: "lastChoice"; choice: { model?: ModelRef; agent?: string } }
  | { type: "settings"; settings: ChatSettings }
  | { type: "editorContext"; context: EditorContext | null }
  | { type: "autoApprove"; sessionID: string; enabled: boolean }
  | { type: "result"; id: number; ok: boolean; data?: unknown; error?: { name: string; message: string; tag?: string; status?: number } };

// ---------------------------------------------------------------- domain model
// ---------------------------------------------------------------- 领域模型

export interface SessionInfo {
  id: string;
  title?: string;
  parentID?: string;
  agent?: string;
  model?: ModelRef;
  time?: { created?: number; updated?: number; archived?: number; busy?: number; idle?: number };
  cost?: number;
  tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
  outcome?: "succeeded" | "failed" | "interrupted";
  revert?: unknown;
  metadata?: Record<string, unknown>;
  location?: { directory?: string };
}

export interface AgentInfo {
  /** lowercase identifier from the server (build / plan / general ...), used by every API */
  /** 服务端返回的小写标识（build / plan / general …），所有 API 都用它 */
  id: string;
  /** display name (Build / Plan ...) */
  /** 展示名（Build / Plan …） */
  name: string;
  description?: string;
  mode?: "primary" | "subagent" | "all";
  /** colour the server assigns to the agent (used by the subagent pill) */
  /** 服务端给 agent 配的颜色（子会话胶囊用它上色） */
  color?: string;
  model?: ModelRef;
  hidden?: boolean;
}

export interface ModelInfo {
  id: string;
  name?: string;
  providerID?: string;
  provider?: { id?: string; name?: string };
  variants?: Record<string, unknown>;
  cost?: { input?: number; output?: number };
  limit?: { context?: number; output?: number };
  capabilities?: Record<string, boolean>;
}

/** Skill returned by the server skill.list (listed in the @ menu since 1.4.3) */
/** 服务端 skill.list 返回的技能（1.4.3 起 @ 菜单会列出来） */
export interface SkillInfo {
  id: string;
  name: string;
  description?: string;
  autoinvoke?: boolean;
  path?: string;
}

/** Skill attached in the composer (only the fields needed for display) */
/** 输入框里已附加的技能（只保留展示需要的字段） */
export interface ComposerSkill {
  id: string;
  name: string;
}

export interface CommandInfo {
  name: string;
  description?: string;
  agent?: string;
  model?: string;
  template?: string;
  hints?: string[];
}

export type PartKind = "text" | "reasoning" | "tool" | "file" | "patch" | "error" | "step" | "snapshot" | "unknown";

export interface ToolState {
  status?: "pending" | "running" | "completed" | "error" | string;
  input?: unknown;
  output?: unknown;
  title?: string;
  metadata?: Record<string, any>;
  error?: string;
  time?: { start?: number; end?: number };
}

export interface MessagePart {
  id: string;
  kind: PartKind;
  text?: string;
  /** tool related */
  /** tool 相关 */
  tool?: string;
  callID?: string;
  state?: ToolState;
  /** timestamp of the tool call itself (the child card uses it for elapsed time) */
  /** 工具调用自身的时间戳（子会话卡片算「已跑多久」用） */
  time?: { created?: number; ran?: number; completed?: number };
  /** file related */
  /** file 相关 */
  file?: { path?: string; uri?: string; name?: string; mime?: string; range?: { startLine?: number; endLine?: number } };
  /** patch related */
  /** patch 相关 */
  patch?: { file?: string; patch?: string; additions?: number; deletions?: number; status?: string };
  /** streaming flag */
  /** 流式标记 */
  streaming?: boolean;
}

export type MessageRole = "user" | "assistant" | "system" | "shell" | "compaction" | "event";

export interface ChatMessage {
  id: string;
  role: MessageRole;
  /** raw message type (user / assistant / system / shell / compaction / idle / ...) */
  /** 原始消息类型（user / assistant / system / shell / compaction / idle / ...） */
  type?: string;
  created?: number;
  agent?: string;
  model?: ModelRef;
  parts: MessagePart[];
  error?: string;
  /** usage of an assistant message (shown under the message on hover, upstream message-footer) */
  /** 助手消息的用量信息（悬停时在消息底部显示，对应上游 message-footer） */
  tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
  cost?: number;
  finish?: string;
  time?: { created?: number; completed?: number };
  /** explanatory text for event-like messages (agent/model switch, compaction finished, ...) */
  /** 事件型消息（切换 agent/模型、压缩完成等）用的说明文本 */
  note?: string;
  revert?: unknown;
}

export interface PermissionRequest {
  id: string;
  sessionID: string;
  action?: string;
  title?: string;
  resource?: string;
  resources?: string[];
  details?: string;
  createdAt?: number;
}

/** MCP server state: upstream distinguishes failed / needs_auth / pending, all allowed here */
/** MCP server 运行状态：上游会区分 failed / needs_auth / pending，这里一并放开 */
export type McpStatus = "connected" | "disconnected" | "error" | "failed" | "needs_auth" | "pending";

export interface McpServer {
  name: string;
  status: { status: McpStatus; error?: string };
  tools?: number;
}

/** MCP resource template (carries a mimeType since 1.4.3, shown in settings) */
/** MCP 资源模板（1.4.3 起服务端会带 mimeType，设置页要展示） */
export interface McpTemplate {
  server: string;
  name: string;
  uriTemplate: string;
  description?: string;
  mimeType?: string;
}

export interface Toast {
  id: number;
  kind: "info" | "error" | "success";
  text: string;
}

export interface ComposerState {
  text: string;
  attachments: Attachment[];
  /** skills attached through the @ menu but not sent yet */
  /** 通过 @ 菜单附加、尚未发出的技能 */
  skills: ComposerSkill[];
  model?: ModelRef;
  agent?: string;
  /**
   * whether the user explicitly picked a model in the UI (only then may it override the agent's model config,
   * upstream draftModel)
   */
  /** 用户是否在界面上亲手挑过模型（true 才覆盖 agent 的 model 配置，对应上游 draftModel） */
  modelPicked?: boolean;
  delivery: "steer" | "queue";
}

// ---------------------------------------------------------------- context usage (new in 1.4.3)
// ---------------------------------------------------------------- 上下文占用（1.4.3 新增）

/** Bucket of the context window usage split, its id maps to the server's SessionContextUsageBucketID */
/** 上下文窗口占用拆分桶，id 对应服务端的 SessionContextUsageBucketID */
export interface ContextBucketItem {
  id: string;
  label: string;
  tokens: number;
  chars: number;
  inTok?: number;
  outTok?: number;
}

export interface ContextBucket {
  id: string;
  tokens: number;
  count: number;
  items: ContextBucketItem[];
  inTok?: number;
  outTok?: number;
}

export interface ContextCacheTokens {
  input: number;
  cacheRead: number;
  cacheWrite: number;
}

/** Response of experimental.session.contextUsage (only the fields the UI uses are declared) */
/** experimental.session.contextUsage 的返回体（只声明界面用到的字段） */
export interface ContextUsage {
  sessionID: string;
  throughSeq: number;
  compacted: boolean;
  compactionCount: number;
  estimatedTotal: number;
  window: {
    measured: number;
    limit: number;
    compactionTrigger?: number;
    reserve?: number;
    lastOutput: number;
    lastReasoning: number;
    model?: { id?: string; providerID?: string };
  };
  cache: { last: ContextCacheTokens; session: ContextCacheTokens; misses: number };
  media: { count: number; bytes: number; dims?: { width: number; height: number; mime: string }[] };
  prompt: { source: "live" | "estimated"; system: { label: string; chars: number; tokens: number }[]; tools: { label: string; chars: number; tokens: number }[] };
  buckets: ContextBucket[];
}

/** Response of experimental.session.contextRaw */
/** experimental.session.contextRaw 的返回体 */
export interface ContextRaw {
  sessionID: string;
  throughSeq: number;
  source: "live" | "estimated";
  measuredPrompt: number;
  parts: Array<{
    index: number;
    slot: "system" | "tools" | "messages";
    role: string;
    category: string;
    title: string;
    chars: number;
    tokens: number;
    offsetTokens: number;
    meta?: string;
    text?: string;
  }>;
}

export type Panel = "chat" | "sessions" | "settings";

/**
 * The 14 Settings sub-pages, in the same order as the upstream rail icons.
 * "shells" is labelled Processes and "context" is labelled Context.
 */
/**
 * Settings 的 14 个子页，顺序与上游 rail 图标顺序一致。
 * "shells" 的页名显示为 Processes，"context" 为 Context。
 */
export type SettingsTab =
  | "general"
  | "providers"
  | "models"
  | "mcp"
  | "agents"
  | "skills"
  | "commands"
  | "permissions"
  | "worktrees"
  | "automations"
  | "jobs"
  | "context"
  | "shells"
  | "usage";

export interface State {
  ready: boolean;
  surface: Surface;
  route?: string;
  sessionID?: string;
  directory: string;
  directories: string[];
  settings: ChatSettings;
  connection: ConnectionState;
  /**
   * Child session -> parent session (the `parents` map of the upstream store).
   * The header uses it for Back to parent session and the session list uses it to tell top-level from child
   * sessions.
   */
  /**
   * 子会话 -> 父会话（对应上游 store 的 `parents`）。
   * 顶栏靠它显示「返回父会话」，会话列表也靠它区分顶层/子会话。
   */
  parents: Record<string, string>;
  sessions: SessionInfo[];
  archivedSessions: SessionInfo[];
  messages: ChatMessage[];
  agents: AgentInfo[];
  models: ModelInfo[];
  /** Server default model (used when an agent has no explicit model, upstream defaultModel) */
  /** 服务端默认模型（agent 没有显式指定模型时用它，对应上游 defaultModel） */
  defaultModel?: ModelRef;
  commands: CommandInfo[];
  skills: SkillInfo[];
  permissions: PermissionRequest[];
  mcp: McpServer[];
  mcpTemplates: McpTemplate[];
  busy: boolean;
  /** per-session state: running / idle */
  /** 每会话状态：running / idle */
  status: Record<string, "running" | "idle">;
  /**
   * Set of running sessions (the `running` map of the upstream store).
   * Child sessions are included, and the child card uses it to spin instead of showing a green check - the
   * subagent
   * tool call reports state.status completed as soon as dispatch succeeds, so judging by that alone would mark a
   * still running child as done.
   */
  /**
   * 「正在运行」的会话集合（对应上游 store 的 `running`）。
   * 子会话也在这里，子会话卡片据此显示转圈而不是绿勾——subagent 工具调用派发成功后
   * 自己的 state.status 就是 completed，只看它会把还在跑的子任务误判成已完成。
   */
  running: Record<string, boolean>;
  composer: ComposerState;
  panel: Panel;
  settingsTab: SettingsTab;
  /** header search box: filters the rail and the current page */
  /** 顶栏搜索框：过滤 rail 与当前页内容 */
  settingsFilter: string;
  sessionSearch: string;
  toasts: Toast[];
  editorContext: EditorContext | null;
  autoApprove: boolean;
  /**
   * incremented on every send, the chat area scrolls to the newest message accordingly (the focusNonce idea
   * upstream)
   */
  /** 每次发送消息 +1，聊天区据此强制滚到最新一条（对应上游的 focusNonce 思路） */
  scrollNonce: number;
  error?: string;
}
