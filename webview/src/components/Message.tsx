/**
 * Message rendering (the Message / AssistantMessage / ToolCall components of the upstream webview).
 *
 * Structure:
 * <Message>
 * |- user message: bubble on the right + attachment chips + hover "revert to here"
 * |- assistant message: avatar/model + several parts
 * | |- reasoning -> collapsible thinking
 * | |- text -> Markdown
 * | |- tool -> ToolCard (input/output/state)
 * | |- file/patch -> file card, click to open diff / file
 * +- system / compaction message: small centred hint
 */
/**
 * 消息渲染（对应上游 webview 的 Message / AssistantMessage / ToolCall 组件）。
 *
 * 结构：
 *   <Message>
 *     ├─ 用户消息：右侧气泡 + 附件胶囊 + 悬停「回滚到此」
 *     ├─ 助手消息：头像/模型 + 若干 part
 *     │    ├─ reasoning  -> 可折叠的「思考过程」
 *     │    ├─ text       -> Markdown
 *     │    ├─ tool       -> ToolCard（输入/输出/状态）
 *     │    ├─ file/patch -> 文件卡片，可点击打开 diff / 文件
 *     └─ 系统/压缩消息：居中的小提示
 */
import { useEffect, useState } from "react";
import { Markdown } from "./Markdown";
import { ToolCard } from "./ToolCard";
import type { ChatMessage, MessagePart, ModelRef } from "../types";
import { baseName, classNames, compactNumber, formatCost, formatDuration, shortPath } from "../utils";
import { hostCall } from "../host";
import { revertTo } from "../actions";

interface Props {
  message: ChatMessage;
  directory: string;
  showReasoning: boolean;
  expandToolOutput: boolean;
  isLast: boolean;
  streaming: boolean;
}

