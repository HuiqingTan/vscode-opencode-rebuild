/**
 * Session list (the Sessions panel of the upstream webview).
 *
 * Interactions: search, pinning the current session, hover action buttons, collapsible archived sessions.
 */
/**
 * 会话列表（对应上游 webview 的 Sessions 面板）。
 *
 * 交互：搜索、置顶当前会话、右键菜单式操作按钮（悬停出现）、归档会话折叠。
 */
import { useMemo, useState } from "react";
import type { SessionInfo } from "../types";
import { archiveSession, deleteSession, renameSession, selectSession } from "../actions";
import { classNames, relativeTime } from "../utils";

interface Props {
  sessions: SessionInfo[];
  archived: SessionInfo[];
  current?: string;
  search: string;
  onSearch: (value: string) => void;
}

export function SessionList({ sessions, archived, current, search, onSearch }: Props) {
  const [showArchived, setShowArchived] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  const filtered = useMemo(() => {
    // Child sessions (with a parentID) are produced by subagents and are reached only through the subagent card in
    // the conversation, so they do not occupy the session list (matches upstream)
    // 子会话（parentID 有值）是子 agent 跑出来的会话，只能从对话里的子会话卡片进入，
    // 不占用会话列表（对齐上游）
    const top = sessions.filter((session) => !session.parentID);
    const query = search.trim().toLowerCase();
    if (!query) return top;
    return top.filter((session) => (session.title ?? "").toLowerCase().includes(query));
  }, [sessions, search]);

  return (
    <div className="sessions">
      <div className="sessions-search">
        <span className="codicon codicon-search" />
        <input value={search} placeholder="Search sessions" onChange={(event) => onSearch(event.target.value)} />
      </div>

      <div className="sessions-list">
        {filtered.length === 0 ? <div className="empty-hint">No sessions yet.</div> : null}
        {filtered.map((session) => {
          const active = session.id === current;
          // Running detection: the server expresses "running" with time.busy, an existing time.idle means idle
          // 运行中判定：服务端用 time.busy 表达「正在跑」，time.idle 有值表示已空闲
          const busy = Boolean(session.time?.busy && !session.time?.idle);
          return (
            <div key={session.id} className={classNames("session-row", active && "active")}>
              <button
                type="button"
                className="session-main"
                onClick={() => void selectSession(session.id)}
                onDoubleClick={() => {
                  setEditing(session.id);
                  setDraft(session.title ?? "");
                }}
              >
                <span className="session-title">{session.title || "(untitled)"}</span>
                <span className="session-meta">
                  {busy ? <span className="codicon codicon-loading codicon-modifier-spin" /> : null}
                  {session.cost ? <span>${session.cost.toFixed(2)}</span> : null}
                  <span>{relativeTime(session.time?.updated ?? session.time?.created)}</span>
                </span>
              </button>

              {editing === session.id ? (
                <input
                  className="session-rename"
                  autoFocus
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onBlur={() => {
                    setEditing(null);
                    if (draft.trim() && draft !== session.title) void renameSession(session.id, draft.trim());
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                    if (event.key === "Escape") setEditing(null);
                  }}
                />
              ) : null}

              <div className="session-actions">
                <button type="button" className="icon-button tiny" title="Rename" onClick={() => { setEditing(session.id); setDraft(session.title ?? ""); }}>
                  <span className="codicon codicon-edit" />
                </button>
                <button type="button" className="icon-button tiny" title="Archive" onClick={() => void archiveSession(session.id, true)}>
                  <span className="codicon codicon-archive" />
                </button>
                <button type="button" className="icon-button tiny danger" title="Delete" onClick={() => void deleteSession(session.id)}>
                  <span className="codicon codicon-trash" />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      <button type="button" className="sessions-archived-toggle" onClick={() => setShowArchived(!showArchived)}>
        <span className={classNames("codicon", showArchived ? "codicon-chevron-down" : "codicon-chevron-right")} />
        Archived ({archived.length})
      </button>

      {showArchived ? (
        <div className="sessions-list archived">
          {archived.map((session) => (
            <div key={session.id} className="session-row">
              <button type="button" className="session-main" onClick={() => void selectSession(session.id)}>
                <span className="session-title">{session.title || "(untitled)"}</span>
                <span className="session-meta">{relativeTime(session.time?.archived)}</span>
              </button>
              <div className="session-actions">
                <button type="button" className="icon-button tiny" title="Restore" onClick={() => void archiveSession(session.id, false)}>
                  <span className="codicon codicon-unarchive" />
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
