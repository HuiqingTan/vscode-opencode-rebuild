/**
 * Extension entry point (upstream `Tn`/activate plus the activate/deactivate exports at the end of the
 * module).
 *
 * Wiring order matters:
 * logger -> workspace -> connection -> eventStream -> diff provider
 * -> lastChoice -> terminals -> chat views -> status bar
 * -> automation -> mcp bridge -> commands
 * connect() runs asynchronously afterwards; the event stream and the IDE MCP bridge start once it succeeds.
 */
/**
 * 扩展入口（对应上游 `Tn`/activate + 模块末尾的 activate/deactivate 导出）。
 *
 * 组件装配顺序很关键：
 *   logger -> workspace -> connection -> eventStream -> diff provider
 *          -> lastChoice -> terminals -> chat views -> status bar
 *          -> automation -> mcp bridge -> commands
 * 装配完成后再异步 connect()，连接成功后启动事件流与 IDE MCP 桥。
 */
import * as vscode from "vscode";
import * as path from "node:path";
import { createLogger, log, errorMessage } from "./core/logger";
import { WorkspaceScope } from "./core/workspace";
import { AutoApproveRegistry } from "./core/autoApprove";
import { EventStream } from "./core/eventStream";
import { LastChoice } from "./core/lastChoice";
import { Connection } from "./opencode/connection";
import { DiffDocumentProvider } from "./ui/diff";
import { ChatViews } from "./ui/chatManager";
import { StatusBar } from "./ui/statusBar";
import { Terminals } from "./ui/terminals";
import { Automation } from "./ui/automation";
import { McpBridge } from "./ui/mcpBridge";
import { registerCommands } from "./ui/commands";
import { showDiagnosticsReport } from "./ui/diagnostics";
import { currentSettings } from "./core/config";
import { resetBinaryCache, resolveBinary } from "./opencode/binary";
import type { ReportedState } from "./protocol";

let active: { dispose(): void } | undefined;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const output = createLogger(context);
  const workspace = new WorkspaceScope(context);
  const logFile = path.join(context.globalStorageUri.fsPath, "logs", "service.log");

  const connection = new Connection(context, logFile);
  const stream = new EventStream(connection);
  const diffProvider = new DiffDocumentProvider();
  const autoApprove = new AutoApproveRegistry();
  const lastChoice = new LastChoice(context, workspace, connection);
  const terminals = new Terminals(connection, () => workspace.get(), () => resolveBinary());
  const status = new StatusBar();

  // The view manager needs most dependencies, so build a lazily resolved dependency object first
  // 视图管理器需要大部分依赖，先构造一个「延迟解析」的依赖对象
  const views: ChatViews = new ChatViews(
    {
      context,
      connection,
      stream,
      workspace,
      lastChoice,
      autoApprove,
      diff: diffProvider,
      terminals,
      isVisible: (): boolean => views.anyVisible(),
    },
    context,
  );

  const automation = new Automation(
    connection,
    stream,
    workspace,
    autoApprove,
    diffProvider,
    () => views.anyVisible(),
  );
  const bridge = new McpBridge(connection, workspace);

  // UI state reported by the front end -> status bar / tab title
  // 前端上报的界面状态 -> 状态栏 / 标签页标题
  views.onState((_controller: unknown, state: ReportedState) => {
    status.setSnapshot({ title: state.title, busy: state.busy, pending: state.pending });
  });

  const restartServer = async () => {
    log.info("restarting OpenCode server…");
    await connection.stopService().catch(() => {});
    connection.killChild();
    await connection.connect();
    stream.restart();
    await bridge.refresh();
  };

  const commands = registerCommands({
    context,
    connection,
    stream,
    workspace,
    views,
    status,
    terminals,
    diff: diffProvider,
    lastChoice,
    autoApprove,
    restartServer,
  });

  const diagnostics = vscode.commands.registerCommand("opencode.diagnostics.report", () =>
    showDiagnosticsReport({ context, connection, workspace, bridge }),
  );

  // Connection state changes: status bar, MCP bridge, front end
  // 连接状态变化：状态栏、MCP 桥、前端
  context.subscriptions.push(
    connection.onDidChange(async (state) => {
      status.setConnection(state);
      views.pushConnection(state);
      await bridge.refresh();
    }),
    stream.onDidReconnect(() => {
      void bridge.refresh();
      views.broadcast({ type: "command", command: { name: "resync" } });
    }),
    // Config changes: push settings, rebuild the MCP bridge, reconnect when needed
    // 配置变化：推送设置、重建 MCP 桥、必要时重连
    vscode.workspace.onDidChangeConfiguration(async (event) => {
      if (!event.affectsConfiguration("opencode")) return;
      if (event.affectsConfiguration("opencode.binaryPath")) resetBinaryCache();
      views.pushSettings();
      await bridge.refresh();
      const reconnectKeys = [
        "opencode.server.mode",
        "opencode.server.url",
        "opencode.server.username",
        "opencode.binaryPath",
      ];
      if (reconnectKeys.some((key) => event.affectsConfiguration(key))) {
        await connection.reconnect();
        stream.restart();
      }
    }),
    // Workspace directory changes
    // 工作区目录变化
    workspace.onDidChange((directory) => {
      views.broadcast({ type: "directory", directory, lastChoice: lastChoice.getDraft() });
      views.pushDirectories(workspace.all());
      void bridge.refresh();
    }),
    { dispose: () => diffProvider.dispose() },
  );

  // Register the virtual document scheme (used by diffs)
  // 注册虚拟文档协议（diff 用）
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(DiffDocumentProvider.scheme, diffProvider),
  );

  context.subscriptions.push(
    output,
    workspace,
    connection,
    stream,
    lastChoice,
    terminals,
    status,
    views,
    automation,
    bridge,
    diagnostics,
    ...commands,
  );

  active = { dispose: () => void 0 };
  status.setConnection(connection.state);

  // First connection (does not block activation: the sidebar must still open and show the error)
  // 首次连接（不阻塞激活：失败也要让侧边栏能打开并显示错误）
  void (async () => {
    await connection.connect().catch((error) => log.error(`initial connect failed: ${errorMessage(error)}`));
    stream.start();
    await bridge.refresh();
    status.setSnapshot({});
    log.info(`activated (settings: ${JSON.stringify(currentSettings())})`);
  })();
}

export function deactivate(): void {
  // Note: the shared background service (service mode) is deliberately left running for the TUI and desktop
  // clients
  // 注意：共享后台服务（service 模式）故意不停止，TUI/桌面端还要继续用
  active?.dispose();
  active = undefined;
}
