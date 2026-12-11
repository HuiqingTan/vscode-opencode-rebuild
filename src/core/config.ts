/**
 * Configuration reads.
 *
 * Key point (reverse-engineered): reads use `inspect()` and only take globalValue / defaultValue,
 * so workspace-level overrides cannot affect these machine/application scoped settings and
 * different workspaces on the same machine cannot fight over the server URL.
 */
/**
 * 配置读取。
 *
 * 关键点（逆向自上游）：读取时用 `inspect()` 只取 globalValue / defaultValue，
 * 这样 workspace 级的覆盖不会影响这些 machine/application 作用域的设置，
 * 避免同一台机器上不同工作区把服务地址改乱。
 */
import * as vscode from "vscode";
import type { ChatSettings } from "../protocol";

export function getSetting<T>(key: string, fallback: T): T {
  const info = vscode.workspace.getConfiguration("opencode").inspect<T>(key);
  return info?.globalValue ?? info?.defaultValue ?? fallback;
}

/** Settings the webview consumes live */
/** webview 会实时用到的设置集合 */
export function currentSettings(): ChatSettings {
  return {
    showReasoning: getSetting("chat.showReasoning", true),
    expandToolOutput: getSetting("chat.expandToolOutput", false),
    enterToSend: getSetting("chat.enterToSend", true),
    defaultDelivery: getSetting("chat.defaultDelivery", "steer"),
    includeActiveEditorContext: getSetting("chat.includeActiveEditorContext", true),
    autoApprove: getSetting("autoApprove", false),
    fontSize: getSetting("chat.fontSize", 13),
  };
}

/**
 * Whitelist of settings the webview may change, plus their validators.
 * Only safe, presentation-only switches belong here, so the front end cannot rewrite machine-level config such
 * as server.url.
 */
/**
 * 允许从 webview 直接修改的设置白名单及校验函数。
 * 只放进安全、纯展示类的开关，避免前端改到 server.url 之类的机器级配置。
 */
export const editableSettings: Record<string, (value: unknown) => boolean> = {
  "chat.showReasoning": (v) => typeof v === "boolean",
  "chat.expandToolOutput": (v) => typeof v === "boolean",
  "chat.enterToSend": (v) => typeof v === "boolean",
  "chat.includeActiveEditorContext": (v) => typeof v === "boolean",
  "chat.defaultDelivery": (v) => v === "steer" || v === "queue",
  "chat.fontSize": (v) => typeof v === "number" && Number.isInteger(v) && v >= 10 && v <= 24,
  autoApprove: (v) => typeof v === "boolean",
};
