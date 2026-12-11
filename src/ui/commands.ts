/**
 * Command registration (the registerCommand set inside upstream `Sn` / `ye`).
 *
 * Names map one to one onto contributes.commands in package.json.
 * Convention: every command resolves the client first (throws when disconnected, reported through
 * errorMessage).
 */
/**
 * 命令注册（对应上游 `Sn` / `ye` 函数里的 registerCommand 集合）。
 *
 * 命名与 package.json 的 contributes.commands 一一对应。
 * 约定：所有命令都先拿到 client（未连接时抛错，用 errorMessage 统一提示）。
 */
import * as vscode from "vscode";
import * as path from "node:path";
import { errorMessage, log } from "../core/logger";
import type { AutoApproveRegistry } from "../core/autoApprove";
import type { EventStream } from "../core/eventStream";
import type { LastChoice } from "../core/lastChoice";
import type { WorkspaceScope } from "../core/workspace";
import type { Connection } from "../opencode/connection";
import type { DiffDocumentProvider } from "./diff";
import type { ChatViews } from "./chatManager";
import type { StatusBar } from "./statusBar";
import type { Terminals } from "./terminals";
import { diagnosticsPrompt, selectionAttachment } from "./editorContext";
import { openSessionDiff } from "./diff";

export interface CommandDeps {
  context: vscode.ExtensionContext;
  connection: Connection;
  stream: EventStream;
  workspace: WorkspaceScope;
  views: ChatViews;
  status: StatusBar;
  terminals: Terminals;
  diff: DiffDocumentProvider;
  lastChoice: LastChoice;
  autoApprove: AutoApproveRegistry;
  restartServer: () => Promise<void>;
}

