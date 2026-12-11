/**
 * Communication with the extension host (the `V` / `E` objects in the upstream webview).
 *
 * Protocol:
 * host -> front end: init / command / event / connection / result / ...
 * front end -> host: ready / state / call / result
 *
 * `call` replies are matched by id; a 30s timeout rejects, so the UI never hangs on loading.
 */
/**
 * 与扩展宿主通信（对应上游 webview 里的 `V` / `E` 对象）。
 *
 * 协议：
 *   宿主 -> 前端：init / command / event / connection / result / ...
 *   前端 -> 宿主：ready / state / call / result
 *
 * `call` 的返回值通过 id 匹配；超时 30s 主动 reject，避免 UI 卡在 loading。
 */
import type { HostMessage } from "./types";

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

export const vscode = acquireVsCodeApi();

const pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void; timer: number }>();
let nextID = 1;

type Listener = (message: HostMessage) => void;
const listeners = new Set<Listener>();

window.addEventListener("message", (event) => {
  const message = event.data as HostMessage;
  if (!message || typeof message !== "object") return;
  if (message.type === "result") {
    const entry = pending.get(message.id);
    if (entry) {
      window.clearTimeout(entry.timer);
      pending.delete(message.id);
      if (message.ok) entry.resolve(message.data);
      else entry.reject(Object.assign(new Error(message.error?.message ?? "RPC failed"), message.error ?? {}));
    }
    return;
  }
  for (const listener of listeners) listener(message);
});

export function onHostMessage(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Call an extension host capability (host.*) */
/** 调用扩展宿主能力（host.*） */
export function hostCall<T = unknown>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  return call("host", method, args);
}

/** Call the OpenCode server SDK (constrained by the host whitelist) */
/** 调用 OpenCode 服务端 SDK（受宿主白名单约束） */
export function apiCall<T = unknown>(method: string, args: Record<string, unknown> = {}): Promise<T> {
  return call("api", method, args);
}

function call<T>(target: "host" | "api", method: string, args: Record<string, unknown>): Promise<T> {
  const id = nextID++;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error(`${target}:${method} timed out`));
    }, 30_000);
    pending.set(id, { resolve, reject, timer });
    vscode.postMessage({ type: "call", id, target, method, args });
  });
}

/** Report UI state (the host uses it for the status bar and tab title) */
/** 上报界面状态（宿主用它更新状态栏、标签页标题） */
export function reportState(state: {
  sessionID?: string;
  title?: string;
  busy?: boolean;
  agent?: string;
  model?: string;
  pending?: number;
  draft?: { text?: string; model?: unknown; agent?: string };
}): void {
  vscode.postMessage({ type: "state", ...state });
}

/** Reply to a reverse request (host collectState) */
/** 反向请求（宿主 collectState）的回包 */
export function replyResult(id: number, ok: boolean, data?: unknown): void {
  vscode.postMessage({ type: "result", id, ok, data });
}

export function notifyReady(): void {
  vscode.postMessage({ type: "ready" });
}
