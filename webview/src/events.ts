/**
 * Event reducer (the big `case "session.xxx"` switch in upstream webview.js).
 *
 * Design: a pure function `applyEvent(state, event) -> Partial<State>` and the store merges the result.
 * Every field name tolerates several spellings (e.g. assistantMessageID / messageID) because the server has
 * renamed them across versions.
 */
/**
 * 事件归约器（对应上游 webview.js 中 `case "session.xxx"` 的那一大段 switch）。
 *
 * 设计：纯函数 `applyEvent(state, event) -> Partial<State>`，由 store 负责合并。
 * 所有字段名同时兼容几种可能的写法（例如 assistantMessageID / messageID），
 * 因为服务端在不同版本里改过名字。
 */
import type { ChatMessage, MessagePart, PermissionRequest, State, ToolState } from "./types";
import { asArray, asNumber, asString, pick } from "./utils";

type Patch = Partial<State>;

/**
 * Remove a session from the running table (return the same object when nothing changed, to avoid needless
 * renders)
 */
/** 从「正在运行」表里去掉一个会话（没变化时返回原对象，避免无谓重渲染） */
export function clearRunning(running: State["running"], sessionID: string): State["running"] {
  if (!running[sessionID]) return running;
  const next = { ...running };
  delete next[sessionID];
  return next;
}

/**
 * Global maintenance of the running table (the `running` map in the upstream webview store).
 *
 * A child session (subagent) runs under its own sessionID: its execution events do not belong to the current
 * session and the main reducer skips them (`isCurrent` false only affects busy), yet the child card must know
 * it is still running - because the subagent tool call itself turns completed as soon as dispatch succeeds and
 * judging by tool state alone would show a green check immediately.
 */
/**
 * 「正在运行」表的全局维护（对应上游 webview store 里的 `running` 表）。
 *
 * 子会话（subagent）是在自己的 sessionID 下跑的：它的 execution 事件不属于当前会话，
 * 主归约器会跳过（`isCurrent` 为 false 只影响 busy），但子会话卡片必须知道它还在跑——
 * 因为 subagent 工具调用本身在派发成功后就会变成 completed，只按工具状态判断会立刻显示绿勾。
 */
export function applyRunning(state: State, event: { type: string; data?: any }): Patch | undefined {
  const sessionID = asString(event.data?.sessionID);
  if (!sessionID) return undefined;
  if (event.type === "session.execution.started") {
    if (state.running[sessionID]) return undefined;
    return { running: { ...state.running, [sessionID]: true } };
  }
  if (/^session\.(execution\.(succeeded|failed|interrupted)|idle)$/.test(event.type)) {
    if (!state.running[sessionID]) return undefined;
    return { running: clearRunning(state.running, sessionID) };
  }
  return undefined;
}

// ---------------------------------------------------------------- message normalisation
// ---------------------------------------------------------------- 消息归一化

/** server content array -> front-end part array */
/** 服务端 content 数组 -> 前端 part 数组 */
export function normalizePart(raw: any, index: number): MessagePart {
  const type = asString(raw?.type) || "unknown";
  const id = asString(raw?.id) || `part-${index}`;
  switch (type) {
    case "text":
      return { id, kind: "text", text: asString(raw?.text) };
    case "reasoning":
      return { id, kind: "reasoning", text: asString(raw?.text) };
    case "tool":
      return {
        id,
        kind: "tool",
        tool: asString(raw?.name) || "tool",
        callID: id,
        state: normalizeToolState(raw?.state),
        // the child card needs the run duration (upstream `o.time.created`)
        // 子会话卡片要算运行时长（上游 `o.time.created`）
        time: raw?.time,
      };
    case "file":
      return {
        id,
        kind: "file",
        file: {
          path: asString(raw?.path ?? raw?.file),
          uri: asString(raw?.uri),
          name: asString(raw?.name ?? raw?.path ?? raw?.file),
          mime: asString(raw?.mime ?? raw?.mimeType),
        },
      };
    case "patch":
      return {
        id,
        kind: "patch",
        patch: {
          file: asString(raw?.file ?? raw?.path),
          patch: asString(raw?.patch ?? raw?.text),
          additions: asNumber(raw?.additions),
          deletions: asNumber(raw?.deletions),
          status: asString(raw?.status),
        },
      };
    case "error":
      return { id, kind: "error", text: asString(raw?.message ?? raw?.error ?? raw?.text) };
    case "step":
      return { id, kind: "step", text: asString(raw?.text ?? raw?.title) };
    default:
      return { id, kind: "unknown", text: typeof raw === "string" ? raw : "" };
  }
}

