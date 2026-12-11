/**
 * Status bar (upstream `Fe`).
 *
 * Text follows the state:
 * connecting -> "$(loading~spin) OpenCode"
 * connected -> "$(sparkle) OpenCode" (becomes "$(loading~spin) OpenCode - <title>" while busy)
 * error -> "$(warning) OpenCode"
 * It also maintains the command enablement context keys: opencode.started / opencode.connected / opencode.busy
 */
/**
 * 状态栏（对应上游 `Fe` 类）。
 *
 * 文本随状态变化：
 *   connecting -> "$(loading~spin) OpenCode"
 *   connected  -> "$(sparkle) OpenCode"（忙碌时变成 "$(loading~spin) OpenCode — <标题>"）
 *   error      -> "$(warning) OpenCode"
 * 同时维护命令可用性上下文键：opencode.started / opencode.connected / opencode.busy
 */
import * as vscode from "vscode";
import type { ConnectionState } from "../protocol";
import { getSetting } from "../core/config";

export interface StatusSnapshot {
  title?: string;
  busy?: boolean;
  pending?: number;
}

export class StatusBar implements vscode.Disposable {
  private readonly item: vscode.StatusBarItem;
  private state: ConnectionState = { status: "connecting" };
  private snapshot: StatusSnapshot = {};
  private shown = false;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor() {
    this.item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.item.command = "opencode.focus";
    this.item.name = "OpenCode";
    this.subscriptions.push(this.item);
    this.render();
  }

  get visible(): boolean {
    return this.shown;
  }

  setConnection(state: ConnectionState): void {
    this.state = state;
    void vscode.commands.executeCommand("setContext", "opencode.started", true);
    void vscode.commands.executeCommand("setContext", "opencode.connected", state.status === "connected");
    this.render();
  }

  setSnapshot(snapshot: StatusSnapshot): void {
    this.snapshot = snapshot;
    void vscode.commands.executeCommand("setContext", "opencode.busy", Boolean(snapshot.busy));
    this.render();
  }

  private render(): void {
    const enabled = getSetting("statusBar.enabled", true);
    if (!enabled) {
      this.item.hide();
      this.shown = false;
      return;
    }

    const title = this.snapshot.title?.trim();
    switch (this.state.status) {
      case "connected":
        this.item.text = this.snapshot.busy
          ? `$(loading~spin) OpenCode${title ? ` — ${truncate(title, 40)}` : ""}`
          : `$(sparkle) OpenCode`;
        break;
      case "error":
        this.item.text = "$(warning) OpenCode";
        break;
      default:
        this.item.text = "$(loading~spin) OpenCode";
        break;
    }

    const tooltip = new vscode.MarkdownString();
    tooltip.appendMarkdown(`**OpenCode**\n\n`);
    tooltip.appendMarkdown(`状态：${this.state.status}\n\n`);
    if (this.state.url) tooltip.appendMarkdown(`服务：\`${this.state.url}\`\n\n`);
    if (this.state.version) tooltip.appendMarkdown(`版本：${this.state.version}\n\n`);
    if (this.state.message) tooltip.appendMarkdown(`信息：${this.state.message}\n\n`);
    if (this.snapshot.pending) tooltip.appendMarkdown(`待处理请求：${this.snapshot.pending}\n\n`);
    tooltip.appendMarkdown(`点击打开对话`);
    this.item.tooltip = tooltip;
    this.item.show();
    this.shown = true;
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}

function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + "…" : text;
}
