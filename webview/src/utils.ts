/** A set of pure helper functions (the small helpers scattered through the upstream webview). */
/** 一组纯函数工具（对应上游 webview 里散落的小助手）。 */

/**
 * Try several field names in order and return the first non-empty value (the server renames fields between
 * versions)
 */
/** 依次尝试多个字段名，返回第一个非空值（服务端字段在不同版本里会改名） */
export function pick<T = unknown>(source: unknown, ...keys: string[]): T | undefined {
  if (!source || typeof source !== "object") return undefined;
  for (const key of keys) {
    const value = (source as Record<string, unknown>)[key];
    if (value !== undefined && value !== null) return value as T;
  }
  return undefined;
}

export function asString(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined || value === null) return "";
  return String(value);
}

export function asNumber(value: unknown, fallback = 0): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function asArray<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : [];
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Relative time: just now / 3m / 2h / 5d */
/** 相对时间：刚刚 / 3m / 2h / 5d */
export function relativeTime(timestamp?: number): string {
  if (!timestamp) return "";
  const diff = Date.now() - timestamp;
  if (diff < 60_000) return "now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  return `${Math.floor(diff / 86_400_000)}d`;
}

/** 12100 -> "12.1k" */
export function compactNumber(value?: number): string {
  if (!value) return "0";
  if (value < 1000) return String(value);
  if (value < 1_000_000) return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)}k`;
  return `${(value / 1_000_000).toFixed(1)}M`;
}

export function formatCost(usd?: number): string {
  if (!usd) return "";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

/** Elapsed time: 850ms / 4.3s / 1m 12s (upstream ci()) */
/** 耗时：850ms / 4.3s / 1m 12s（对应上游 ci()） */
export function formatDuration(ms?: number): string {
  if (!ms || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  return `${Math.floor(seconds / 60)}m ${Math.round(seconds % 60)}s`;
}

/** File name (Windows and POSIX separators both handled) */
/** 文件名（兼容 Windows 与 POSIX 分隔符） */
export function baseName(file: string): string {
  const normalized = file.replace(/\\/g, "/");
  return normalized.slice(normalized.lastIndexOf("/") + 1) || file;
}

/** Strip the working directory prefix to get a shorter display path */
/** 去掉工作目录前缀，得到更短的展示路径 */
export function shortPath(file: string, directory: string): string {
  const normalized = file.replace(/\\/g, "/");
  const root = directory.replace(/\\/g, "/").replace(/\/$/, "");
  if (root && normalized.startsWith(root + "/")) return normalized.slice(root.length + 1);
  return normalized;
}

export function uid(prefix = "id"): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

export function classNames(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

/** Insert text into the composer while keeping the caret where possible */
/** 让输入框尽量保持光标位置地插入文本 */
export function insertAtSelection(textarea: HTMLTextAreaElement, text: string): { value: string; caret: number } {
  const start = textarea.selectionStart ?? textarea.value.length;
  const end = textarea.selectionEnd ?? start;
  const value = textarea.value.slice(0, start) + text + textarea.value.slice(end);
  return { value, caret: start + text.length };
}
