/**
 * Child session (subagent / task tool call) card, aligned with upstream 1.4.3:
 *
 * collapsed: chevron + state icon + `agent` pill + description + [N tool calls] + -> Open + copy + status dot
 * expanded: Prompt (collapsible details) + the child session's output body
 *
 * Where the data comes from (verified against a live server):
 * - the tool name is `subagent` (older builds used `task`), input = { agent, description, prompt }
 * - the child session ID is not in input but in `state.metadata.sessionID`
 * - the child session's own messages need a separate `message.list` call to count tool calls and show
 * Thinking...
 */
/**
 * 子会话（subagent / task 工具调用）卡片，对齐上游 1.4.3：
 *
 *   折叠态：chevron + 状态图标 + `agent` 胶囊 + 描述 + [N tool calls] + → Open + ⧉ + 状态点
 *   展开态：Prompt（可折叠的 details）+ 子会话输出正文
 *
 * 关键数据来源（用真实服务核对过）：
 *   - 工具名是 `subagent`（老版本是 `task`），input = { agent, description, prompt }
 *   - 子会话 ID 不在 input 里，而在 `state.metadata.sessionID`
 *   - 子会话自己的消息要单独 `message.list` 拉一次，才能算「N tool calls」和「Thinking…」
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { MessagePart } from "../types";
import { apiCall, hostCall } from "../host";
import { selectSession } from "../actions";
import { getState, subscribe, useAppState } from "../store";
import { asArray, asString, classNames, formatDuration } from "../utils";
import { Markdown } from "./Markdown";

/** Tool names that render as a child session card */
/** 这些工具名在界面上要渲染成子会话卡片 */
export function isSubagentTool(name?: string): boolean {
  return name === "subagent" || name === "task";
}

function inputOf(part: MessagePart): Record<string, any> {
  const input = part.state?.input;
  if (typeof input === "string") {
    try {
      return JSON.parse(input);
    } catch {
      return {};
    }
  }
  return (input as Record<string, any>) ?? {};
}

export interface SubagentInfo {
  childID?: string;
  agent: string;
  description: string;
  prompt: string;
  running: boolean;
  started?: number;
}

/** Extract child session information from a tool call part (upstream `KS` + `np`) */
/** 从一个工具调用 part 里抽出子会话信息（对应上游 `KS` + `np`） */
export function subagentInfo(part: MessagePart): SubagentInfo {
  const input = inputOf(part);
  const metadata = (part.state?.metadata ?? {}) as Record<string, any>;
  const childID =
    metadata.sessionID ??
    metadata.sessionId ??
    metadata.childSessionID ??
    input.sessionID ??
    input.sessionId ??
    input.childSessionID ??
    input.session?.id;
  const status = part.state?.status;
  return {
    childID: typeof childID === "string" && childID ? childID : undefined,
    agent: String(input.subagent_type ?? input.agent ?? "subagent"),
    description: String(input.description ?? "Task"),
    prompt: typeof input.prompt === "string" ? input.prompt : "",
    running: status === "running" || status === "streaming",
    started: part.time?.created,
  };
}

/** Child session activity: number of tool calls plus what it is doing now (upstream `jh`) */
/** 子会话活跃度：工具调用数 + 当前正在做什么（对应上游 `jh`） */
export interface ChildActivity {
  tools: number;
  current?: { icon: string; label: string };
  started?: number;
  /** The child session is still running (its last message is neither idle nor a finished assistant message) */
  /** 子会话还在跑（最后一条不是 idle，也不是已完成的 assistant 消息） */
  live?: boolean;
}

const activityCache = new Map<string, ChildActivity>();

function looksRunning(status?: string): boolean {
  return status === "running" || status === "streaming";
}

