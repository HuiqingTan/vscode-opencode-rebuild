/**
 * Logging: writes to both the VS Code LogOutputChannel and an in-memory ring buffer.
 * The ring buffer feeds the report produced by OpenCode: Show Diagnostics.
 */
/**
 * 日志：同时写入 VS Code 的 LogOutputChannel 和内存环形缓冲区。
 * 内存缓冲区用于「OpenCode: Show Diagnostics」生成的诊断报告。
 */
import * as vscode from "vscode";

const MAX_LINES = 500;
const lines: string[] = [];
let channel: vscode.LogOutputChannel | undefined;

export function createLogger(context: vscode.ExtensionContext): vscode.LogOutputChannel {
  // The second argument log:true marks this as a structured log channel (users can change its level)
  // 第二个参数 log:true 表示这是结构化日志通道（可被用户调整日志级别）
  channel = vscode.window.createOutputChannel("OpenCode", { log: true });
  context.subscriptions.push(channel);
  return channel;
}

function remember(line: string): void {
  lines.push(line);
  // Ring buffer: drop the oldest line once the cap is reached
  // 环形缓冲：超过上限丢弃最早的一行
  if (lines.length > MAX_LINES) lines.shift();
}

export const log = {
  info(message: string, ...args: unknown[]): void {
    remember(`[info] ${message}`);
    channel?.info(message, ...args);
  },
  warn(message: string, ...args: unknown[]): void {
    remember(`[warn] ${message}`);
    channel?.warn(message, ...args);
  },
  error(message: string, ...args: unknown[]): void {
    remember(`[error] ${message}`);
    channel?.error(message, ...args);
  },
  debug(message: string, ...args: unknown[]): void {
    if (channel && channel.logLevel !== vscode.LogLevel.Off && channel.logLevel <= vscode.LogLevel.Debug) {
      remember(`[debug] ${message}`);
    }
    channel?.debug(message, ...args);
  },
  show(): void {
    channel?.show();
  },
};

/** Return the last n log lines (used by the diagnostics report) */
/** 取最近 n 行日志（诊断报告用） */
export function recentLogs(n = 100): string[] {
  return lines.slice(-n);
}

/** Turn any thrown value into one readable line */
/** 把任意异常转成可读的一行文本 */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message || error.name;
  if (typeof error === "object" && error && "message" in error) {
    return String((error as { message: unknown }).message);
  }
  return String(error);
}

/** Tiny debounce (upstream uses it for editor selection changes broadcast to the webview) */
/** 简易防抖（上游用于编辑器选区变化 → 广播给 webview） */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let timer: NodeJS.Timeout | undefined;
  return (...args: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}
