/**
 * Action layer (the `G` / `B` action sets in upstream webview.js).
 *
 * Components only call these functions and never assemble RPC arguments themselves, so a multi-step
 * flow such as sending a message (create session -> switch model/agent -> prompt -> optimistic update)
 * exists in exactly one place.
 */
/**
 * 业务动作层（对应上游 webview.js 里的 `G` / `B` 等 action 集合）。
 *
 * 组件只调用这里的函数，不直接拼 RPC 参数；这样「发送消息」这类多步骤流程
 * （建会话 -> 切模型/agent -> prompt -> 乐观更新）只有一处实现。
 */
import { apiCall, hostCall, notifyReady, onHostMessage, reportState, replyResult } from "./host";
import { applyEvent, applyRunning, normalizeMessage } from "./events";
import { getState, setState, toast } from "./store";
import type {
  Attachment,
  ChatMessage,
  ComposerState,
  HostMessage,
  InitPayload,
  McpServer,
  ModelRef,
  SessionInfo,
  SettingsTab,
} from "./types";
import { asArray, asString } from "./utils";

let booted = false;
/** Paging cursor for older messages */
/** 老消息分页游标 */
let nextCursor: string | null | undefined;
let currentPanelBeforeSettings: "chat" | "sessions" = "chat";

// ---------------------------------------------------------------- init
// ---------------------------------------------------------------- 初始化

export function boot(): void {
  if (booted) return;
  booted = true;

  onHostMessage((message) => void onMessage(message));

  // Fallback: the host may miss ready after a webview reload, so resend on a timer
  // 兜底：宿主可能因为 webview 重载而错过 ready，定时重发一次
  notifyReady();
  window.setTimeout(() => {
    if (!getState().ready) notifyReady();
  }, 800);
}

async function onMessage(message: HostMessage): Promise<void> {
  switch (message.type) {
    case "init":
      await onInit(message.payload);
      break;
    case "command":
      await onCommand(message.command);
      break;
    case "event":
      applyServerEvent(message.event.type, message.event.data);
      break;
    case "connection": {
      const wasConnected = getState().connection.status === "connected";
      setState({ connection: message.state });
      if (!wasConnected && message.state.status === "connected" && getState().ready) void resync();
      break;
    }
    case "settings":
      setState({ settings: message.settings, autoApprove: message.settings.autoApprove });
      break;
    case "directory":
      setState({ directory: message.directory, composer: { ...getState().composer, model: message.lastChoice.model ?? getState().composer.model, agent: message.lastChoice.agent ?? getState().composer.agent } });
      await resync();
      break;
    case "directories":
      setState({ directories: message.directories });
      break;
    case "lastChoice":
      setState({
        composer: {
          ...getState().composer,
          model: message.choice.model ?? getState().composer.model,
          agent: message.choice.agent ?? getState().composer.agent,
        },
      });
      break;
    case "autoApprove":
      setState({ autoApprove: message.enabled });
      break;
    case "editorContext":
      setState({ editorContext: message.context });
      break;
  }
}

async function onInit(payload: InitPayload): Promise<void> {
  setState({
    ready: true,
    surface: payload.surface,
    route: payload.route,
    sessionID: payload.sessionID,
    directory: payload.directory,
    directories: payload.directories,
    settings: payload.settings,
    connection: payload.connection,
    editorContext: null,
    autoApprove: payload.settings.autoApprove,
    composer: {
      ...getState().composer,
      model: payload.lastChoice.model,
      // The last choice is only a fallback and does not count as an explicit pick, otherwise it would override the
      // model configured on the agent
      // 上次选择只是兜底，不算「亲手挑过」——否则会把 agent 里配的 model 盖掉
      modelPicked: false,
      agent: payload.lastChoice.agent,
      delivery: payload.settings.defaultDelivery,
    },
  });

  // Load data after the first frame to avoid a blank screen
  // 首帧后再拉数据，避免白屏
  await Promise.all([reloadSessions(), reloadCatalog()]);
  if (payload.sessionID) {
    await loadMessages(payload.sessionID);
    // When restoring a session also show that session's own agent / model (otherwise the pill stays on the last
    // choice)
    // 恢复会话时也按会话自己的 agent / model 显示（不然胶囊还停在上次的选择上）
    adoptSessionChoice(payload.sessionID);
  }
  if (getState().connection.status === "connected") await refreshMcp();
  syncReported();
}

// ---------------------------------------------------------------- data loading
// ---------------------------------------------------------------- 数据加载

export async function reloadSessions(): Promise<void> {
  try {
    const [active, archived] = await Promise.all([
      apiCall<{ data: SessionInfo[] }>("session.list", { limit: 60, order: "desc" }),
      apiCall<{ data: SessionInfo[] }>("session.list", { limit: 30, order: "desc", archived: true }).catch(() => ({ data: [] })),
    ]);
    const sessionList = asArray<SessionInfo>(active?.data);
    // Also record child session -> parent session, needed by the Back to parent session button (upstream parents
    // map)
    // 顺手记下「子会话 -> 父会话」，顶栏的「返回父会话」按钮要用（对应上游 parents 表）
    const parents = { ...getState().parents };
    for (const row of sessionList) {
      if (row?.id && row.parentID) parents[row.id] = row.parentID;
    }
    setState({
      sessions: sessionList,
      archivedSessions: asArray<SessionInfo>(archived?.data),
      parents,
    });
  } catch (error) {
    toast("error", `Failed to load sessions: ${(error as Error).message}`);
  }
}