async function fetchActivity(childID: string): Promise<ChildActivity> {
  const response = await apiCall<any>("message.list", { sessionID: childID, limit: 100, order: "desc" });
  const messages = asArray<any>(response?.data);
  let tools = 0;
  let current: ChildActivity["current"];
  let started: number | undefined;
  // desc order, walk backwards to get oldest to newest
  // desc 返回，倒着走一遍就得到「从早到晚」
  for (const raw of [...messages].reverse()) {
    const created = Number(raw?.time?.created);
    if (Number.isFinite(created) && (started === undefined || created < started)) started = created;
    for (const part of asArray<any>(raw?.content)) {
      if (part?.type === "tool") {
        tools += 1;
        if (looksRunning(part?.state?.status)) current = { icon: "tools", label: `Running ${part.name ?? "tool"}…` };
      } else if (part?.type === "reasoning" && part?.text && !looksRunning(part?.state?.status) && !part?.time?.completed) {
        current = { icon: "lightbulb", label: "Thinking…" };
      } else if (part?.type === "text" && part?.text) {
        current = { icon: "comment", label: "Writing…" };
      }
    }
  }
  // Do not show "what it is doing now" for a non-running last entry.
  // This also detects whether the child is still running: the server appends a `type: "idle"` message when a
  // session
  // idles and inserts events such as `agent-switched` in between, so skip them and look for the first meaningful
  // one
  // 最后一条不是 running 的，就别再显示「正在做什么」
  // 顺便判断子会话是否还在跑：服务端在会话空闲时会补一条 `type: "idle"` 的消息，
  // 中间还会插 `agent-switched` 之类的事件消息，所以要跳过它们找第一条「有意义」的
  let live = false;
  for (const message of messages) {
    const kind = asString(message?.type);
    if (kind === "idle") {
      live = false;
      break;
    }
    if (kind === "assistant") {
      live = !message?.time?.completed;
      break;
    }
  }
  const activity: ChildActivity = { tools, current: current && tools >= 0 ? current : undefined, started, live };
  return activity;
}

/** Read child activity: refresh every 2.5s while running, fetch the final value once it ends */
/** 读子会话活跃度：运行中每 2.5s 刷新一次，结束后拉一次终值 */
export function useChildActivity(childID?: string, running?: boolean): ChildActivity | undefined {
  const [activity, setActivity] = useState<ChildActivity | undefined>(() =>
    childID ? activityCache.get(childID) : undefined,
  );

  useEffect(() => {
    if (!childID) return;
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      let next: ChildActivity | undefined;
      try {
        next = await fetchActivity(childID);
        activityCache.set(childID, next);
        if (!cancelled) setActivity(next);
      } catch {
        /* if it cannot be fetched, just keep showing the card */
        /* 拉不到就算了，卡片照常显示 */
      }
      // events may be missed (for example the panel opened after the child had started), polling covers that
      // 事件丢了（例如面板是在子会话已经开始跑之后才打开的）就靠轮询兜底
      if (!cancelled && (running || next?.live)) timer = window.setTimeout(tick, 2500);
    };
    void tick();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [childID, running]);

  return activity;
}

/**
 * Whether a child session is running: the global table maintained from `session.execution.*` events
 * (upstream `state.running`). A subagent tool call turns its own state.status into completed as soon as
 * dispatch
 * succeeds, so tool state alone marks a still-running child as done (green check); this table must be
 * consulted too.
 */
/**
 * 子会话是否正在运行：服务端 `session.execution.*` 事件维护的全局表（上游 `state.running`）。
 * subagent 工具调用派发成功后自己的 state.status 就变成 completed，只看工具状态会把还在跑的子任务
 * 误判成已完成（显示绿勾），必须额外看这张表。
 */
function useChildRunning(childID?: string): boolean {
  return useSyncExternalStore(subscribe, () => Boolean(childID && getState().running[childID]), () => false);
}

/** Elapsed time ticks once per second (only while running) */
/** 「已跑多久」每秒钟走一格（只在运行中计时） */
function useElapsed(started: number | undefined, running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  if (!started) return 0;
  return Math.max(0, now - started);
}

function openSubagent(childID: string): void {
  void selectSession(childID);
}

function openSubagentInTab(childID: string): void {
  void hostCall("openInTab", { sessionID: childID });
}

interface Props {
  part: MessagePart;
  expand: boolean;
  directory: string;
  /** Compact styling when shown in the running tray */
  /** 显示在「运行中」托盘里时用紧凑样式 */
  compact?: boolean;
}

