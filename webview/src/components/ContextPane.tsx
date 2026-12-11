/**
 * Context tab (new in 1.4.3).
 *
 * Shows where the current session's model context window went. All data comes from two experimental server
 * APIs:
 * - experimental.session.contextUsage estimated total, window limit, cache, media, per-bucket split
 * - experimental.session.contextRaw raw prompt segments (loaded on demand, large)
 *
 * On an old server without these APIs (404 / NotFound / UnsupportedContentType) the page shows an explanation
 * instead of an error - upstream does the same.
 */
/**
 * Context 页签（1.4.3 新增）。
 *
 * 展示当前会话的「模型上下文窗口花在哪儿了」，数据全部来自服务端两个实验接口：
 *   - experimental.session.contextUsage  估算总量、窗口上限、缓存、媒体、按桶拆分
 *   - experimental.session.contextRaw    原始 prompt 分段（按需加载，体积大）
 *
 * 老服务端没有这两个接口时（404 / NotFound / UnsupportedContentType），
 * 页面显示一条说明而不是报错——上游也是这个策略。
 */
import { useEffect, useMemo, useState } from "react";
import type { ContextBucket, ContextRaw, ContextUsage } from "../types";
import { apiCall } from "../host";
import { classNames } from "../utils";

interface Props {
  sessionID?: string;
  serverVersion?: string;
}

/** bucket id -> human readable name (matches the upstream `oz` table) */
/** 桶 id -> 人类可读名字（与上游 `oz` 表一致） */
const BUCKET_LABELS: Record<string, string> = {
  baseline: "Baseline",
  chat: "Chat",
  codemode: "Code Mode",
  cm_catalog: "Code Mode catalog",
  compaction: "Compaction",
  files: "Files",
  media: "Media",
  notices: "Notices",
  reasoning: "Reasoning",
  shell: "Shell output",
  skills: "Skills",
  agents: "Agents",
  agents_global: "Agents (global)",
  agents_local: "Agents (local)",
  mcp: "MCP",
};

