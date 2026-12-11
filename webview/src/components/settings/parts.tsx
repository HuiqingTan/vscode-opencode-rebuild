/**
 * Shared building blocks for the Settings pages (each maps to the upstream 1.4.3 component and class name).
 *
 * Upstream component -> component in this file:
 * mt -> useAsync async fetch (data / loading / error / reload)
 * ht -> usePaneFilter per-page filter (reset to the header search term on page switch)
 * Kt -> AsyncGate error banner / Loading... / content
 * Fi -> ErrorRetry red text + Retry
 * He -> Section section.pgroup
 * Ho -> Field div.prow
 * Wr -> ToggleRow div.prow + button.toggle
 * vt -> PaneHead div.pane-head (title + actions + filter)
 * rr -> ShowMore "Show N more..."
 * so -> Stat div.stat
 */
/**
 * Settings 页通用零件（逐一对应上游 1.4.3 webview 里的同名组件与类名）。
 *
 * 上游组件 → 本文件组件：
 *   mt  → useAsync            异步取数（data / loading / error / reload）
 *   ht  → usePaneFilter       页内 Filter（切页时重置为顶栏搜索词）
 *   Kt  → AsyncGate           错误 banner / Loading… / 内容
 *   Fi  → ErrorRetry          “红字 + Retry”
 *   He  → Section             section.pgroup
 *   Ho  → Field               div.prow
 *   Wr  → ToggleRow           div.prow + button.toggle
 *   vt  → PaneHead            div.pane-head（标题 + 动作 + Filter）
 *   rr  → ShowMore            “Show N more…”
 *   so  → Stat                div.stat
 */
import { Component, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

export interface AsyncState<T> {
  data?: T;
  loading: boolean;
  error?: string;
  reload: () => void;
}

/** Upstream mt: run an async fetch once and expose reload for refresh buttons and Retry */
/** 上游 mt：跑一次异步取数，暴露 reload 供刷新按钮/Retry 使用 */
export function useAsync<T>(run: () => Promise<T>, deps: unknown[]): AsyncState<T> {
  const [state, setState] = useState<{ data?: T; loading: boolean; error?: string }>({ loading: true });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setState((prev) => ({ ...prev, loading: true, error: undefined }));
    run()
      .then((data) => {
        if (!cancelled) setState({ data, loading: false });
      })
      .catch((error: unknown) => {
        if (!cancelled) setState({ error: (error as Error)?.message ?? String(error), loading: false });
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, nonce]);

  const reload = useCallback(() => setNonce((value) => value + 1), []);
  return { ...state, reload };
}

/**
 * Upstream ht: per-page filter (case-insensitive includes, any field may match).
 *
 * Note: the filter value is owned by SettingsPanel (controlled). This hook only derives match from the current
 * value; keeping a snapshot in useState would leave the results stuck at the initial value while the input
 * keeps changing.
 */
/**
 * 上游 ht：页内 Filter（大小写不敏感的 includes，任意字段命中即可）。
 *
 * 注意：Filter 的值由 SettingsPanel 持有（受控），这里只负责按当前值算出 match，
 * 不能再用 useState 存一份快照——否则输入框里的字变了、过滤结果却一直停在初始值。
 */
export function usePaneFilter(value: string): {
  filter: string;
  match: (...fields: Array<string | undefined | null>) => boolean;
} {
  const needle = value.trim().toLowerCase();
  const match = useCallback(
    (...fields: Array<string | undefined | null>) => {
      if (!needle) return true;
      return fields.some((field) => typeof field === "string" && field.toLowerCase().includes(needle));
    },
    [needle],
  );
  return { filter: value, match };
}

export function Spinner() {
  return <span className="spinner" aria-hidden />;
}

/** Upstream Ue: loading state with text */
/** 上游 Ue：带文字加载态 */
export function Loading({ label }: { label: string }) {
  return (
    <div className="muted center">
      <Spinner />
      <span>Loading {label}…</span>
    </div>
  );
}

/** Upstream Fi: error plus Retry */
/** 上游 Fi：错误 + Retry */
export function ErrorRetry({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="muted small" style={{ padding: "4px" }}>
      <span style={{ color: "var(--error)" }}>{message}</span>{" "}
      <button type="button" className="link-btn" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}

/** Upstream Kt: the unified error / loading / content switch */
/** 上游 Kt：统一的 错误 / 加载 / 内容 三态 */
export function AsyncGate<T>({
  state,
  label,
  children,
}: {
  state: AsyncState<T>;
  label: string;
  children: (data: T) => ReactNode;
}) {
  if (state.error) {
    return (
      <div className="banner banner-error" style={{ margin: "6px 10px" }}>
        <span className="codicon codicon-error" />
        <span>{state.error}</span>
        <span className="spacer" />
        <button type="button" className="link-btn" onClick={state.reload}>
          Retry
        </button>
      </div>
    );
  }
  if (state.data === undefined) return <Loading label={label} />;
  return <>{children(state.data)}</>;
}

/** Upstream He: an uppercase section */
/** 上游 He：大写小节 */
export function Section({
  title,
  count,
  actions,
  children,
}: {
  title: string;
  count?: number;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="pgroup">
      <div className="pgroup-head">
        <h3>{title}</h3>
        {typeof count === "number" && count > 0 ? <span className="count">({count})</span> : null}
        <span className="spacer" />
        {actions}
      </div>
      {children}
    </section>
  );
}

/** Upstream Ho: one row of "label (+description) + control" */
/** 上游 Ho：一行 “标签 (+描述) + 控件” */
export function Field({
  label,
  desc,
  danger,
  children,
}: {
  label: ReactNode;
  desc?: ReactNode;
  danger?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={danger ? "prow danger" : "prow"}>
      <span className="plabel">
        {label}
        {desc ? <span className="pdesc">{desc}</span> : null}
      </span>
      {children}
    </div>
  );
}

/** Upstream Wr: a toggle row */
/** 上游 Wr：开关行 */
export function ToggleRow({
  label,
  desc,
  on,
  danger,
  onToggle,
  disabled,
}: {
  label: ReactNode;
  desc?: ReactNode;
  on: boolean;
  danger?: boolean;
  disabled?: boolean;
  onToggle: (next: boolean) => void;
}) {
  const className = ["toggle", on ? "on" : "", danger && on ? "danger" : ""].filter(Boolean).join(" ");
  return (
    <div className={danger ? "prow danger" : "prow"}>
      <span className="plabel">
        {label}
        {desc ? <span className="pdesc">{desc}</span> : null}
      </span>
      <button
        type="button"
        className={className}
        role="switch"
        aria-checked={on}
        aria-label={typeof label === "string" ? label : undefined}
        disabled={disabled}
        onClick={() => onToggle(!on)}
      >
        <span className="knob" />
      </button>
    </div>
  );
}

/** Upstream vt: page head (title + actions + per-page filter) */
/** 上游 vt：页头（标题 + 动作 + 页内 Filter） */
export function PaneHead({
  title,
  count,
  actions,
  filter,
  setFilter,
  filterPlaceholder = "Filter",
}: {
  title: string;
  count?: number;
  actions?: ReactNode;
  filter?: string;
  setFilter?: (value: string) => void;
  filterPlaceholder?: string;
}) {
  return (
    <div className="pane-head">
      <span className="pane-title">
        {title}
        {typeof count === "number" ? <span className="muted small"> ({count})</span> : null}
      </span>
      <span className="spacer" />
      {actions}
      {setFilter ? (
        <input
          className="input pane-filter"
          value={filter ?? ""}
          placeholder={filterPlaceholder}
          onChange={(event) => setFilter(event.target.value)}
        />
      ) : null}
    </div>
  );
}

/** Upstream rr: "Show N more..." */
/** 上游 rr：“Show N more…” */
export function ShowMore({ remaining, onMore }: { remaining: number; onMore: () => void }) {
  if (remaining <= 0) return null;
  return (
    <button type="button" className="more" onClick={onMore}>
      <span className="codicon codicon-chevron-down" />
      Show {remaining} more…
    </button>
  );
}

/** Upstream so: a stat card */
/** 上游 so：统计卡 */
export function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="stat">
      <div className="stat-value">{value}</div>
      <div className="stat-label">{label}</div>
    </div>
  );
}

