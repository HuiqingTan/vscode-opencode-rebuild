/**
 * Global state container (the `ua` store plus the `k(selector)` hook in upstream webview.js).
 *
 * Upstream uses an external store with useSyncExternalStore and the same is kept here:
 * - setState merges the patch and notifies subscribers
 * - useAppState() returns the whole state (few components, re-rendering the tree is fast enough)
 * - key UI state (panel, search term) is persisted to vscode.setState so it survives reopening the view
 */
/**
 * 全局状态容器（对应上游 webview.js 里的 `ua` store + `k(selector)` 钩子）。
 *
 * 上游用的是「外部 store + useSyncExternalStore」，这里保持一致：
 *   - setState 合并 patch 并通知订阅者
 *   - useAppState() 返回整个状态（组件数量不多，整树重渲染足够快）
 *   - 关键 UI 状态（面板、搜索词）持久化到 vscode.setState，重开视图后能恢复
 */
import { useSyncExternalStore } from "react";
import type { State, Toast } from "./types";
import { vscode } from "./host";

const PERSIST_KEY = "opencode.ui";

const initial: State = {
  ready: false,
  surface: "sidebar",
  directory: "",
  directories: [],
  settings: {
    showReasoning: true,
    expandToolOutput: false,
    enterToSend: true,
    defaultDelivery: "steer",
    includeActiveEditorContext: true,
    autoApprove: false,
    fontSize: 13,
  },
  connection: { status: "connecting" },
  sessions: [],
  archivedSessions: [],
  parents: {},
  messages: [],
  agents: [],
  models: [],
  commands: [],
  skills: [],
  permissions: [],
  mcp: [],
  mcpTemplates: [],
  busy: false,
  status: {},
  running: {},
  composer: { text: "", attachments: [], skills: [], delivery: "steer" },
  panel: "chat",
  settingsTab: "general",
  settingsFilter: "",
  sessionSearch: "",
  toasts: [],
  editorContext: null,
  autoApprove: false,
  scrollNonce: 0,
};

function restore(): Partial<State> {
  try {
    const stored = vscode.getState() as { panel?: State["panel"]; settingsTab?: State["settingsTab"] } | undefined;
    if (stored) return { panel: stored.panel ?? "chat", settingsTab: stored.settingsTab ?? "general" };
  } catch {
    /* ignore corrupted persisted state */
    /* 忽略损坏的持久化状态 */
  }
  return {};
}

export let state: State = { ...initial, ...restore() };

const subscribers = new Set<() => void>();

export function getState(): State {
  return state;
}

export function setState(patch: Partial<State> | ((current: State) => Partial<State>)): void {
  const next = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...next };
  // persist lightweight UI state
  // 持久化轻量 UI 状态
  try {
    vscode.setState({ panel: state.panel, settingsTab: state.settingsTab });
  } catch {
    /* ignore */
  }
  for (const subscriber of subscribers) subscriber();
}

export function subscribe(subscriber: () => void): () => void {
  subscribers.add(subscriber);
  return () => subscribers.delete(subscriber);
}

export function useAppState(): State {
  return useSyncExternalStore(subscribe, getState, getState);
}

let toastID = 0;
export function toast(kind: Toast["kind"], text: string, ttl = 4000): void {
  const id = ++toastID;
  setState({ toasts: [...state.toasts, { id, kind, text }] });
  if (ttl > 0) {
    window.setTimeout(() => setState({ toasts: state.toasts.filter((item) => item.id !== id) }), ttl);
  }
}

export function dismissToast(id: number): void {
  setState({ toasts: state.toasts.filter((item) => item.id !== id) });
}

/** Convenience selectors (so components do not repeat null checks) */
/** 便捷选择器（避免组件里重复写空判断） */
export function currentSession() {
  return state.sessions.find((session) => session.id === state.sessionID);
}