export async function reloadCatalog(): Promise<void> {
  const [models, agents, commands, skills] = await Promise.all([
    apiCall<{ data: any[] }>("model.list", {}).catch(() => ({ data: [] })),
    apiCall<{ data: any[] }>("agent.list", {}).catch(() => ({ data: [] })),
    apiCall<{ data: any[] }>("command.list", {}).catch(() => ({ data: [] })),
    // 1.4.3: skills moved from the / menu to the @ menu, so the catalog is fetched separately
    // 1.4.3：技能从 / 菜单移到 @ 菜单，需要单独拉一次目录
    apiCall<{ data: any[] }>("skill.list", {}).catch(() => ({ data: [] })),
  ]);
  const modelList = asArray<any>(models?.data).map((model) => ({
    ...model,
    providerID: model.providerID ?? model.provider?.id,
  }));
  // Normalise agents to { id, name }: the id is the lowercase identifier (build/plan) and the API only accepts
  // the id
  // agent 统一成 { id, name }：id 是小写标识（build/plan），接口只认 id
  const agentList = asArray<any>(agents?.data)
    .filter((agent) => !agent.hidden)
    .map((agent) => ({
      ...agent,
      id: asString(agent.id) || asString(agent.name).toLowerCase(),
      name: asString(agent.name) || asString(agent.id),
    }));
  // Default model: always keep the server-side default so it can stand in when an agent has no model
  // (upstream ih(): switching to an agent without a model falls back to defaultModel)
  // 默认模型：服务端 default 始终记一份，agent 没有配 model 时用它兜底
  // （上游 ih()：agent 切到没有 model 的 agent 时，模型落到 defaultModel）
  const fallback = await apiCall<{ data: any }>("model.default", {}).catch(() => undefined);
  const defaultRaw = (fallback as any)?.data;
  const defaultModel = defaultRaw
    ? {
        id: asString(defaultRaw.id),
        providerID: asString(defaultRaw.providerID ?? defaultRaw.provider?.id),
        ...(typeof defaultRaw.variant === "string" ? { variant: defaultRaw.variant } : {}),
      }
    : undefined;

  setState({
    models: modelList,
    ...(defaultModel ? { defaultModel } : {}),
    agents: agentList,
    commands: asArray<any>(commands?.data),
    skills: asArray<any>(skills?.data).map((skill) => ({
      id: asString(skill.id),
      name: asString(skill.name ?? skill.id),
      description: asString(skill.description) || undefined,
      autoinvoke: skill.autoinvoke === true,
      path: asString(skill.path) || undefined,
    })),
  });

  // Default agent: prefer build (matching upstream Qo()), otherwise the first non-subagent agent
  // 默认 agent：优先 build（与上游 Qo() 一致），否则取第一个非 subagent
  const pickable = agentList.filter((agent) => agent.mode !== "subagent");
  const preferred = pickable.find((agent) => agent.id === "build") ?? pickable[0];
  const current = getState().composer.agent;
  // Nothing was picked, or the selected agent was deleted or turned into a subagent (it can no longer act as the
  // main agent), so fall back
  // 没选过；或选中的 agent 被删掉、被改成 subagent（此时它不能再当主 agent）都要回落
  const currentPickable = Boolean(current) && pickable.some((agent) => agent.id === current);
  if (preferred && !currentPickable) {
    setState({ composer: { ...getState().composer, agent: preferred.id } });
    void hostCall("setAgent", { agent: preferred.id });
  }

  // Default model fallback: use the server-side default when the user never picked one and the agent has none
  // 默认模型兜底：用户没选过、agent 也没配时用服务端 default
  if (!getState().composer.model && defaultModel) {
    setState({ composer: { ...getState().composer, model: defaultModel } });
  }
}

export async function loadMessages(sessionID: string, older = false): Promise<void> {
  try {
    const response = await apiCall<{ data: any[]; cursor?: { next?: string | null } }>("message.list", {
      sessionID,
      limit: 40,
      order: "desc",
      ...(older && nextCursor ? { cursor: nextCursor } : {}),
    });
    const list = asArray<any>(response?.data);
    // The server returns items sorted desc, display needs asc
    // 服务端按 desc 返回，展示需要 asc
    const normalized = list.map(normalizeMessage).reverse();
    nextCursor = response?.cursor?.next ?? undefined;

    if (getState().sessionID !== sessionID) return;
    setState({
      messages: older ? [...normalized, ...getState().messages] : normalized,
      // Do not just write false: opening a still running child session in a new tab must immediately show the Stop
      // button and Working
      // 别一律写 false：新标签页打开一个还在跑的子会话时，要立刻出「停止」按钮和 Working
      busy: older ? getState().busy : sessionLooksBusy(sessionID),
    });
  } catch (error) {
    toast("error", `Failed to load messages: ${(error as Error).message}`);
  }
}