/** Helper: refresh icon button (the actions of upstream sections) */
/** 小工具：刷新图标按钮（上游各 Section 的 actions） */
export function RefreshButton({ onClick, title = "Refresh" }: { onClick: () => void; title?: string }) {
  return (
    <button type="button" className="icon-btn" title={title} onClick={onClick}>
      <span className="codicon codicon-refresh" />
    </button>
  );
}

/** Helper: turn a list into the "show N first + Show more" state */
/** 小工具：把列表切片成 “先显示 N 条 + Show more” 的状态 */
export function useLimit(initial: number, step: number) {
  const [limit, setLimit] = useState(initial);
  const more = useCallback(() => setLimit((value) => value + step), [step]);
  const reset = useCallback(() => setLimit(initial), [initial]);
  const slice = useCallback(<T,>(items: T[]) => items.slice(0, limit), [limit]);
  return useMemo(() => ({ limit, more, reset, slice }), [limit, more, reset, slice]);
}

/**
 * Per-page error boundary: when one page throws while rendering, only that page is replaced by an error
 * notice,
 * so the whole webview never goes blank (upstream has none, but it is invaluable while debugging).
 */
/**
 * 单页错误边界：某一页渲染抛异常时只把这一页替换成错误说明，
 * 不再让整个 webview 一起白屏/黑屏（上游没有，但调试阶段很需要）。
 */
export class PaneBoundary extends Component<{ children: ReactNode }, { error?: string }> {
  state: { error?: string } = {};

  static getDerivedStateFromError(error: unknown) {
    return { error: (error as Error)?.message ?? String(error) };
  }

  componentDidCatch(error: unknown) {
    // also print to the webview console for Output -> OpenCode
    // 打到 webview 控制台，方便在“输出 → OpenCode”里排查
    console.error("[settings] pane crashed", error);
  }

  render() {
    if (this.state.error) {
      return (
        <div className="banner banner-error" style={{ margin: "10px" }}>
          <span className="codicon codicon-error" />
          <span>This settings page failed to render: {this.state.error}</span>
          <span className="spacer" />
          <button type="button" className="link-btn" onClick={() => this.setState({ error: undefined })}>
            Try again
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