export function Message({ message, directory, showReasoning, expandToolOutput, streaming }: Props) {
  if (message.role === "user") return <UserMessage message={message} directory={directory} />;
  if (message.role === "system" || message.role === "compaction" || message.role === "event") {
    return <NoticeMessage message={message} />;
  }
  if (message.role === "shell") {
    return (
      <div className="message assistant">
        <div className="message-body">
          {message.parts.map((part) => (
            <ToolCard key={part.id} part={part} expand={expandToolOutput} directory={directory} />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className={classNames("message", "assistant", streaming && "is-streaming")}>
      <div className="message-gutter">
        <span className="avatar assistant-avatar" title={message.agent ?? "assistant"}>
          {(message.agent ?? "A").slice(0, 1).toUpperCase()}
        </span>
      </div>
      <div className="message-body">
        {message.parts.map((part) => (
          <PartView
            key={part.id}
            part={part}
            directory={directory}
            showReasoning={showReasoning}
            expandToolOutput={expandToolOutput}
          />
        ))}
        {message.error ? <div className="message-error">{message.error}</div> : null}
        {/*
         * Usage line at the bottom of the message: transparent normally, fades in when the whole message is hovered
         * (matches upstream .message-footer)
        */}
        {/* 消息底部用量行：平时透明，悬停整条消息时淡入（对齐上游 .message-footer） */}
        {streaming ? null : <MessageFooter message={message} />}
      </div>
    </div>
  );
}

function PartView({
  part,
  directory,
  showReasoning,
  expandToolOutput,
}: {
  part: MessagePart;
  directory: string;
  showReasoning: boolean;
  expandToolOutput: boolean;
}) {
  if (part.kind === "reasoning") {
    if (!showReasoning) return null;
    return <Reasoning part={part} />;
  }
  if (part.kind === "tool") return <ToolCard part={part} expand={expandToolOutput} directory={directory} />;
  if (part.kind === "file") {
    const path = part.file?.path ?? part.file?.name ?? "";
    return (
      <button
        type="button"
        className="file-chip"
        onClick={() => (path ? void hostCall("openFile", { path }) : undefined)}
        title={path}
      >
        <span className="codicon codicon-file" /> {baseName(path)}
      </button>
    );
  }
  if (part.kind === "patch") {
    const file = part.patch?.file ?? "";
    return (
      <button
        type="button"
        className="file-chip patch-chip"
        onClick={() => void hostCall("openDiff", { file, patch: part.patch?.patch ?? "" })}
        title={file}
      >
        <span className="codicon codicon-diff" /> {baseName(file)}
        <span className="patch-stats">
          +{part.patch?.additions ?? 0} −{part.patch?.deletions ?? 0}
        </span>
      </button>
    );
  }
  if (part.kind === "error") return <div className="message-error">{part.text}</div>;
  if (part.kind === "step") return <div className="step-note">{part.text}</div>;
  if (part.kind === "text") {
    return part.text ? <Markdown text={part.text} /> : null;
  }
  return null;
}

function Reasoning({ part }: { part: MessagePart }) {
  // Collapsed by default: upstream expands it only while streaming and collapses afterwards, kept the same here
  // 默认折叠：上游只在流式过程中展开，结束后自动收起，这里保持一致
  const [open, setOpen] = useState(false);
  const streaming = part.streaming === true;
  useEffect(() => {
    if (!streaming) setOpen(false);
  }, [streaming]);
  const text = part.text ?? "";
  return (
    <div className={classNames("reasoning", open && "open")}>
      <button type="button" className="reasoning-head" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span className={classNames("codicon", streaming ? "codicon-loading codicon-modifier-spin" : "codicon-lightbulb")} />
        <span>{streaming ? "Thinking…" : "Thought process"}</span>
        <span className={classNames("codicon", open ? "codicon-chevron-up" : "codicon-chevron-down")} />
      </button>
      {open ? <div className="reasoning-body">{text}</div> : null}
    </div>
  );
}

function UserMessage({ message, directory }: { message: ChatMessage; directory: string }) {
  const [hover, setHover] = useState(false);
  const files = message.parts.filter((part) => part.kind === "file");
  const text = message.parts
    .filter((part) => part.kind === "text")
    .map((part) => part.text ?? "")
    .join("\n");

  return (
    <div className="message user" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      <div className="message-body">
        <div className="bubble">
          {files.length > 0 ? (
            <div className="bubble-files">
              {files.map((part) => {
                const path = part.file?.path ?? "";
                return (
                  <button
                    key={part.id}
                    type="button"
                    className="file-chip"
                    onClick={() => (path ? void hostCall("openFile", { path }) : undefined)}
                    title={path}
                  >
                    <span className="codicon codicon-file" />
                    {part.file?.name ? shortPath(part.file.name, directory) : baseName(path)}
                  </button>
                );
              })}
            </div>
          ) : null}
          {text ? <Markdown text={text} /> : null}
        </div>
        {hover && message.id && !message.id.startsWith("optimistic-") ? (
          <button type="button" className="link-button" onClick={() => void revertTo(message.id)}>
            Revert to here
          </button>
        ) : null}
      </div>
    </div>
  );
}

function NoticeMessage({ message }: { message: ChatMessage }) {
  return (
    <div className="notice">
      <span className="notice-line" />
      <span className="notice-text">{message.note ?? message.parts[0]?.text ?? message.type}</span>
      <span className="notice-line" />
    </div>
  );
}

function MessageFooter({ message }: { message: ChatMessage }) {
  const model = message.model as ModelRef | undefined;
  const tokens = message.tokens;
  const cacheRead = tokens?.cache?.read ?? 0;
  const cacheWrite = tokens?.cache?.write ?? 0;
  const totalIn = (tokens?.input ?? 0) + cacheRead;
  const duration =
    message.time?.completed && message.time?.created ? message.time.completed - message.time.created : undefined;
  // Copied content = every body paragraph of this message
  // 复制内容 = 这条消息所有正文段落
  const text = message.parts
    .filter((part) => part.kind === "text")
    .map((part) => part.text ?? "")
    .join("\n\n")
    .trim();

  if (!model && !message.agent && !tokens) return null;

  return (
    <div className="message-footer">
      {model ? <span title={`${model.providerID}/${model.id}`}>{model.id}</span> : null}
      {message.agent ? <span>· {message.agent}</span> : null}
      {tokens ? (
        <span
          title={`input ${tokens.input ?? 0}, output ${tokens.output ?? 0}, reasoning ${tokens.reasoning ?? 0}, cache read ${cacheRead}, cache write ${cacheWrite}`}
        >
          · {compactNumber(totalIn)} in / {compactNumber(tokens.output)} out
        </span>
      ) : null}
      {message.cost ? <span>· {formatCost(message.cost)}</span> : null}
      {duration ? <span>· {formatDuration(duration)}</span> : null}
      {message.finish === "length" ? <span className="warn">· truncated (max tokens)</span> : null}
      {/*
       * The copy button is always offered: turns that only call tools and have no body can still click it (copies
       * nothing)
      */}
      {/* 复制按钮每轮都给：只有工具调用、没有正文的轮次也能点（复制结果为空） */}
      <CopyButton text={text} title="Copy response" />
    </div>
  );
}

/** Copy button: the icon briefly becomes a check mark (upstream Pi component) */
/** 复制按钮：点击后图标短暂变成对勾（对应上游 Pi 组件） */
function CopyButton({ text, title }: { text: string; title: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="icon-button copy-btn"
      title={title}
      aria-label={title}
      onClick={(event) => {
        event.stopPropagation();
        void hostCall("copyToClipboard", { text });
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1200);
      }}
    >
      <span className={classNames("codicon", copied ? "codicon-check" : "codicon-copy")} />
    </button>
  );
}

export function formatModel(model: ModelRef | undefined): string {
  if (!model) return "";
  const id = model.id.includes("/") ? model.id : `${model.providerID}/${model.id}`;
  return model.variant ? `${id} (${model.variant})` : id;
}