function normalizeToolState(raw: any): ToolState {
  if (!raw || typeof raw !== "object") return { status: "pending" };
  return {
    status: asString(raw.status) || "pending",
    input: raw.input,
    output: raw.content ?? raw.output,
    title: asString(raw.title),
    metadata: raw.metadata,
    error: raw.error ? asString(raw.error.message ?? raw.error) : undefined,
    time: raw.time,
  };
}

/** one session message from the server -> front-end ChatMessage */
/** 服务端一条 session 消息 -> 前端 ChatMessage */
export function normalizeMessage(raw: any): ChatMessage {
  const type = asString(raw?.type) || "assistant";
  const id = asString(raw?.id) || `msg-${Math.random().toString(36).slice(2)}`;
  const created = asNumber(pick(raw, "time.created") ?? raw?.time?.created, 0) || undefined;

  if (type === "user") {
    const parts: MessagePart[] = [];
    if (raw?.text) parts.push({ id: `${id}-text`, kind: "text", text: asString(raw.text) });
    for (const [index, file] of asArray<any>(raw?.files).entries()) {
      parts.push({
        id: `${id}-file-${index}`,
        kind: "file",
        file: {
          path: asString(file?.path ?? file?.uri),
          uri: asString(file?.uri),
          name: asString(file?.name ?? file?.path ?? file?.uri),
          mime: asString(file?.mime),
          range: file?.range,
        },
      });
    }
    return { id, role: "user", type, created, parts };
  }

  if (type === "assistant") {
    const parts = asArray<any>(raw?.content).map(normalizePart);
    return {
      id,
      role: "assistant",
      type,
      created,
      agent: asString(raw?.agent) || undefined,
      model: raw?.model,
      parts,
      error: raw?.error ? asString(raw.error.message ?? raw.error) : undefined,
      // for the hover footer: tokens / cost / finish time / truncation flag
      // 悬停 footer 用：tokens / cost / 结束时间 / 截断标记
      tokens: raw?.tokens ? {
        input: asNumber(raw.tokens.input),
        output: asNumber(raw.tokens.output),
        reasoning: asNumber(raw.tokens.reasoning),
        cache: { read: asNumber(raw.tokens.cache?.read), write: asNumber(raw.tokens.cache?.write) },
      } : undefined,
      cost: typeof raw?.cost === "number" ? raw.cost : undefined,
      finish: asString(raw?.finish) || undefined,
      time: {
        created,
        completed: asNumber(pick(raw, "time.completed") ?? raw?.time?.completed, 0) || undefined,
      },
    };
  }

  if (type === "shell") {
    return {
      id,
      role: "shell",
      type,
      created,
      parts: [
        {
          id: `${id}-cmd`,
          kind: "tool",
          tool: "shell",
          state: {
            status: asString(raw?.status) || "completed",
            input: { command: asString(raw?.command ?? raw?.text) },
            output: asString(raw?.output ?? raw?.text),
          },
        },
      ],
    };
  }

  if (type === "compaction") {
    return { id, role: "compaction", type, created, parts: [], note: `Compacted (${asString(raw?.status) || "done"})` };
  }

  if (type === "system" || type === "skill" || type === "synthetic" || type === "idle") {
    const text = asString(raw?.text ?? raw?.title ?? raw?.name);
    return { id, role: "system", type, created, parts: text ? [{ id: `${id}-t`, kind: "text", text }] : [], note: text || type };
  }

  if (type === "agent-switched") {
    return { id, role: "event", type, created, parts: [], note: `Agent: ${asString(raw?.agent)}` };
  }
  if (type === "model-switched") {
    return { id, role: "event", type, created, parts: [], note: `Model: ${asString(raw?.model?.id ?? raw?.model)}` };
  }

  return { id, role: "system", type, created, parts: [], note: type };
}

// ---------------------------------------------------------------- helpers
// ---------------------------------------------------------------- 工具函数

function clone(messages: ChatMessage[]): ChatMessage[] {
  return messages.slice();
}

function upsertMessage(messages: ChatMessage[], message: ChatMessage): ChatMessage[] {
  const index = messages.findIndex((item) => item.id === message.id);
  if (index === -1) return [...messages, message];
  const next = clone(messages);
  next[index] = message;
  return next;
}