export function SubagentCard({ part, expand, compact }: Props) {
  const info = subagentInfo(part);
  const [open, setOpen] = useState(expand);
  // The tool call's own status may already be completed (subagent dispatch behaves that way), so "still running"
  // combines: tool state + the global running table + whether the child's last message finished the turn
  // 工具调用自己的状态可能一早就 completed（subagent 是派发型的），
  // 所以「还在跑」要综合：工具状态 + 全局 running 表 + 子会话最后一条消息是否收尾
  const childRunning = useChildRunning(info.childID);
  const activity = useChildActivity(info.childID, info.running || childRunning);
  const running = info.running || childRunning || Boolean(activity?.live);
  const started = activity?.started ?? info.started;
  const elapsed = useElapsed(started, running);
  const status = part.state?.status ?? "pending";
  const failed = status === "error" || status === "failed";
  const output = useMemo(() => normalizeOutput(part.state?.output), [part.state?.output]);
  const color = useMemo(() => agentColor(info.agent), [info.agent]);
  return (
    <div className={classNames("subagent-card", running && "running", failed && "failed", compact && "compact")}>
      <div className="subagent-head">
        <button type="button" className="subagent-toggle" onClick={() => setOpen(!open)} aria-expanded={open}>
          <span className={classNames("codicon", open ? "codicon-chevron-down" : "codicon-chevron-right")} />
          <span className="codicon codicon-hubot" />
          <span className="agent-pill" style={color ? ({ "--agent-color": color } as React.CSSProperties) : undefined}>
            {info.agent}
          </span>
          <span className="subagent-desc" title={info.description}>
            {truncate(info.description, 110)}
          </span>
        </button>

        <span className="spacer" />

        {activity && activity.tools > 0 ? (
          <span className="badge" title="Tool calls made by the subagent">
            {activity.tools} tool call{activity.tools === 1 ? "" : "s"}
          </span>
        ) : null}
        {running && elapsed > 0 ? <span className="muted small">{formatDuration(elapsed)}</span> : null}
        {info.childID ? (
          <>
            <button
              type="button"
              className="link-btn"
              title="Open the subagent session"
              onClick={() => openSubagent(info.childID!)}
            >
              <span className="codicon codicon-arrow-right" /> Open
            </button>
            <button
              type="button"
              className="icon-button tiny"
              title="Open the subagent session in a new tab"
              onClick={() => openSubagentInTab(info.childID!)}
            >
              <span className="codicon codicon-link-external" />
            </button>
          </>
        ) : null}
        {running ? (
          <span className="codicon codicon-loading codicon-modifier-spin" title="Subagent running" />
        ) : failed ? (
          <span className="codicon codicon-error err" title="Failed" />
        ) : (
          <span className="codicon codicon-pass-filled ok" title="Done" />
        )}
      </div>

      {running && activity?.current ? (
        <div className="subagent-activity">
          <span className={`codicon codicon-${activity.current.icon}`} />
          <span className="subagent-current">{activity.current.label}</span>
          {activity.tools > 0 ? <span className="muted small">· {activity.tools} tool calls</span> : null}
        </div>
      ) : null}

      {open ? (
        <div className="subagent-body">
          {info.prompt ? (
            <details className="task-prompt">
              <summary>Prompt</summary>
              <Markdown text={info.prompt} />
            </details>
          ) : null}
          {output ? <Markdown text={output} /> : running ? <div className="muted small">Working…</div> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Tray of running child sessions (upstream `.subagent-tray`) */
/** 运行中的子会话托盘（对应上游 `.subagent-tray`） */
export function SubagentTray({ messages }: { messages: { parts: MessagePart[] }[] }) {
  const [collapsed, setCollapsed] = useState(false);
  // The tray only holds running ones: besides tool state it must look at the child's own execution events (an
  // asynchronously dispatched subagent tool reports completed long before the child finishes)
  // 托盘只放「还在跑」的：工具状态之外，还要看子会话自己的执行事件（异步派发的 subagent 工具早就 completed 了）
  const runningMap = useAppState().running;
  const rows = useMemo(() => {
    const seen = new Set<string>();
    const list: MessagePart[] = [];
    for (const message of messages) {
      for (const part of message.parts) {
        if (part.kind !== "tool" || !isSubagentTool(part.tool)) continue;
        const info = subagentInfo(part);
        if (!info.childID || seen.has(info.childID)) continue;
        if (!info.running && !runningMap[info.childID]) continue;
        seen.add(info.childID);
        list.push(part);
      }
    }
    return list;
  }, [messages, runningMap]);

  if (rows.length === 0) return null;

  return (
    <div className="subagent-tray">
      <button
        type="button"
        className="subagent-tray-head"
        aria-expanded={!collapsed}
        onClick={() => setCollapsed(!collapsed)}
      >
        <span className={classNames("codicon", collapsed ? "codicon-chevron-right" : "codicon-chevron-down")} />
        <span className="codicon codicon-hubot" />
        <span>
          {rows.length} subagent{rows.length === 1 ? "" : "s"} running
        </span>
      </button>
      {collapsed ? null : (
        <div className="subagent-rows">
          {rows.map((part) => (
            <SubagentCard key={part.id} part={part} expand={false} directory="" compact />
          ))}
        </div>
      )}
    </div>
  );
}

function agentColor(agent: string): string | undefined {
  return getState().agents.find((item) => item.id === agent)?.color;
}

function normalizeOutput(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item: any) =>
        typeof item === "string" ? item : item?.type === "text" ? item.text : item?.type === "file" ? `[file ${item.path ?? item.uri}]` : "",
      )
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
