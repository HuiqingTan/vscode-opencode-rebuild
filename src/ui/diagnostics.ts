/**
 * Diagnostics report (upstream diagnostics command).
 *
 * When a user files a bug, this is what matters: version, connection mode, service process, IDE bridge state,
 * recent logs.
 * The report opens in an untitled Markdown document so it can be pasted into an issue directly.
 */
/**
 * 诊断报告（对应上游 diagnostics 命令）。
 *
 * 用户报 bug 时最需要的信息：版本、连接方式、服务进程、IDE 桥状态、最近日志。
 * 报告输出到一个未保存的 Markdown 文档，方便直接复制到 issue。
 */
import * as vscode from "vscode";
import * as os from "node:os";
import { recentLogs } from "../core/logger";
import { detectBinary } from "../opencode/binary";
import { readServiceRecord, serviceStatePath } from "../opencode/service";
import type { Connection } from "../opencode/connection";
import type { McpBridge } from "./mcpBridge";
import type { WorkspaceScope } from "../core/workspace";

export async function showDiagnosticsReport(options: {
  context: vscode.ExtensionContext;
  connection: Connection;
  workspace: WorkspaceScope;
  bridge: McpBridge;
}): Promise<void> {
  const { context, connection, workspace, bridge } = options;
  const pkg = context.extension.packageJSON as { version?: string; name?: string };

  const binary = await detectBinary().catch((error) => ({ path: `unresolved: ${String(error)}`, version: undefined }));
  const record = await readServiceRecord();
  const settings = vscode.workspace.getConfiguration("opencode");

  const lines: string[] = [];
  lines.push(`# OpenCode diagnostics`, "");
  lines.push(`- Extension: ${pkg.name ?? "vscode-opencode"} ${pkg.version ?? ""}`);
  lines.push(`- VS Code: ${vscode.version} (${vscode.env.appName} ${vscode.env.appHost})`);
  lines.push(`- OS: ${os.type()} ${os.release()} ${os.arch()} (node ${process.versions.node})`);
  lines.push(`- Workspace: \`${workspace.get()}\``);
  lines.push(`- Folders: ${workspace.all().map((dir) => `\`${dir}\``).join(", ")}`);
  lines.push("");
  lines.push(`## Connection`);
  lines.push(`- status: **${connection.state.status}**`);
  lines.push(`- mode: ${settings.get("server.mode")} (effective: ${connection.state.mode ?? "-"})`);
  lines.push(`- url: \`${connection.state.url ?? "-"}\``);
  lines.push(`- server version: ${connection.state.version ?? "-"}`);
  if (connection.state.message) lines.push(`- message: ${connection.state.message}`);
  lines.push("");
  lines.push(`## CLI`);
  lines.push(`- path: \`${binary.path}\``);
  lines.push(`- version: ${binary.version ?? "-"}`);
  lines.push("");
  lines.push(`## Service`);
  lines.push(`- state file: \`${serviceStatePath()}\``);
  lines.push("```json");
  lines.push(JSON.stringify(record ?? null, null, 2));
  lines.push("```");
  lines.push("");
  lines.push(`## IDE MCP bridge`);
  lines.push(`- status: ${bridge.status}`);
  lines.push(`- name: ${bridge.serverName}`);
  lines.push(`- tool calls: ${bridge.callCount}`);
  lines.push("");
  lines.push(`## Recent log`);
  lines.push("```");
  lines.push(...recentLogs(150));
  lines.push("```");

  const document = await vscode.workspace.openTextDocument({ language: "markdown", content: lines.join("\n") });
  await vscode.window.showTextDocument(document, { preview: false });
}