/**
 * Whether the session is still running: first check the global `running` map, then the session row's time.busy
 * / time.idle
 * (when a session has just been opened in a new tab and no event has arrived yet, it may not be in the map).
 */
/**
 * 这个会话是不是还在跑：先看全局 `running` 表，再看会话行的 `time.busy / time.idle`
 * （刚在新标签页打开、事件还没来的时候，表里可能还没有它）。
 */
export function sessionLooksBusy(sessionID: string): boolean {
  const state = getState();
  if (state.running[sessionID]) return true;
  const row = state.sessions.find((item) => item.id === sessionID) ?? state.archivedSessions.find((item) => item.id === sessionID);
  const busy = row?.time?.busy;
  const idle = row?.time?.idle;
  return Boolean(busy && (!idle || busy > idle));
}

export function loadOlder(): void {
  const sessionID = getState().sessionID;
  if (sessionID && nextCursor) void loadMessages(sessionID, true);
}

export async function resync(): Promise<void> {
  await Promise.all([reloadSessions(), reloadCatalog()]);
  const sessionID = getState().sessionID;
  if (sessionID) await loadMessages(sessionID);
  await refreshMcp();
  await refreshPermissions();
  syncReported();
}

async function refreshPermissions(): Promise<void> {
  // With no active session the server builds /api/session/undefined/permission and returns 400,
  // so clear here and fetch once a session is really entered
  // 没有活动会话时服务端会拼出 /api/session/undefined/permission 并返回 400，
  // 这里先清空即可，等真正进入会话再拉
  const sessionID = getState().sessionID;
  if (!sessionID) {
    setState({ permissions: [] });
    return;
  }
  try {
    const list = await apiCall<any[]>("permission.list", { sessionID });
    setState({
      permissions: asArray<any>(list).map((item) => ({
        id: asString(item.id),
        sessionID: asString(item.sessionID),
        action: asString(item.action),
        resources: asArray<string>(item.resources),
        details: asString(item.message),
      })),
    });
  } catch {
    /* permission list is an optional capability */
    /* 权限列表是可选能力 */
  }
}

export async function refreshMcp(): Promise<void> {
  try {
    const response = await apiCall<{ data: any[] }>("mcp.list", {});
    const servers: McpServer[] = asArray<any>(response?.data).map((server) => ({
      name: asString(server.name),
      status: {
        status: asString(server.status?.status ?? server.status) as McpServer["status"]["status"],
        error: asString(server.status?.error) || undefined,
      },
      tools: asNumberSafe(server.tools),
    }));
    setState({ mcp: servers });
  } catch {
    /* ignore when no MCP configuration exists */
    /* 没有 MCP 配置时忽略 */
  }
  await refreshMcpTemplates();
}

/**
 * Fetch MCP resource templates (since 1.4.3 templates carry a mimeType shown in settings).
 * Old servers lack this endpoint, so ignore it silently.
 */
/**
 * 拉 MCP 资源模板（1.4.3 起模板会带 mimeType，设置页展示）。
 * 老服务端没有这个接口，静默忽略即可。
 */
export async function refreshMcpTemplates(): Promise<void> {
  try {
    const response = await apiCall<{ data: { resources?: any[]; templates?: any[] } }>("mcp.resource.catalog", {});
    const templates = asArray<any>(response?.data?.templates).map((template) => ({
      server: asString(template.server),
      name: asString(template.name),
      uriTemplate: asString(template.uriTemplate),
      description: asString(template.description) || undefined,
      mimeType: asString(template.mimeType) || undefined,
    }));
    setState({ mcpTemplates: templates });
  } catch {
    setState({ mcpTemplates: [] });
  }
}