export function registerCommands(deps: CommandDeps): vscode.Disposable[] {
  const { connection, workspace, views, terminals } = deps;
  const register = (id: string, handler: (...args: any[]) => unknown) =>
    vscode.commands.registerCommand(id, async (...args: any[]) => {
      try {
        return await handler(...args);
      } catch (error) {
        const message = errorMessage(error);
        log.warn(`command ${id} failed: ${message}`);
        void vscode.window.showErrorMessage(`OpenCode: ${message}`);
        return undefined;
      }
    });

  /** Session ID of the currently active webview */
  /** 当前活跃 webview 的会话 ID */
  const activeSession = (): string | undefined => views.active()?.session;

  return [
    // ------------------------------------------------------------ open / focus
    // ------------------------------------------------------------ 打开 / 聚焦
    register("opencode.focus", () => views.showSidebar()),
    register("opencode.newSession", async () => {
      await views.showSidebar();
      views.active()?.command("newSession");
    }),
    register("opencode.openInTab", () => {
      const sessionID = activeSession();
      views.openInTab(sessionID ? { sessionID } : {});
    }),
    register("opencode.openSession", async (sessionID?: string) => {
      const picked = sessionID ?? (await pickSession(deps));
      if (picked) views.openSession(picked, true);
    }),
    register("opencode.openSessionInTab", async (sessionID?: string) => {
      const picked = sessionID ?? (await pickSession(deps));
      if (picked) views.openInTab({ sessionID: picked });
    }),
    register("opencode.moveToSidebar", async (sessionID?: string) => {
      const picked = sessionID ?? activeSession() ?? (await pickSession(deps));
      if (picked) await views.moveToSidebar(picked);
    }),
    register("opencode.pickSession", async () => {
      const picked = await pickSession(deps);
      if (picked) views.openSession(picked, views.active()?.session !== undefined);
    }),
    register("opencode.sessions", async () => {
      const picked = await pickSession(deps);
      if (picked) views.openSession(picked, true);
    }),

    // ------------------------------------------------------------ session actions
    // ------------------------------------------------------------ 会话操作
    register("opencode.renameSession", async (sessionID?: string) => {
      const id = sessionID ?? activeSession();
      if (!id) return;
      const client = await connection.ready();
      const info = await client.session.get({ sessionID: id, location: { directory: workspace.get() } } as any);
      const title = await vscode.window.showInputBox({
        title: "Rename session",
        value: info.title ?? "",
        prompt: "New title",
      });
      if (title === undefined) return;
      await client.session.update({ sessionID: id, title, location: { directory: workspace.get() } } as any);
      deps.stream.restart();
    }),
    register("opencode.deleteSession", async (sessionID?: string) => {
      const id = sessionID ?? activeSession() ?? (await pickSession(deps));
      if (!id) return;
      const answer = await vscode.window.showWarningMessage("Delete this OpenCode session permanently?", { modal: true }, "Delete");
      if (answer !== "Delete") return;
      const client = await connection.ready();
      await client.session.remove({ sessionID: id, location: { directory: workspace.get() } } as any);
      views.active()?.command("sessionDeleted", { sessionID: id });
    }),
    register("opencode.archiveSession", async (sessionID?: string) => {
      const id = sessionID ?? activeSession();
      if (!id) return;
      const client = await connection.ready();
      await client.session.update({ sessionID: id, archived: true, location: { directory: workspace.get() } } as any);
      views.active()?.command("sessionArchived", { sessionID: id });
    }),
    register("opencode.unarchiveSession", async (sessionID?: string) => {
      const id = sessionID ?? (await pickSession(deps, true));
      if (!id) return;
      const client = await connection.ready();
      await client.session.update({ sessionID: id, archived: false, location: { directory: workspace.get() } } as any);
      void vscode.window.showInformationMessage("Session restored.");
    }),
    register("opencode.forkSession", async (sessionID?: string) => {
      const id = sessionID ?? activeSession();
      if (!id) return;
      const client = await connection.ready();
      const forked = await client.session.fork({ sessionID: id, location: { directory: workspace.get() } } as any);
      const newID = (forked as any)?.id ?? (forked as any)?.data?.id;
      if (newID) views.openSession(newID, true);
    }),
    register("opencode.exportSession", async (sessionID?: string) => {
      const id = sessionID ?? activeSession();
      if (!id) throw new Error("no active session");
      const client = await connection.ready();
      const data: any = await client.experimental.session.export({ sessionID: id });
      const target = await vscode.window.showSaveDialog({
        title: "Export OpenCode session",
        defaultUri: vscode.Uri.file(path.join(workspace.get(), `opencode-session-${id.slice(0, 8)}.json`)),
        filters: { JSON: ["json"] },
      });
      if (!target) return;
      const fs = await import("node:fs/promises");
      await fs.writeFile(target.fsPath, JSON.stringify(data?.data ?? data, null, 2), "utf8");
      void vscode.window.showInformationMessage(`Session exported to ${path.basename(target.fsPath)}`);
    }),
    register("opencode.importSession", async () => {
      const client = await connection.ready();
      const picked = await vscode.window.showOpenDialog({ filters: { JSON: ["json"] }, canSelectMany: false });
      if (!picked?.length) return;
      const fs = await import("node:fs/promises");
      const data = JSON.parse(await fs.readFile(picked[0].fsPath, "utf8"));
      const created: any = await client.experimental.session.import({ data, location: { directory: workspace.get() } } as any);
      const id = created?.data?.id ?? created?.id;
      if (id) views.openSession(String(id), true);
    }),
    register("opencode.compact", async (sessionID?: string) => {
      const id = sessionID ?? activeSession();
      if (!id) return;
      const client = await connection.ready();
      await client.session.compact({ sessionID: id, location: { directory: workspace.get() } } as any);
    }),
    register("opencode.interrupt", async (sessionID?: string) => {
      const id = sessionID ?? activeSession();
      if (!id) {
        void vscode.window.showInformationMessage("OpenCode: nothing is running.");
        return;
      }
      const client = await connection.ready();
      await client.session.interrupt({ sessionID: id } as any);
    }),
    register("opencode.revertToMessage", async (sessionID?: string, messageID?: string) => {
      const id = sessionID ?? activeSession();
      if (!id || !messageID) throw new Error("revert requires a session and message id");
      const client = await connection.ready();
      await client.session.revert.stage({ sessionID: id, messageID, location: { directory: workspace.get() } } as any);
    }),

    // ------------------------------------------------------------ model / agent
    // ------------------------------------------------------------ 模型 / Agent
    register("opencode.switchModel", async () => {
      const client = await connection.ready();
      const models = await client.model.list({ location: { directory: workspace.get() } });
      const picked = await vscode.window.showQuickPick(
        models.data.map((model: any) => ({
          label: model.name ?? model.id,
          description: `${model.providerID ?? model.provider?.id ?? ""}${model.cost ? ` · $${model.cost.input}/M in` : ""}`,
          ref: { id: model.id, providerID: model.providerID ?? model.provider?.id, variant: model.variant },
        })),
        { title: "Select model", matchOnDescription: true },
      );
      if (!picked) return;
      const sessionID = activeSession();
      if (sessionID) {
        await client.session.switchModel({ sessionID, model: picked.ref, location: { directory: workspace.get() } } as any);
      }
      deps.lastChoice.setDraft({ model: picked.ref });
      views.broadcast({ type: "lastChoice", choice: deps.lastChoice.getDraft() });
    }),
    register("opencode.switchAgent", async () => {
      const client = await connection.ready();
      const agents = await client.agent.list({ location: { directory: workspace.get() } });
      const picked = await vscode.window.showQuickPick(
        agents.data.map((agent: any) => ({ label: agent.name, description: agent.mode ?? "", detail: agent.description, name: agent.name })),
        { title: "Select agent" },
      );
      if (!picked) return;
      const sessionID = activeSession();
      if (sessionID) {
        await client.session.switchAgent({ sessionID, agent: picked.name, location: { directory: workspace.get() } } as any);
      }
      deps.lastChoice.setDraft({ agent: picked.name });
      views.broadcast({ type: "lastChoice", choice: deps.lastChoice.getDraft() });
    }),
    register("opencode.cycleAgent", async () => {
      const client = await connection.ready();
      const agents = await client.agent.list({ location: { directory: workspace.get() } });
      const primary = agents.data.filter((agent: any) => agent.mode !== "subagent");
      if (primary.length < 2) {
        void vscode.window.showInformationMessage("OpenCode: no other primary agents configured.");
        return;
      }
      const current = deps.lastChoice.getDraft().agent;
      const index = Math.max(0, primary.findIndex((agent: any) => agent.name === current));
      const next = primary[(index + 1) % primary.length];
      const sessionID = activeSession();
      if (sessionID) {
        await client.session.switchAgent({ sessionID, agent: next.name, location: { directory: workspace.get() } } as any);
      }
      deps.lastChoice.setDraft({ agent: next.name });
      void vscode.window.setStatusBarMessage(`OpenCode agent: ${next.name}`, 3000);
    }),

    // ------------------------------------------------------------ context attachments
    // ------------------------------------------------------------ 上下文附件
    register("opencode.addSelection", async () => {
      const attachment = selectionAttachment((file) => workspace.relative(file));
      if (!attachment) {
        void vscode.window.showInformationMessage("OpenCode: select some code first.");
        return;
      }
      await views.showSidebar();
      views.active()?.command("attachment", { attachment });
    }),
    register("opencode.addFile", async (...args: any[]) => {
      // uri comes from the explorer context menu; fall back to a picker when absent
      // 从资源管理器右键传入 uri，没传就弹选择框
      const uri: vscode.Uri | undefined = args[0] instanceof vscode.Uri ? args[0] : undefined;
      const picked = uri ?? (await vscode.window.showOpenDialog({ canSelectMany: false }))?.[0];
      if (!picked) return;
      await views.showSidebar();
      views.active()?.command("attachment", {
        attachment: { uri: picked.toString(), name: workspace.relative(picked.fsPath), path: picked.fsPath, description: "file" },
      });
    }),
    register("opencode.explainSelection", async () => {
      const attachment = selectionAttachment((file) => workspace.relative(file));
      if (!attachment) return;
      await views.showSidebar();
      views.active()?.command("ask", {
        text: "Explain the selected code.",
        attachments: [attachment],
      });
    }),
    register("opencode.fixDiagnostics", async (...args: any[]) => {
      const uri: vscode.Uri | undefined = args[0] instanceof vscode.Uri ? args[0] : vscode.window.activeTextEditor?.document.uri;
      if (!uri) return;
      const document = await vscode.workspace.openTextDocument(uri);
      await views.showSidebar();
      views.active()?.command("ask", {
        text: diagnosticsPrompt(document),
        attachments: [{ uri: uri.toString(), name: workspace.relative(uri.fsPath), path: uri.fsPath, description: "diagnostics" }],
      });
    }),

    // ------------------------------------------------------------ change review
    // ------------------------------------------------------------ 变更查看
    register("opencode.showSessionDiff", async (sessionID?: string) => {
      const id = sessionID ?? activeSession();
      if (!id) throw new Error("no active session");
      const client = await connection.ready();
      const directory = workspace.get();
      const files: any = await client.session.diff({ sessionID: id, location: { directory } } as any);
      await openSessionDiff(deps.diff, { directory, sessionID: id }, files?.data ?? files ?? []);
    }),
    register("opencode.showVcsDiff", async () => {
      const client = await connection.ready();
      const directory = workspace.get();
      // Workspace (VCS) level diff: opencode computes the uncommitted changes itself
      // 工作区（VCS）层面的 diff：opencode 会自己算出未提交改动
      await vscode.commands.executeCommand("workbench.view.scm");
      const status = await client.vcs.status({ location: { directory } } as any);
      log.info(`vcs status: ${JSON.stringify(status).slice(0, 400)}`);
    }),

    // ------------------------------------------------------------ terminal / browser
    // ------------------------------------------------------------ 终端 / 浏览器
    register("opencode.openTui", () => terminals.openTui()),
    register("opencode.newPty", () => terminals.newPty()),
    register("opencode.attachPty", () => terminals.pickAndAttach()),
    register("opencode.openWebUi", async () => {
      const url = terminals.webUrl();
      if (!url) throw new Error("not connected");
      await vscode.env.openExternal(vscode.Uri.parse(url));
    }),

    // ------------------------------------------------------------ connection and config
    // ------------------------------------------------------------ 连接与配置
    register("opencode.reconnect", async () => {
      await connection.reconnect();
      deps.stream.restart();
    }),
    register("opencode.restartServer", () => deps.restartServer()),
    register("opencode.reloadConfig", async () => {
      const client = await connection.ready();
      await client.location.reload();
      deps.stream.restart();
      void vscode.window.showInformationMessage("OpenCode configuration reloaded.");
    }),
    register("opencode.showLogs", () => log.show()),
    register("opencode.diagnostics", () => vscode.commands.executeCommand("opencode.diagnostics.report")),
    register("opencode.openSettings", () => views.active()?.command("openSettings") ?? vscode.commands.executeCommand("workbench.action.openSettings", "opencode")),
    register("opencode.connectProvider", async () => {
      const client = await connection.ready();
      const providers = await client.provider.list({ location: { directory: workspace.get() } });
      const picked = await vscode.window.showQuickPick(
        (providers.data ?? []).map((provider: any) => ({
          label: provider.name ?? provider.id,
          description: provider.id,
          detail: provider.env?.length ? `env: ${provider.env.join(", ")}` : undefined,
        })),
        { title: "Connect a provider" },
      );
      if (picked) {
        views.active()?.command("openSettings", { tab: "providers", provider: picked.description });
      }
    }),
    register("opencode.cycleSession", () => cycleSession(deps, 1)),
    register("opencode.cycleSessionBack", () => cycleSession(deps, -1)),
    register("opencode.runCommand", async () => {
      const client = await connection.ready();
      const commands = await client.command.list({ location: { directory: workspace.get() } });
      const picked = await vscode.window.showQuickPick(
        (commands.data ?? []).map((command: any) => ({ label: `/${command.name}`, description: command.description, name: command.name })),
        { title: "Run an OpenCode command" },
      );
      if (!picked) return;
      const sessionID = activeSession();
      if (!sessionID) {
        void vscode.window.showWarningMessage("OpenCode: start a session first.");
        return;
      }
      await client.session.command({ sessionID, command: picked.name, arguments: "", location: { directory: workspace.get() } } as any);
    }),
  ];
}

