import { useAppState } from "../store";
import type { ChatMessage } from "../types";
import { compactNumber, formatCost } from "../utils";

/** Last assistant message carrying tokens / compaction message that completed (upstream `yf()`) */
/** 最后一条带 tokens 的助手消息 / 完成态压缩消息（对应上游 `yf()`） */
function lastUsage(messages: ChatMessage[]): ChatMessage["tokens"] | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === "assistant" && message.tokens) return message.tokens;
    if (message.role === "compaction" && message.tokens && !message.note) return message.tokens;
  }
  return undefined;
}

/**
 * Context usage indicator at the bottom right of the composer (upstream `uT`):
 * - a progress ring plus a percentage, followed by the accumulated cost of this session
 * (child sessions without cost show the percentage only)
 * - hover uses the native `title` with three lines: Context / Session / Cost (child sessions lack the last
 * line)
 * - the whole block is hidden when usage is 0 and there is no cost
 */
/**
 * 输入区右下角的上下文用量指示（对应上游 `uT`）：
 *   - 一圈进度环 + 百分比；后面再跟本次会话的累计花费（子会话没有 cost 就不显示，只剩百分比）
 *   - 悬停用原生 `title`，三行：Context / Session / Cost（子会话少最后一行）
 *   - 用量为 0 且没有花费时整块不渲染
 */
export function ContextMeter({ sessionID }: { sessionID?: string }) {
  const state = useAppState();
  if (!sessionID) return null;
  const session = state.sessions.find((row) => row.id === sessionID) ?? state.archivedSessions.find((row) => row.id === sessionID);
  if (!session) return null;

  const last = lastUsage(state.messages);
  const used = last ? (last.input ?? 0) + (last.cache?.read ?? 0) + (last.cache?.write ?? 0) + (last.output ?? 0) : 0;
  const model = state.models.find(
    (item) => item.id === state.composer.model?.id && (item.providerID ?? item.provider?.id) === state.composer.model?.providerID,
  );
  const limit = model?.limit?.context ?? 0;
  const percent = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const cost = session.cost ?? 0;
  if (!used && !cost) return null;

  const tone = percent > 85 ? "danger" : percent > 65 ? "warn" : "";
  const total = session.tokens;
  const title = [
    limit ? `Context: ${compactNumber(used)} / ${compactNumber(limit)} (${percent}%)` : `Context: ${compactNumber(used)} tokens`,
    total
      ? `Session: ${compactNumber((total.input ?? 0) + (total.cache?.read ?? 0))} in · ${compactNumber(total.output)} out · ${compactNumber(total.reasoning)} reasoning`
      : "",
    cost ? `Cost: ${formatCost(cost)}` : "",
  ]
    .filter(Boolean)
    .join("\n");

  const radius = 7;
  const circumference = 2 * Math.PI * radius;

  return (
    <button type="button" className="context-meter" title={title} aria-label={title}>
      {limit > 0 ? (
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <circle cx="9" cy="9" r={radius} className="ring-bg" />
          <circle
            cx="9"
            cy="9"
            r={radius}
            className={tone ? `ring-fg ${tone}` : "ring-fg"}
            strokeDasharray={circumference}
            strokeDashoffset={circumference - (circumference * percent) / 100}
            transform="rotate(-90 9 9)"
          />
        </svg>
      ) : null}
      <span className="ctx-usage">{limit ? `${percent}%` : compactNumber(used)}</span>
      {cost ? <span className="muted">{formatCost(cost)}</span> : null}
    </button>
  );
}
