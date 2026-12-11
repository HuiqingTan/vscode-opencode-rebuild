/**
 * Editor context (upstream `Zt` plus the `ge` diagnostics formatter).
 *
 * Used for two things:
 * 1. the current file / selection pill above the composer, to attach context with one click
 * 2. the Add Selection to Chat and Fix Problems in File commands
 */
/**
 * 编辑器上下文（对应上游 `Zt` 函数 + `ge` 诊断格式化）。
 *
 * 用于两件事：
 *   1. 输入框上方的「当前文件 / 选区」胶囊，一键把上下文附到消息里
 *   2. 命令「Add Selection to Chat」「Fix Problems in File」构造附件
 */
import * as vscode from "vscode";
import type { Attachment, EditorContext } from "../protocol";

const MAX_SELECTION = 8000;

export function readEditorContext(relative: (file: string) => string): EditorContext | null {
  const editor = vscode.window.activeTextEditor;
  if (!editor) return null;
  const document = editor.document;
  const selection = editor.selection;
  const context: EditorContext = {
    path: document.uri.fsPath,
    relative: relative(document.uri.fsPath),
    languageId: document.languageId,
  };
  if (!selection.isEmpty) {
    let text = document.getText(selection);
    if (text.length > MAX_SELECTION) text = text.slice(0, MAX_SELECTION) + "\n… (truncated)";
    context.selection = {
      startLine: selection.start.line + 1,
      endLine: selection.end.line + 1,
      text,
    };
  }
  return context;
}

/** Selection to attachment (file scheme uri, the server can read by path) */
/** 选区 -> 附件（uri 用 file 协议，服务端可按路径读取） */
export function selectionAttachment(relative: (file: string) => string): Attachment | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.selection.isEmpty) return undefined;
  const document = editor.document;
  const name = relative(document.uri.fsPath);
  const startLine = editor.selection.start.line + 1;
  const endLine = editor.selection.end.line + 1;
  return {
    uri: document.uri.toString(),
    name: `${name}:${startLine}-${endLine}`,
    path: document.uri.fsPath,
    description: "selection",
    range: { startLine, endLine },
  };
}

/** File to attachment */
/** 文件 -> 附件 */
export function fileAttachment(uri: vscode.Uri, relative: (file: string) => string): Attachment {
  return {
    uri: uri.toString(),
    name: relative(uri.fsPath),
    path: uri.fsPath,
    description: "file",
  };
}

/** Turn diagnostics into prompt text for Fix Problems in File */
/** 把诊断转成提示文本，供「Fix Problems in File」使用 */
export function diagnosticsPrompt(document: vscode.TextDocument, limit = 50): string {
  const diagnostics = vscode.languages.getDiagnostics(document.uri).slice(0, limit);
  const rows = diagnostics.map((diagnostic) => {
    const severity =
      diagnostic.severity === vscode.DiagnosticSeverity.Error
        ? "error"
        : diagnostic.severity === vscode.DiagnosticSeverity.Warning
          ? "warning"
          : "info";
    return `- line ${diagnostic.range.start.line + 1}: ${severity}: ${diagnostic.message} (${diagnostic.source ?? "unknown"})`;
  });
  return [
    `Fix the following problems in ${vscode.workspace.asRelativePath(document.uri)}:`,
    ...rows,
  ].join("\n");
}