function patchMessage(messages: ChatMessage[], id: string, patch: (message: ChatMessage) => ChatMessage): ChatMessage[] {
  const index = messages.findIndex((item) => item.id === id);
  if (index === -1) return messages;
  const next = clone(messages);
  next[index] = patch(next[index]);
  return next;
}

/** Make sure an assistant message exists (a streaming event may arrive before message.created) */
/** 保证某个 assistant 消息存在（流式事件可能先于 message.created 到达） */
function ensureAssistant(messages: ChatMessage[], id: string, created?: number): ChatMessage[] {
  if (messages.some((message) => message.id === id)) return messages;
  return [...messages, { id, role: "assistant", type: "assistant", created, parts: [] }];
}

/** Find or create the text or reasoning part with the given ordinal */
/** 在消息里找到/创建指定序号的文本或推理块 */
function appendDelta(messages: ChatMessage[], messageID: string, ordinal: number, delta: string, kind: "text" | "reasoning"): ChatMessage[] {
  return patchMessage(ensureAssistant(messages, messageID), messageID, (message) => {
    const parts = message.parts.slice();
    let target = parts[ordinal];
    if (!target || target.kind !== kind) {
      // locate a sibling part by ordinal, append one when missing
      // 用 ordinal 定位同类块，找不到就补一个
      const sameKind = parts.filter((part) => part.kind === kind);
      target = sameKind[ordinal] ?? { id: `${messageID}-${kind}-${ordinal}`, kind };
      if (!parts.includes(target)) parts.push(target);
      target.streaming = true;
    }
    const updated: MessagePart = { ...target, text: (target.text ?? "") + delta, streaming: true };
    const index = parts.indexOf(target);
    if (index >= 0) parts[index] = updated;
    return { ...message, parts };
  });
}

function patchTool(
  messages: ChatMessage[],
  messageID: string,
  callID: string,
  change: (state: ToolState, part: MessagePart) => MessagePart,
): ChatMessage[] {
  return patchMessage(ensureAssistant(messages, messageID), messageID, (message) => {
    const parts = message.parts.slice();
    let index = parts.findIndex((part) => part.kind === "tool" && part.callID === callID);
    if (index === -1) {
      parts.push({ id: callID, kind: "tool", tool: "tool", callID, state: { status: "pending" } });
      index = parts.length - 1;
    }
    parts[index] = change(parts[index].state ?? { status: "pending" }, parts[index]);
    return { ...message, parts };
  });
}

/** Extract readable text from the content array returned by a tool */
/** 从工具返回的 content 数组里提取可读文本 */
function toolOutputText(content: unknown): string {
  const items = asArray<any>(content);
  if (items.length === 0) return typeof content === "string" ? content : "";
  return items
    .map((item) => {
      if (typeof item === "string") return item;
      if (item?.type === "text") return asString(item.text);
      if (item?.type === "file") return `[file ${asString(item.path ?? item.uri)}]`;
      return "";
    })
    .filter(Boolean)
    .join("\n");
}

function patchSession(state: State, id: string, patch: (session: any) => any): Partial<State> {
  const sessions = state.sessions.map((session) => (session.id === id ? patch(session) : session));
  const archived = state.archivedSessions.map((session) => (session.id === id ? patch(session) : session));
  return { sessions, archivedSessions: archived };
}

// ---------------------------------------------------------------- main entry
// ---------------------------------------------------------------- 主入口

