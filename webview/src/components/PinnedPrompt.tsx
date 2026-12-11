import type { ChatMessage, MessagePart } from "../types";

interface Props {
  message: ChatMessage;
  expanded: boolean;
  onActivate: () => void;
}

/**
 * The "whose turn is this" banner at the top of the message area (upstream `bT` / `.pinned-prompt`).
 *
 * With many tool calls in one turn it is easy to lose track of which question the visible part belongs to, so
 * the
 * user prompt of the turn owning the viewport is frozen at the top while scrolling. Hovering shows a native
 * tooltip (Expand / Collapse and jump to prompt); clicking expands the full text and jumps back to that
 * message.
 */
/**
 * 消息区顶部「这一轮是谁问的」悬浮条（对应上游 `bT` / `.pinned-prompt`）。
 *
 * 一轮对话里工具调用很多时，往上翻会分不清眼下这段属于哪次提问；滚动时把当前视口
 * 所属那轮的用户 prompt 冻在顶上。悬停出原生 tooltip（Expand / Collapse and jump to prompt），
 * 点击展开全文并跳回那条消息本身。
 */
export function PinnedPrompt({ message, expanded, onActivate }: Props) {
  const text = message.parts
    .filter((part) => part.kind === "text")
    .map((part) => part.text ?? "")
    .join("\n")
    .trim();
  const attachments = message.parts.filter((part) => part.kind === "file").length;

  if (!text && !attachments) return null;

  return (
    <div
      role="button"
      tabIndex={0}
      aria-expanded={expanded}
      title={expanded ? "Collapse and jump to prompt" : "Expand and jump to prompt"}
      className={expanded ? "bubble pinned-bubble expanded" : "bubble pinned-bubble"}
      onClick={onActivate}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onActivate();
        }
      }}
    >
      {text ? (
        <span className="user-text">{text}</span>
      ) : (
        <span className="user-text muted">attachment{attachments === 1 ? "" : "s"}</span>
      )}
    </div>
  );
}

/** Extract the user body from a message (empty string when absent), shared by the banner and scroll targeting */
/** 从一条消息里取出用户正文（找不到返回空串），给「悬浮条」和滚动定位共用 */
export function promptText(message: ChatMessage | undefined): string {
  return (message?.parts ?? [])
    .filter((part: MessagePart) => part.kind === "text")
    .map((part) => part.text ?? "")
    .join("\n")
    .trim();
}
