/**
 * Tool call card (the ToolCall component of the upstream webview).
 *
 * Visual rules:
 * - collapsed shows only icon + tool name + key argument + status dot
 * - expanded shows the input JSON and the output text (long output is collapsed)
 * - states: pending (grey) / running (spinner) / completed (green) / error (red)
 */
/**
 * 工具调用卡片（对应上游 webview 的 ToolCall 组件）。
 *
 * 视觉规范：
 *   - 折叠态只显示「图标 + 工具名 + 关键参数 + 状态点」
 *   - 展开后显示输入 JSON 与输出文本（输出过长时折叠）
 *   - 状态：pending（灰）/running（转圈）/completed（绿）/error（红）
 */
import { useState } from "react";
import type { MessagePart } from "../types";
import { baseName, classNames, shortPath } from "../utils";
import { hostCall } from "../host";
import { isSubagentTool, SubagentCard } from "./SubagentCard";

/** Tool name -> codicon */
/** 工具名 -> codicon 图标 */
const ICONS: Record<string, string> = {
  read: "codicon-file-code",
  write: "codicon-edit",
  edit: "codicon-edit",
  patch: "codicon-diff",
  multiedit: "codicon-edit",
  bash: "codicon-terminal",
  shell: "codicon-terminal",
  grep: "codicon-search",
  glob: "codicon-files",
  list: "codicon-list-flat",
  webfetch: "codicon-globe",
  websearch: "codicon-search-fuzzy",
  task: "codicon-checklist",
  subagent: "codicon-hubot",
  todo: "codicon-checklist",
  lsp: "codicon-symbol-method",
  diagnostics: "codicon-warning",
};

interface Props {
  part: MessagePart;
  expand: boolean;
  directory: string;
}

export function ToolCard({ part, expand, directory }: Props) {
  const [open, setOpen] = useState(expand);
  // Child sessions (subagent / task) use a dedicated card: agent pill, tool call count, open the child session,
  // Prompt
  // 子会话（subagent / task）走专门的卡片：agent 胶囊、工具调用数、打开子会话、Prompt
  if (isSubagentTool(part.tool)) return <SubagentCard part={part} expand={expand} directory={directory} />;
  const state = part.state ?? {};
  const status = state.status ?? "pending";
  const running = status === "running" || status === "pending";
  const failed = status === "error" || status === "failed";

  const input = state.input;
  const title = state.title || summarizeInput(part.tool ?? "", input, directory);
  const output = normalizeOutput(state.output);
  const icon = ICONS[(part.tool ?? "").toLowerCase()] ?? "codicon-tools";

  return (
    <div className={classNames("tool-card", running && "running", failed && "failed")}>
      <button type="button" className="tool-head" onClick={() => setOpen(!open)}>
        <span className={classNames("codicon", running ? "codicon-loading codicon-modifier-spin" : icon)} />
        <span className="tool-name">{part.tool ?? "tool"}</span>
        {title ? <span className="tool-title" title={title}>{title}</span> : null}
        <span className={classNames("tool-status", status)}>{status}</span>
        <span className={classNames("codicon", open ? "codicon-chevron-up" : "codicon-chevron-down")} />
      </button>

      {open ? (
        <div className="tool-body">
          {input !== undefined ? (
            <div className="tool-section">
              <div className="tool-section-head">
                <span>Input</span>
                <button type="button" className="link-button" onClick={() => void hostCall("copyToClipboard", { text: formatJson(input) })}>
                  Copy
                </button>
              </div>
              <pre className="tool-pre">{formatJson(input)}</pre>
            </div>
          ) : null}
          {output ? (
            <div className="tool-section">
              <div className="tool-section-head">
                <span>Output</span>
                {looksLikePath(part.tool, state) ? (
                  <button type="button" className="link-button" onClick={() => void hostCall("openFile", { path: extractPath(state) })}>
                    Open file
                  </button>
                ) : null}
              </div>
              <pre className="tool-pre output">{truncate(output, 20000)}</pre>
            </div>
          ) : null}
          {state.error ? <div className="message-error">{state.error}</div> : null}
          {state.metadata && Object.keys(state.metadata).length ? (
            <div className="tool-section">
              <div className="tool-section-head"><span>Metadata</span></div>
              <pre className="tool-pre">{formatJson(state.metadata)}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function formatJson(value: unknown): string {
  if (typeof value === "string") {
    // some tools stream the input as a JSON string
    // 有些工具把 input 作为 JSON 字符串流式传过来
    try {
      return JSON.stringify(JSON.parse(value), null, 2);
    } catch {
      return value;
    }
  }
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function normalizeOutput(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item: any) => (typeof item === "string" ? item : item?.type === "text" ? item.text : item?.type === "file" ? `[file ${item.path ?? item.uri}]` : formatJson(item)))
      .join("\n");
  }
  return formatJson(value);
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text;
}

/** One-line summary while collapsed: prefer file path / command / query */
/** 折叠态的一行摘要：优先展示文件路径 / 命令 / 查询词 */
function summarizeInput(tool: string, input: any, directory: string): string {
  if (!input || typeof input !== "object") return typeof input === "string" ? truncate(input, 80) : "";
  const keys = ["filePath", "path", "filename", "file", "command", "pattern", "query", "url", "description", "prompt"];
  for (const key of keys) {
    const value = input[key];
    if (typeof value === "string" && value) {
      if (key === "filePath" || key === "path" || key === "filename" || key === "file") {
        return shortPath(value, directory) || baseName(value);
      }
      return truncate(value.replace(/\s+/g, " "), 90);
    }
  }
  return "";
}

function looksLikePath(tool: string | undefined, state: any): boolean {
  const name = (tool ?? "").toLowerCase();
  return ["read", "write", "edit", "patch"].includes(name) && Boolean(extractPath(state));
}

function extractPath(state: any): string {
  const input = state?.input;
  if (typeof input === "string") {
    try {
      const parsed = JSON.parse(input);
      return parsed.filePath ?? parsed.path ?? "";
    } catch {
      return "";
    }
  }
  return input?.filePath ?? input?.path ?? "";
}