export function applyEvent(state: State, event: { type: string; data?: any }): Patch {
  const type = event.type;
  const data = event.data ?? {};
  const sessionID = asString(data.sessionID);

  // Only message events of the current session are handled here; session list and permission events are always
  // handled
  // 只处理当前会话的消息类事件；但会话列表/权限类事件一律处理
  const isCurrent = !state.sessionID || sessionID === state.sessionID;

  switch (type) {
    // ---------------- session metadata ----------------
    // ---------------- 会话元数据 ----------------
    case "session.created": {
      const session = data.session ?? data;
      if (!session?.id) return {};
      const exists = state.sessions.some((item) => item.id === session.id);
      return {
        sessions: exists ? state.sessions.map((item) => (item.id === session.id ? { ...item, ...session } : item)) : [session, ...state.sessions],
      };
    }
    case "session.updated":
    case "session.renamed":
    case "session.moved":
    case "session.agent.selected":
    case "session.model.selected":
    case "session.metadata.updated": {
      if (!sessionID) return {};
      const patch = data.session ?? data;
      return patchSession(state, sessionID, (session) => ({ ...session, ...patch }));
    }
    case "session.deleted": {
      if (!sessionID) return {};
      return {
        sessions: state.sessions.filter((session) => session.id !== sessionID),
        archivedSessions: state.archivedSessions.filter((session) => session.id !== sessionID),
        ...(state.sessionID === sessionID ? { sessionID: undefined, messages: [] } : {}),
      };
    }
    case "session.archived": {
      if (!sessionID) return {};
      const target = state.sessions.find((session) => session.id === sessionID);
      if (!target) return {};
      return {
        sessions: state.sessions.filter((session) => session.id !== sessionID),
        archivedSessions: [{ ...target, time: { ...target.time, archived: Date.now() } }, ...state.archivedSessions],
      };
    }
    case "session.unarchived": {
      if (!sessionID) return {};
      const target = state.archivedSessions.find((session) => session.id === sessionID);
      if (!target) return {};
      return {
        archivedSessions: state.archivedSessions.filter((session) => session.id !== sessionID),
        sessions: [target, ...state.sessions],
      };
    }
    case "session.usage.updated": {
      if (!sessionID) return {};
      return patchSession(state, sessionID, (session) => ({
        ...session,
        cost: data.cost ?? session.cost,
        tokens: data.tokens ?? session.tokens,
      }));
    }
    case "session.viewed": {
      if (!sessionID) return {};
      return patchSession(state, sessionID, (session) => ({
        ...session,
        time: { ...session.time, viewed: data.time ?? Date.now() },
      }));
    }

    // ---------------- whole messages ----------------
    // ---------------- 整条消息 ----------------
    case "session.message.created":
    case "session.message.updated": {
      if (!isCurrent) return {};
      const raw = data.message ?? data;
      if (!raw?.id) return {};
      return { messages: upsertMessage(state.messages, normalizeMessage(raw)) };
    }
    case "session.message.content.updated": {
      if (!isCurrent) return {};
      const messageID = asString(data.messageID ?? data.assistantMessageID);
      if (!messageID) return {};
      const parts = asArray<any>(data.content).map(normalizePart);
      return { messages: upsertMessage(state.messages, { id: messageID, role: "assistant", type: "assistant", parts }) };
    }

    // ---------------- text / reasoning streams ----------------
    // ---------------- 文本 / 推理流 ----------------
    case "session.text.started": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      if (!messageID) return {};
      return { messages: ensureAssistant(state.messages, messageID, event as any) };
    }
    case "session.text.delta": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      if (!messageID) return {};
      return { messages: appendDelta(state.messages, messageID, asNumber(data.ordinal), asString(data.delta), "text") };
    }
    case "session.text.ended": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      return {
        messages: patchMessage(state.messages, messageID, (message) => ({
          ...message,
          parts: message.parts.map((part) => (part.kind === "text" ? { ...part, streaming: false } : part)),
        })),
      };
    }
    case "session.reasoning.started": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      if (!messageID) return {};
      return { messages: ensureAssistant(state.messages, messageID) };
    }
    case "session.reasoning.delta": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      if (!messageID) return {};
      return { messages: appendDelta(state.messages, messageID, asNumber(data.ordinal), asString(data.delta), "reasoning") };
    }
    case "session.reasoning.ended": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      return {
        messages: patchMessage(state.messages, messageID, (message) => ({
          ...message,
          parts: message.parts.map((part) => (part.kind === "reasoning" ? { ...part, streaming: false } : part)),
        })),
      };
    }

    // ---------------- tool calls ----------------
    // ---------------- 工具调用 ----------------
    case "session.tool.input.started": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      const callID = asString(data.id ?? data.callID);
      if (!messageID || !callID) return {};
      return {
        messages: patchTool(state.messages, messageID, callID, (tool, part) => ({
          ...part,
          tool: asString(data.name) || part.tool,
          callID,
          state: { ...tool, status: "running", input: data.input ?? tool.input },
        })),
      };
    }
    case "session.tool.input.delta": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      const callID = asString(data.id ?? data.callID);
      return {
        messages: patchTool(state.messages, messageID, callID, (tool, part) => ({
          ...part,
          state: { ...tool, status: "running", input: asString(tool.input ?? "") + asString(data.delta) },
        })),
      };
    }
    case "session.tool.input.ended":
    case "session.tool.called": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      const callID = asString(data.id ?? data.callID);
      if (!messageID || !callID) return {};
      return {
        messages: patchTool(state.messages, messageID, callID, (tool, part) => ({
          ...part,
          tool: asString(data.name) || part.tool || "tool",
          callID,
          state: { ...tool, status: "running", input: data.input ?? tool.input },
        })),
      };
    }
    case "session.tool.progress": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      const callID = asString(data.id ?? data.callID);
      return {
        messages: patchTool(state.messages, messageID, callID, (tool, part) => ({
          ...part,
          state: { ...tool, metadata: data.metadata ?? tool.metadata, title: asString(data.title) || tool.title },
        })),
      };
    }
    case "session.tool.success":
    case "session.tool.durable": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      const callID = asString(data.id ?? data.callID);
      if (!messageID || !callID) return {};
      return {
        messages: patchTool(state.messages, messageID, callID, (tool, part) => ({
          ...part,
          state: {
            ...tool,
            status: "completed",
            output: data.content !== undefined ? toolOutputText(data.content) : tool.output,
            metadata: data.metadata ?? tool.metadata,
            time: { ...tool.time, end: Date.now() },
          },
        })),
      };
    }
    case "session.tool.failed": {
      if (!isCurrent) return {};
      const messageID = asString(data.assistantMessageID ?? data.messageID);
      const callID = asString(data.id ?? data.callID);
      return {
        messages: patchTool(state.messages, messageID, callID, (tool, part) => ({
          ...part,
          state: {
            ...tool,
            status: "error",
            error: asString(data.error?.message ?? data.error ?? data.message),
            output: data.content !== undefined ? toolOutputText(data.content) : tool.output,
          },
        })),
      };
    }

    // ---------------- execution state ----------------
    // ---------------- 执行状态 ----------------
    case "session.execution.started": {
      if (!sessionID) return {};
      return {
        status: { ...state.status, [sessionID]: "running" },
        busy: isCurrent ? true : state.busy,
        running: { ...state.running, [sessionID]: true },
      };
    }
    case "session.execution.succeeded":
    case "session.execution.failed":
    case "session.execution.interrupted":
    case "session.idle": {
      if (!sessionID) return {};
      return {
        status: { ...state.status, [sessionID]: "idle" },
        busy: isCurrent ? false : state.busy,
        running: clearRunning(state.running, sessionID),
      };
    }
    case "session.status": {
      if (!sessionID) return {};
      const status = asString(data.status) === "running" ? "running" : "idle";
      return { status: { ...state.status, [sessionID]: status }, busy: isCurrent ? status === "running" : state.busy };
    }

    // ---------------- compaction ----------------
    // ---------------- 压缩 ----------------
    case "session.compaction.started":
      return { busy: isCurrent ? true : state.busy };
    case "session.compaction.ended":
    case "session.compaction.failed": {
      if (!isCurrent) return {};
      const failed = type.endsWith("failed");
      return {
        busy: false,
        messages: [
          ...state.messages,
          {
            id: `compaction-${Date.now()}`,
            role: "compaction",
            parts: [],
            note: failed ? "Compaction failed" : "Session compacted",
          },
        ],
      };
    }

    // ---------------- permissions ----------------
    // ---------------- 权限 ----------------
    case "permission.asked": {
      const request: PermissionRequest = {
        id: asString(data.id),
        sessionID: asString(data.sessionID),
        action: asString(data.action),
        resources: asArray<string>(data.resources),
        details: asString(data.message),
        createdAt: Date.now(),
      };
      if (!request.id) return {};
      return { permissions: [...state.permissions.filter((item) => item.id !== request.id), request] };
    }
    case "permission.replied": {
      const id = asString(data.id ?? data.requestID);
      return { permissions: state.permissions.filter((item) => item.id !== id) };
    }

    // ---------------- MCP ----------------
    case "mcp.status.changed": {
      const name = asString(data.name ?? data.server);
      if (!name) return {};
      const status = asString(data.status?.status ?? data.status) || "disconnected";
      const rest = state.mcp.filter((server) => server.name !== name);
      return { mcp: [...rest, { name, status: { status: status as any, error: data.status?.error } }] };
    }

    default:
      return {};
  }
}