/** Session picker */
/** 会话选择器 */
async function pickSession(deps: CommandDeps, archived = false): Promise<string | undefined> {
  const client = await deps.connection.ready();
  const directory = deps.workspace.get();
  const sessions = await client.session.list({
    location: { directory },
    limit: 50,
    order: "desc",
    archived,
  } as any);
  const items = (sessions.data ?? []).map((session: any) => ({
    label: session.title || "(untitled)",
    description: new Date(session.time?.updated ?? session.time?.created ?? Date.now()).toLocaleString(),
    detail: session.id,
    id: session.id,
    busy: Boolean(session.time?.busy && !session.time?.idle),
  }));
  if (items.length === 0) {
    void vscode.window.showInformationMessage("OpenCode: no sessions yet.");
    return undefined;
  }
  const picked = await vscode.window.showQuickPick(items, { title: "OpenCode sessions", matchOnDescription: true });
  return picked?.id;
}

/** Cycle through the session list */
/** 在会话列表中循环切换 */
async function cycleSession(deps: CommandDeps, delta: number): Promise<void> {
  const client = await deps.connection.ready();
  const sessions = await client.session.list({
    location: { directory: deps.workspace.get() },
    limit: 20,
    order: "desc",
  } as any);
  const ids: string[] = (sessions.data ?? []).map((session: any) => session.id);
  if (ids.length < 2) return;
  const current = deps.views.active()?.session;
  const index = current ? ids.indexOf(current) : -1;
  const next = ids[(index + (delta > 0 ? 1 : ids.length - 1)) % ids.length];
  deps.views.openSession(next, true);
}
