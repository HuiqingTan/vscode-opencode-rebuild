/**
 * Automated reactions (upstream `Ve` / `mn`):
 * - auto approve permission requests (global or session switch)
 * - notify when a turn ends (configurable always / whenHidden / never)
 * - open the diff automatically when a session finishes (opencode.diff.autoOpen)
 * - forward server toasts and update prompts
 */
/**
 * 自动化响应（对应上游 `Ve` / `mn` 类）：
 *   - 自动批准权限请求（全局开关或会话级开关）
 *   - 回合结束后弹通知（可配置 always / whenHidden / never）
 *   - 会话结束自动打开 diff（opencode.diff.autoOpen）
 *   - 转发服务端 toast / 安装更新提示
 */
import * as vscode from "vscode";
import type { OpenCodeClient } from "@opencode/client";
import { errorMessage, log } from "../core/logger";
import { getSetting } from "../core/config";
import type { AutoApproveRegistry } from "../core/autoApprove";
import type { EventStream } from "../core/eventStream";
import type { Connection } from "../opencode/connection";
import type { WorkspaceScope } from "../core/workspace";
import { openSessionDiff, type DiffDocumentProvider } from "./diff";

const EDIT_TOOLS = new Set(["edit", "write", "patch", "multiedit", "apply_patch", "create"]);

export class Automation implements vscode.Disposable {
  private readonly disposables: vscode.Disposable[] = [];
  /** Last known "has changes" flag per session, so the diff is not opened twice */
  /** 每个会话最近一次「是否有改动」，避免重复打开 diff */
  private readonly dirty = new Set<string>();

  constructor(
    private readonly connection: Connection,
    private readonly stream: EventStream,
    private readonly workspace: WorkspaceScope,
    private readonly autoApprove: AutoApproveRegistry,
    private readonly diffProvider: DiffDocumentProvider,
    private readonly isVisible: () => boolean,
  ) {
    this.disposables.push(
      stream.onEvent((event) => void this.onEvent(event)),
      stream.onDidReconnect(() => {
        // Clear auto-approve state after a reconnect so approvals from the old session stop applying
        // 重连后清空自动批准状态，避免旧会话的放行继续生效
        this.autoApprove.clear();
        this.dirty.clear();
      }),
    );
  }

  private async onEvent(event: { type: string; data?: any }): Promise<void> {
    try {
      switch (event.type) {
        case "permission.asked":
          await this.onPermission(event.data);
          break;
        case "session.tool.called":
          if (EDIT_TOOLS.has(String(event.data?.tool ?? event.data?.name ?? ""))) {
            this.dirty.add(String(event.data?.sessionID ?? ""));
          }
          break;
        case "session.execution.succeeded":
        case "session.execution.failed":
        case "session.execution.interrupted":
          await this.onTurnEnd(event.type, event.data);
          break;
        case "tui.toast.show":
          if (event.data?.message) void vscode.window.showInformationMessage(String(event.data.message));
          break;
        case "installation.update-available":
          void vscode.window.showInformationMessage(
            `OpenCode ${event.data?.version ?? ""} is available. Run \`opencode upgrade\` to update.`,
          );
          break;
        default:
          break;
      }
    } catch (error) {
      log.warn(`automation handler failed for ${event.type}: ${errorMessage(error)}`);
    }
  }

  private async onPermission(data: any): Promise<void> {
    const sessionID = String(data?.sessionID ?? data?.permission?.sessionID ?? "");
    const requestID = String(data?.id ?? data?.requestID ?? data?.permission?.id ?? "");
    if (!sessionID || !requestID) return;
    const global = getSetting("autoApprove", false);
    if (!global && !this.autoApprove.isOn(sessionID)) return;

    const client = this.connection.client as OpenCodeClient | undefined;
    if (!client) return;
    await client.permission.reply({ sessionID, requestID, decision: "once" });
    log.info(`auto-approved permission ${requestID} in ${sessionID}`);
  }

  private async onTurnEnd(type: string, data: any): Promise<void> {
    const sessionID = String(data?.sessionID ?? "");
    if (!sessionID) return;

    // 1) completion notification
    // 1) 完成通知
    const notify = getSetting<"never" | "whenHidden" | "always">("notifications.onComplete", "whenHidden");
    if (notify === "always" || (notify === "whenHidden" && !this.isVisible())) {
      const failed = type === "session.execution.failed";
      const message = failed
        ? `OpenCode turn failed${data?.error ? `: ${String(data.error).slice(0, 120)}` : ""}`
        : type === "session.execution.interrupted"
          ? "OpenCode turn stopped"
          : "OpenCode finished";
      if (failed) void vscode.window.showWarningMessage(message);
      else void vscode.window.showInformationMessage(message);
    }

    // 2) files changed and automatic diff enabled
    // 2) 有文件改动且开启了自动 diff
    if (getSetting("diff.autoOpen", false) && this.dirty.has(sessionID) && !this.isVisible()) {
      this.dirty.delete(sessionID);
      const client = this.connection.client;
      if (!client) return;
      const directory = this.workspace.get();
      const result = await client.session.diff({ sessionID, location: { directory } } as any);
      const files = (result as any)?.data ?? result ?? [];
      if (Array.isArray(files) && files.length) {
        await openSessionDiff(this.diffProvider, { directory, sessionID }, files);
      }
    }
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
  }
}