function bucketLabel(id: string): string {
  return BUCKET_LABELS[id] ?? id;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB"];
  let value = bytes / 1024;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${units[index]}`;
}

function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  return `${(tokens / 1000).toFixed(tokens >= 10000 ? 0 : 1)}k`;
}

export function ContextPane({ sessionID, serverVersion }: Props) {
  const [usage, setUsage] = useState<ContextUsage | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [showRaw, setShowRaw] = useState(false);
  const [raw, setRaw] = useState<ContextRaw | null>(null);
  const [rawError, setRawError] = useState<string | null>(null);

  const load = () => {
    if (!sessionID) {
      setUsage(null);
      return;
    }
    setLoading(true);
    setError(null);
    apiCall<ContextUsage>("experimental.session.contextUsage", { sessionID, topItems: 8 })
      .then((data) => setUsage(data ?? null))
      .catch((cause: Error) => {
        setUsage(null);
        setError(cause.message);
      })
      .finally(() => setLoading(false));
  };

  useEffect(load, [sessionID]);

  // Fetch raw only when the user opens it, so a big prompt is not transferred on every refresh
  // 只有用户主动点开才拉 raw，避免每次刷新都传一大坨 prompt
  useEffect(() => {
    if (!showRaw || !sessionID) return;
    setRawError(null);
    apiCall<ContextRaw>("experimental.session.contextRaw", { sessionID, includePrompt: true })
      .then((data) => setRaw(data ?? null))
      .catch((cause: Error) => {
        setRaw(null);
        setRawError(cause.message);
      });
  }, [showRaw, sessionID]);

  const unavailable = !!error && /404|NotFound|UnsupportedContentType/i.test(error);

  const buckets: ContextBucket[] = useMemo(() => {
    if (!usage) return [];
    return [...usage.buckets].sort((a, b) => b.tokens - a.tokens);
  }, [usage]);

  if (!sessionID) {
    return (
      <div className="ctx-section">
        <div className="muted small">Open a session to see how it is spending the context window.</div>
      </div>
    );
  }

  if (unavailable) {
    return (
      <div className="ctx-section">
        <div className="muted small">
          The connected server{serverVersion ? ` (OpenCode ${serverVersion})` : ""} doesn’t expose the experimental
          context-usage API, so the breakdown can’t be shown here.
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="ctx-section">
        <div className="banner warn">
          <span className="codicon codicon-warning" />
          <span className="banner-text">{error}</span>
          <button type="button" className="button small" onClick={load}>Retry</button>
        </div>
      </div>
    );
  }

  return (
    <div className="ctx-section">
      <div className="ctx-head">
        <span className="spacer" />
        <button type="button" className="icon-btn" title="Refresh" onClick={load}>
          <span className={classNames("codicon", loading ? "codicon-loading codicon-modifier-spin" : "codicon-refresh")} />
        </button>
      </div>

      {!usage ? (
        <div className="muted small">{loading ? "Loading context usage…" : "No usage data for this session yet."}</div>
      ) : (
        <ContextBody
          usage={usage}
          buckets={buckets}
          expanded={expanded}
          onToggle={(id) => setExpanded({ ...expanded, [id]: !expanded[id] })}
        />
      )}

      <div className="ctx-head">
        Raw prompt
        <button type="button" className="button small" onClick={() => setShowRaw(!showRaw)}>
          {showRaw ? "Hide" : "Show parts"}
        </button>
      </div>
      {showRaw ? (
        rawError ? (
          <div className="muted small">Failed to load raw parts: {rawError}</div>
        ) : !raw ? (
          <div className="muted small">Loading raw prompt parts…</div>
        ) : (
          <div className="raw-parts">
            <div className="muted small">
              {raw.parts.length} parts · source {raw.source} · measured {formatTokens(raw.measuredPrompt)} tokens
            </div>
            {raw.parts.map((part) => (
              <div key={`${part.index}-${part.slot}`} className="raw-part">
                <span className="raw-slot">{part.slot}</span>
                <span className="raw-title">{part.title || part.category}</span>
                <span className="raw-meta">
                  {part.role} · {formatTokens(part.tokens)} tok · {part.chars} ch
                  {part.meta ? ` · ${part.meta}` : ""}
                </span>
                {part.text ? <pre className="tool-pre">{part.text.slice(0, 400)}{part.text.length > 400 ? "\n…" : ""}</pre> : null}
              </div>
            ))}
          </div>
        )
      ) : null}
    </div>
  );
}

function ContextBody({
  usage,
  buckets,
  expanded,
  onToggle,
}: {
  usage: ContextUsage;
  buckets: ContextBucket[];
  expanded: Record<string, boolean>;
  onToggle: (id: string) => void;
}) {
  const limit = usage.window.limit > 0 ? usage.window.limit : 0;
  const percent = limit > 0 ? Math.min(100, Math.round((usage.estimatedTotal / limit) * 100)) : 0;
  const total = usage.estimatedTotal || buckets[0]?.tokens || 0;
  const source = usage.prompt.source === "live" ? "measured" : "estimated";

  return (
    <>
      <div className="ctx-meter">
        <div className="ctx-meter-bar">
          <div className="ctx-meter-fill" style={{ width: `${percent}%` }} />
          {usage.window.compactionTrigger && limit > 0 ? (
            <div
              className="ctx-meter-trigger"
              style={{ left: `${Math.min(100, Math.round((usage.window.compactionTrigger / limit) * 100))}%` }}
              title="Compaction trigger"
            />
          ) : null}
        </div>
        <div className="ctx-meter-legend">
          <span>
            <strong>{formatTokens(usage.estimatedTotal)}</strong> / {limit ? formatTokens(limit) : "?"} tokens ({percent}%)
          </span>
          <span className="muted">{source}</span>
        </div>
        <div className="ctx-facts">
          <span>measured {formatTokens(usage.window.measured)}</span>
          {usage.window.compactionTrigger ? <span>trigger {formatTokens(usage.window.compactionTrigger)}</span> : null}
          {usage.window.reserve ? <span>reserve {formatTokens(usage.window.reserve)}</span> : null}
          <span>last out {formatTokens(usage.window.lastOutput)}</span>
          <span>last reasoning {formatTokens(usage.window.lastReasoning)}</span>
          <span>{usage.compacted ? `compacted ×${usage.compactionCount}` : "not compacted"}</span>
        </div>
      </div>

      <div className="ctx-head">Cache</div>
      <div className="kv">
        <div><span>Last step</span><span className="mono">{cacheLine(usage.cache.last)}</span></div>
        <div><span>Session</span><span className="mono">{cacheLine(usage.cache.session)}</span></div>
        <div><span>Misses</span><span>{usage.cache.misses}</span></div>
      </div>

      <div className="ctx-head">Media</div>
      <div className="kv">
        <div><span>Attachments</span><span>{usage.media.count}</span></div>
        <div><span>Size</span><span>{formatBytes(usage.media.bytes)}</span></div>
        {usage.media.dims?.length ? (
          <div>
            <span>Dimensions</span>
            <span className="mono">{usage.media.dims.map((dim) => `${dim.width}×${dim.height} ${dim.mime}`).join(", ")}</span>
          </div>
        ) : null}
      </div>

      <div className="ctx-head">Breakdown</div>
      <div className="ctx-buckets">
        {buckets.map((bucket) => {
          const share = total > 0 ? Math.round((bucket.tokens / total) * 100) : 0;
          const open = expanded[bucket.id];
          return (
            <div key={bucket.id} className="ctx-bucket">
              <button type="button" className="ctx-bucket-head" onClick={() => onToggle(bucket.id)} disabled={bucket.items.length === 0}>
                <span className={classNames("codicon", open ? "codicon-chevron-down" : "codicon-chevron-right")} />
                <span className="ctx-bucket-name">{bucketLabel(bucket.id)}</span>
                <span className="ctx-bucket-bar">
                  <span className="ctx-bucket-fill" style={{ width: `${share}%` }} />
                </span>
                <span className="ctx-bucket-tokens">
                  {formatTokens(bucket.tokens)} · {share}%
                </span>
                <span className="ctx-bucket-count">{bucket.count} item{bucket.count === 1 ? "" : "s"}</span>
              </button>
              {open ? (
                <div className="ctx-bucket-items">
                  {bucket.items.map((item, index) => (
                    <div key={`${bucket.id}-${item.id}-${index}`} className="ctx-bucket-item">
                      <span className="ctx-item-label">{item.label || item.id}</span>
                      <span className="ctx-item-meta">
                        {formatTokens(item.tokens)} tok
                        {item.chars ? ` · ${item.chars} ch` : ""}
                        {item.inTok !== undefined ? ` · in ${formatTokens(item.inTok)}` : ""}
                        {item.outTok !== undefined ? ` · out ${formatTokens(item.outTok)}` : ""}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
        {buckets.length === 0 ? <div className="muted small">No breakdown available.</div> : null}
      </div>
    </>
  );
}

function cacheLine(tokens: { input: number; cacheRead: number; cacheWrite: number }): string {
  return `in ${formatTokens(tokens.input)} · read ${formatTokens(tokens.cacheRead)} · write ${formatTokens(tokens.cacheWrite)}`;
}