function asNumberSafe(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : Array.isArray(value) ? value.length : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

async function refreshSessionsSoon(): Promise<void> {
  window.setTimeout(() => void reloadSessions(), 400);
}

/**
 * Config hot reload: after opencode.json changes (agent / command / skill / model / provider / mcp /
 * permissions ...)
 * the server emits `*.updated` events. Following upstream 1.4.3 `pz()`, reopen the catalog after a 400ms
 * debounce,
 * otherwise the `/`, `@` and agent menus only change after a plugin restart (e.g. an agent turned into a
 * subagent would still sit in the switcher).
 */
/**
 * 配置热更新：改 opencode.json（agent / command / skill / model / provider / mcp / 权限等）后，
 * 服务端会推 `*.updated` 事件。这里照上游 1.4.3 的 `pz()` 做法，400ms 去抖后重拉一次目录，
 * 否则 `/`、`@`、agent 菜单要重启插件才会变（例如把某 agent 改成 subagent 后它仍留在切换列表里）。
 */
const CATALOG_EVENT = /^(agent|command|skill|model|provider|config|integration|credential)\.(updated|switched)$|^models-dev\.refreshed$/;
let catalogTimer = 0;
function refreshCatalogSoon(): void {
  if (catalogTimer) window.clearTimeout(catalogTimer);
  catalogTimer = window.setTimeout(() => {
    catalogTimer = 0;
    void reloadCatalog().catch(() => {
      /* keep the previous data when reloading fails, do not bother the user */
      /* 目录重拉失败保持旧数据，不打扰用户 */
    });
  }, 400);
}

// ---------------------------------------------------------------- session switching
// ---------------------------------------------------------------- 会话切换

export async function selectSession(sessionID: string): Promise<void> {
  nextCursor = undefined;
  setState({ sessionID, messages: [], panel: "chat", busy: sessionLooksBusy(sessionID) });
  await loadMessages(sessionID);
  // Update the composer with the session's own model/agent
  // 用会话自身的 model/agent 更新输入框
  adoptSessionChoice(sessionID);
  syncReported();
  void ensureParent(sessionID);
  void hostCall("log", { message: `open session ${sessionID}` });
}

/**
 * Record child session -> parent session afterwards: when the session list lacks that child (for example an
 * old
 * child session opened from the tray), call session.get once so the header can offer Back to parent session
 * (upstream `kN()` does the same).
 */
/**
 * 补记「子会话 -> 父会话」：会话列表里没有这条子会话时（例如从托盘点进来的老子会话），
 * 单独 session.get 一次，好让顶栏能显示「返回父会话」（上游用 `kN()` 做同样的事）。
 */
async function ensureParent(sessionID: string): Promise<void> {
  if (getState().parents[sessionID] || getState().sessions.some((row) => row.id === sessionID && row.parentID)) return;
  try {
    const response = await apiCall<any>("session.get", { sessionID });
    const info = (response as any)?.data ?? response;
    const parentID = asString(info?.parentID);
    if (!parentID) return;
    const parents = { ...getState().parents, [sessionID]: parentID };
    // If the parent is itself a child, record that link too (upstream recurses to the top level)
    // 父会话本身是子会话的话顺带记一层（上游递归到顶层）
    const parentOfParent = asString(info?.parent?.parentID);
    if (parentOfParent) parents[parentID] = parentOfParent;
    setState({ parents });
  } catch {
    /* old server or deleted session: no back button then */
    /* 老服务端 / 已删除的会话：没有返回按钮就算了 */
  }
}

export function newSession(): void {
  nextCursor = undefined;
  setState({ sessionID: undefined, messages: [], panel: "chat", busy: false });
  syncReported();
}

export async function deleteSession(sessionID: string): Promise<void> {
  try {
    await apiCall("session.remove", { sessionID });
    if (getState().sessionID === sessionID) newSession();
    await reloadSessions();
    toast("success", "Session deleted");
  } catch (error) {
    toast("error", (error as Error).message);
  }
}

export async function renameSession(sessionID: string, title: string): Promise<void> {
  try {
    await apiCall("session.update", { sessionID, title });
    await reloadSessions();
  } catch (error) {
    toast("error", (error as Error).message);
  }
}

export async function archiveSession(sessionID: string, archived: boolean): Promise<void> {
  try {
    await apiCall("session.update", { sessionID, archived });
    await reloadSessions();
  } catch (error) {
    toast("error", (error as Error).message);
  }
}

export async function forkSession(sessionID: string): Promise<void> {
  try {
    const created = await apiCall<any>("session.fork", { sessionID });
    const id = created?.id ?? created?.data?.id;
    await reloadSessions();
    if (id) await selectSession(String(id));
  } catch (error) {
    toast("error", (error as Error).message);
  }
}

// ---------------------------------------------------------------- send / stop
// ---------------------------------------------------------------- 发送 / 停止

/**
 * The model actually in effect (priority order of upstream yo()):
 * 1. the session's own model (set by the server or fixed at creation)
 * 2. the model the user explicitly picked in the draft state
 * 3. the model configured for the current agent in opencode.json
 * 4. the server-side default model (which is where upstream ih() lands when the agent has no model)
 * 5. fallback: the last choice delivered at init
 */
/**
 * 当前生效的模型（对应上游 yo() 的优先级）：
 * 1. 当前会话自己的 model（服务端切换过、或建会话时定下来的）
 * 2. 草稿态下用户亲手挑的模型
 * 3. 当前 agent 在 opencode.json 里配置的 model
 * 4. 服务端默认模型（agent 没配 model 时上游 ih() 就是落到它）
 * 5. 兜底：初始化时带来的上次选择
 */
export function effectiveModel(state = getState()): ModelRef | undefined {
  const session = state.sessions.find((item) => item.id === state.sessionID);
  if (session?.model) return session.model;
  const picked = state.composer.modelPicked ? state.composer.model : undefined;
  if (picked) return picked;
  const agentModel = state.agents.find((item) => item.id === state.composer.agent)?.model;
  if (agentModel) return agentModel;
  if (state.defaultModel) return state.defaultModel;
  return state.composer.model;
}

/**
 * Sync the session's own agent / model into the composer.
 * Called when a session opens: clear the explicit model pick so the session's own model wins, otherwise the
 * pill
 * keeps showing the previous pick (which makes the agent's model look wrong).
 */
/**
 * 把某个会话自己的 agent / model 同步到输入框。
 * 打开会话时调用：清掉「用户亲手挑过模型」的标记，让会话自己的模型说话，
 * 否则胶囊会一直显示上次挑的模型（看起来像 agent 的模型不对）。
 */
function adoptSessionChoice(sessionID: string): void {
  const session = getState().sessions.find((item) => item.id === sessionID);
  if (!session) return;
  const composer = getState().composer;
  setState({
    composer: {
      ...composer,
      agent: session.agent ?? composer.agent,
      model: session.model ?? composer.model,
      modelPicked: false,
    },
  });
}

export async function send(text?: string, attachments?: Attachment[]): Promise<void> {
  const state = getState();
  const content = (text ?? state.composer.text).trim();
  const files = attachments ?? state.composer.attachments;
  if (!content && files.length === 0) return;
  if (state.busy && state.composer.delivery === "queue" && state.sessionID) {
    // queue mode: still send, the server queues it
    // queue 模式：仍然发，由服务端排队
  }

  const draft: ChatMessage = {
    id: `optimistic-${Date.now()}`,
    role: "user",
    type: "user",
    created: Date.now(),
    parts: [
      ...(content ? [{ id: "optimistic-text", kind: "text" as const, text: content }] : []),
      ...files.map((file, index) => ({
        id: `optimistic-file-${index}`,
        kind: "file" as const,
        file: { name: file.name, path: file.path, uri: file.uri, range: file.range },
      })),
    ],
  };

  setState({
    messages: [...state.messages, draft],
    composer: { ...state.composer, text: "", attachments: [] },
    // After sending, force the chat area to scroll to the newest message (even if the user had scrolled up)
    // 发送后让聊天区强制滚到最新一条（即使用户此前上滚过）
    scrollNonce: state.scrollNonce + 1,
  });

  // When the text @-mentions an agent, send it as an agent mention the way the TUI does.
  // Note: the API takes the agent id (build/plan/reviewer), not the display name (Build/Plan);
  // a subagent can be assigned to a single message via @, so no filtering by mode here
  // 正文里 @ 到某个 agent 时，按 TUI 的做法把它作为 agent mention 一起发
  // 注意：接口认的是 agent id（build/plan/reviewer），不是展示名（Build/Plan）；
  // subagent 也可以被 @ 临时指派到这一条消息上，所以这里不按 mode 过滤
  const agents = state.agents.filter((agent) => content.includes(`@${agent.id}`)).map((agent) => agent.id);

  try {
    let sessionID = state.sessionID;
    if (!sessionID) {
      const created = await apiCall<any>("session.create", {
        title: content.slice(0, 80) || "New session",
        ...(state.composer.agent ? { agent: state.composer.agent } : {}),
        // Pass the model explicitly only when the user picked it; otherwise let the server decide from the agent
        // config
        // (upstream: session.create({ agent: draftAgent ?? null, model: draftModel ?? null }))
        // 只有用户亲手挑过模型才显式传；否则交给服务端按 agent 的配置决定
        // （上游：session.create({ agent: draftAgent ?? null, model: draftModel ?? null })）
        ...(state.composer.modelPicked && state.composer.model ? { model: state.composer.model } : {}),
      });
      sessionID = asString(created?.id ?? created?.data?.id);
      if (!sessionID) throw new Error("server did not return a session id");
      setState({ sessionID, status: { ...state.status, [sessionID]: "running" } });
      void reloadSessions();
    }

    await apiCall("session.prompt", {
      sessionID,
      text: content,
      delivery: state.composer.delivery,
      ...(files.length
        ? { files: files.map((file) => ({ uri: file.uri, name: file.name, description: file.description, source: { type: "uri", uri: file.uri } })) }
        : {}),
      // 1.4.3: skills and agents attached through the @ menu are sent as structured mentions,
      // whose ranges point at the @xxx in the text so the server can highlight them and inject the skill content
      // 1.4.3：@ 菜单附加的技能与 agent 以「结构化 mention」发送，
      // mention 区间指向正文里的 @xxx，服务端据此高亮并注入技能内容
      ...(state.composer.skills.length
        ? {
            skills: state.composer.skills.map((skill) => ({
              id: skill.id,
              mention: mentionOf(content, `@${skill.id}`),
            })),
          }
        : {}),
      ...(agents.length ? { agents: agents.map((name) => ({ name, mention: mentionOf(content, `@${name}`) })) } : {}),
    });

    setState({ busy: true, composer: { ...getState().composer, skills: [] } });
    syncReported();
  } catch (error) {
    // Send failed: put the draft back into the composer so the user loses nothing
    // 发送失败：把草稿放回输入框，避免用户丢内容
    setState({
      messages: getState().messages.filter((message) => message.id !== draft.id),
      composer: { ...getState().composer, text: content, attachments: files },
      busy: false,
    });
    toast("error", `Send failed: ${(error as Error).message}`);
  }
}

export async function stop(): Promise<void> {
  const sessionID = getState().sessionID;
  if (!sessionID) return;
  try {
    await apiCall("session.interrupt", { sessionID });
  } catch (error) {
    toast("error", (error as Error).message);
  }
}

export async function compact(): Promise<void> {
  const sessionID = getState().sessionID;
  if (!sessionID) return;
  try {
    await apiCall("session.compact", { sessionID });
    toast("info", "Compacting session…");
  } catch (error) {
    toast("error", (error as Error).message);
  }
}

export async function revertTo(messageID: string): Promise<void> {
  const state = getState();
  const sessionID = state.sessionID;
  if (!sessionID) return;
  try {
    await apiCall("session.revert.stage", { sessionID, messageID });
    // Matches upstream Undo: after reverting, put that prompt back into the composer so it can be edited and
    // resent
    // 对齐上游 Undo：回退后把那条 prompt 放回输入框，改完直接再发
    const target = state.messages.find((message) => message.id === messageID);
    const prompt = target?.parts
      .filter((part) => part.kind === "text")
      .map((part) => part.text ?? "")
      .join("\n")
      .trim();
    if (prompt) setComposer({ text: prompt });
    toast("info", prompt ? "Revert staged — the prompt is back in the composer." : "Revert staged — send a message to apply, or clear the revert to keep changes.");
  } catch (error) {
    toast("error", (error as Error).message);
  }
}

// ---------------------------------------------------------------- permissions
// ---------------------------------------------------------------- 权限

export async function replyPermission(id: string, decision: "once" | "always" | "reject", message?: string): Promise<void> {
  const request = getState().permissions.find((item) => item.id === id);
  if (!request) return;
  setState({ permissions: getState().permissions.filter((item) => item.id !== id) });
  try {
    await apiCall("permission.reply", { sessionID: request.sessionID, requestID: id, decision, message });
  } catch (error) {
    toast("error", `Permission reply failed: ${(error as Error).message}`);
  }
}

// ---------------------------------------------------------------- composer
// ---------------------------------------------------------------- 输入框

/** Find the position of `@needle` in the text, used to report mention ranges to the server */
/** 在正文里找 `@needle` 的位置，用于给服务端回传 mention 区间 */
function mentionOf(text: string, needle: string): { start: number; end: number; text: string } | undefined {
  const start = text.indexOf(needle);
  if (start < 0) return undefined;
  return { start, end: start + needle.length, text: needle };
}

/** Attach a skill (called from the @ menu; repeated picks do not stack) */
/** 附加一个技能（@ 菜单选中时调用；重复选中不叠加） */
export function attachSkill(skill: { id: string; name: string }): void {
  const existing = getState().composer.skills;
  if (existing.some((item) => item.id === skill.id)) return;
  setComposer({ skills: [...existing, { id: skill.id, name: skill.name }] });
}

/** Remove an attached skill (the x on the chip) */
/** 移除已附加的技能（chip 上的 × ） */
export function removeSkill(id: string): void {
  setComposer({ skills: getState().composer.skills.filter((item) => item.id !== id) });
}

export function setComposer(patch: Partial<ComposerState>): void {
  setState({ composer: { ...getState().composer, ...patch } });
  syncReported();
}

export function setModel(model: ModelRef): void {
  // Remember that the user explicitly picked a model; only then may it override the model configured on the
  // agent
  // 记下「用户亲手挑过模型」，之后才允许它压过 agent 里配的 model
  setComposer({ model, modelPicked: true });
  const sessionID = getState().sessionID;
  if (sessionID) {
    // Optimistically update the model in the session list, otherwise the pill jumps back to the old value
    // before session.updated arrives (effectiveModel prefers the session's own model)
    // 乐观更新会话列表里的 model：否则在 session.updated 事件回来前，
    // 胶囊会先跳回旧值（effectiveModel 优先看会话自己）
    setState({
      sessions: getState().sessions.map((item) => (item.id === sessionID ? { ...item, model } : item)),
    });
    void apiCall("session.switchModel", { sessionID, model }).catch((error) => toast("error", (error as Error).message));
  } else {
    void hostCall("setModel", { model });
  }
}

export function setAgent(agent: string): void {
  // Same as upstream ih(): switching agents carries over the model configured for that agent;
  // when the agent has no model, fall back to the server default (otherwise the previous agent's model lingers
  // and
  // the pill shows something like SubQ Savant, which looks like the default model is missing).
  // 与上游 ih() 一致：切 agent 时把「该 agent 配的 model」带过去；
  // agent 没配 model 就落到服务端默认模型（否则会残留上一个 agent 的模型，
  // 胶囊显示成 SubQ Savant 之类，看起来像「没显示默认模型」）。
  const state = getState();
  const agentModel = state.agents.find((item) => item.id === agent)?.model;
  const exists = (model?: ModelRef) =>
    !!model && state.models.some((item) => item.id === model.id && (item.providerID ?? item.provider?.id) === model.providerID);
  const nextModel = [agentModel, state.defaultModel].find((model) => exists(model)) ?? agentModel ?? state.defaultModel;

  setComposer({ agent, ...(nextModel ? { model: nextModel } : {}) });
  const sessionID = state.sessionID;
  if (sessionID) {
    // Also update locally first so the pill does not flash the old agent / model before the event arrives
    // 同样先本地更新，避免胶囊在事件回来前闪回旧 agent / 旧模型
    setState({
      sessions: getState().sessions.map((item) =>
        item.id === sessionID ? { ...item, agent, ...(nextModel ? { model: nextModel } : {}) } : item,
      ),
    });
    void apiCall("session.switchAgent", { sessionID, agent })
      .then(() => (nextModel ? apiCall("session.switchModel", { sessionID, model: nextModel }) : undefined))
      .catch((error) => toast("error", (error as Error).message));
  } else {
    void hostCall("setAgent", { agent });
  }
}

export function addAttachment(attachment: Attachment): void {
  const exists = getState().composer.attachments.some((item) => item.uri === attachment.uri && JSON.stringify(item.range) === JSON.stringify(attachment.range));
  if (exists) return;
  setComposer({ attachments: [...getState().composer.attachments, attachment] });
}

export function removeAttachment(uri: string): void {
  setComposer({ attachments: getState().composer.attachments.filter((item) => item.uri !== uri) });
}

// ---------------------------------------------------------------- settings
// ---------------------------------------------------------------- 设置

export async function saveSetting(key: string, value: unknown): Promise<void> {
  // Apply locally first (optimistic), roll back on failure
  // 先本地生效（乐观），失败再回滚
  const previous = { ...getState().settings };
  setState({ settings: { ...previous, [key.replace("chat.", "") as keyof typeof previous]: value } as typeof previous });
  try {
    await hostCall("setSetting", { key, value });
  } catch (error) {
    setState({ settings: previous });
    toast("error", (error as Error).message);
  }
}

export async function toggleAutoApprove(enabled: boolean): Promise<void> {
  const sessionID = getState().sessionID;
  setState({ autoApprove: enabled });
  try {
    await hostCall("setAutoApprove", { sessionID: sessionID ?? "", enabled });
  } catch (error) {
    setState({ autoApprove: !enabled });
    toast("error", (error as Error).message);
  }
}

export function setPanel(panel: "chat" | "sessions" | "settings"): void {
  if (panel === "settings") currentPanelBeforeSettings = getState().panel === "sessions" ? "sessions" : "chat";
  setState({ panel });
}

export function closeSettings(): void {
  setState({ panel: currentPanelBeforeSettings });
}

export function setSettingsTab(tab: SettingsTab): void {
  // When switching pages reset the page filter to the global search term of the header (same as upstream)
  // 切页时把页内 Filter 重置为顶栏的全局搜索词（与上游一致）
  setState({ settingsTab: tab, settingsFilter: getState().settingsFilter });
}

export function setSettingsFilter(value: string): void {
  setState({ settingsFilter: value });
}

export async function toggleMcp(name: string, connected: boolean): Promise<void> {
  try {
    await apiCall(connected ? "mcp.disconnect" : "mcp.connect", { server: name });
    await refreshMcp();
  } catch (error) {
    toast("error", (error as Error).message);
  }
}

// ---------------------------------------------------------------- host commands
// ---------------------------------------------------------------- 宿主命令

async function onCommand(command: { name: string; [key: string]: any }): Promise<void> {
  switch (command.name) {
    case "newSession":
      newSession();
      break;
    case "openSession":
      // No sessionID from the host means go back home; do not stay in the previous session
      // 宿主没给 sessionID 时表示「回到首页」，不要留在上一个会话里
      if (command.sessionID) await selectSession(String(command.sessionID));
      else setState({ sessionID: undefined, messages: [], busy: false, panel: "chat" });
      break;
    case "restore":
      if (command.state?.sessionID) await selectSession(String(command.state.sessionID));
      break;
    case "collectState":
      replyResult(Number(command.requestID ?? 0), true, {
        sessionID: getState().sessionID,
        title: getState().sessions.find((session) => session.id === getState().sessionID)?.title,
        busy: getState().busy,
      });
      break;
    case "attachment":
      if (command.attachment) addAttachment(command.attachment as Attachment);
      break;
    case "attachments":
      for (const attachment of asArray<Attachment>(command.attachments)) addAttachment(attachment);
      break;
    case "ask": {
      if (command.attachments) {
        for (const attachment of asArray<Attachment>(command.attachments)) addAttachment(attachment);
      }
      await send(String(command.text ?? ""));
      break;
    }
    case "resync":
      await resync();
      break;
    case "focus":
      document.querySelector<HTMLTextAreaElement>("textarea.composer-input")?.focus();
      break;
    case "openSettings":
      setPanel("settings");
      break;
    case "sessionDeleted":
      if (getState().sessionID === command.sessionID) newSession();
      await reloadSessions();
      break;
    case "sessionArchived":
      await reloadSessions();
      if (getState().sessionID === command.sessionID) newSession();
      break;
  }
}

// ---------------------------------------------------------------- server events
// ---------------------------------------------------------------- 服务端事件

/**
 * Fetch usage once more after a turn ends (tokens / cost / finish / time.completed).
 *
 * Streaming events (session.text.* / tool.*) only carry the body; these fields only exist in message.list.
 * Without this the usage line never appears under the current session's messages and only shows up after a
 * plugin reload (which goes through message.list). Only usage fields are merged by id, the body is left alone
 * so freshly streamed content does not flicker.
 */
/**
 * 回合结束后补一次用量信息（tokens / cost / finish / time.completed）。
 *
 * 流式事件（session.text.* / tool.*）只带正文，这些字段只有 message.list 里才有；
 * 不补的话当前会话的消息底部不会出现用量行，得重开插件（走 message.list）才看得到。
 * 这里只按 id 合并用量字段，不动正文，避免刚刚流出来的内容闪一下。
 */
async function refreshMessageUsage(): Promise<void> {
  const sessionID = getState().sessionID;
  if (!sessionID) return;
  try {
    const response = await apiCall<{ data: any[] }>("message.list", { sessionID, limit: 20, order: "desc" });
    if (getState().sessionID !== sessionID) return;
    const fresh = new Map(asArray<any>(response?.data).map((raw) => normalizeMessage(raw)).map((message) => [message.id, message]));
    let changed = false;
    const messages = getState().messages.map((message) => {
      const source = fresh.get(message.id);
      if (!source || message.role !== "assistant" || !source.tokens) return message;
      changed = true;
      return {
        ...message,
        model: source.model ?? message.model,
        agent: source.agent ?? message.agent,
        tokens: source.tokens,
        cost: source.cost,
        finish: source.finish,
        time: source.time ?? message.time,
      };
    });
    if (changed) setState({ messages });
  } catch {
    /* usage only, do not bother the user on failure */
    /* 只是补用量，失败不打扰用户 */
  }
}

function applyServerEvent(type: string, data: any): void {
  const state = getState();
  const sessionID = asString(data?.sessionID);

  // Config file changes (agent / command / skill / model / provider / config) require reopening the catalog;
  // such events are global and carry no sessionID, so they must be handled before session filtering
  // 配置文件变更（agent / command / skill / model / provider / config）后必须重拉目录，
  // 这类事件是全局的、没有 sessionID，要放在会话过滤之前
  if (CATALOG_EVENT.test(type)) refreshCatalogSoon();

  // A subagent runs under its own sessionID, so its events are dropped by the session filter below.
  // But who is still running must be recorded in the global `running` map, otherwise the subagent card
  // shows a green check as soon as a tool call returns
  // 子会话（subagent）跑在自己的 sessionID 下，它的事件会被下面的会话过滤挡掉，
  // 但「谁还在跑」必须记到全局 running 表里，否则子会话卡片一看到工具调用返回就显示绿勾
  const runningPatch = applyRunning(state, { type, data });
  if (runningPatch) setState(runningPatch);

  // Events of other sessions only update the list and state, they never pollute the current conversation
  // 其他会话的事件只更新列表与状态，不污染当前对话
  if (sessionID && state.sessionID && sessionID !== state.sessionID) {
    if (type.startsWith("session.") && /created|updated|renamed|archived|usage/.test(type)) void refreshSessionsSoon();
    if (type === "permission.asked") {
      setState(applyEvent(state, { type, data }));
    }
    return;
  }

  // Once the server echoes the user message, drop the optimistic placeholder
  // 服务端回显用户消息后，移除乐观占位
  let next = state;
  if (type === "session.message.created" && asString(data?.message?.type) === "user") {
    next = { ...state, messages: state.messages.filter((message) => !message.id.startsWith("optimistic-")) };
  }
  const patch = applyEvent(next, { type, data });
  setState(patch);

  // Titles and activity state in the session list must follow along
  // 会话列表里的标题/活跃状态需要跟随
  if (/^session\.(created|updated|renamed|archived|unarchived|deleted|execution\.|idle)/.test(type)) void refreshSessionsSoon();
  // After a turn ends (idle / execution finished) fetch usage once more so the current session shows the usage
  // line
  // 回合结束（idle / execution 结束）后补一次用量，让当前会话也能显示底部用量行
  if (/^session\.(idle|execution\.(succeeded|failed|interrupted))$/.test(type)) void refreshMessageUsage();
  syncReported();
}

// ---------------------------------------------------------------- report host state
// ---------------------------------------------------------------- 上报宿主状态

let reportTimer = 0;
export function syncReported(): void {
  // Coalesce the high-frequency reports (dozens per second while streaming)
  // 合并高频上报（流式输出时每秒几十次）
  if (reportTimer) window.clearTimeout(reportTimer);
  reportTimer = window.setTimeout(() => {
    const state = getState();
    const title = state.sessions.find((session) => session.id === state.sessionID)?.title;
    const model = effectiveModel(state);
    reportState({
      sessionID: state.sessionID,
      title,
      busy: state.busy,
      agent: state.composer.agent,
      model: model?.id,
      pending: state.permissions.length,
      draft: { text: state.composer.text, model, agent: state.composer.agent },
    });
  }, 250);
}
