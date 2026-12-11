/**
 * Header bar (the Header of the upstream webview):
 * title + session actions menu + panel switch (chat / session list / settings)
 */
/**
 * 顶部栏（对应上游 webview 的 Header）：
 *   标题 + 会话操作菜单 + 面板切换（对话 / 会话列表 / 设置）
 */
import { useEffect, useRef, useState } from "react";
import type { ConnectionState, SessionInfo } from "../types";
import { archiveSession, compact, deleteSession, forkSession, newSession, selectSession, setPanel } from "../actions";
import { hostCall } from "../host";
import { classNames, relativeTime } from "../utils";

interface Props {
  title: string;
  session?: SessionInfo;
  /** Parent session ID when the current session is a child (upstream `sessions[id].info.parentID`) */
  /** 当前会话是子会话时，它的父会话 ID（上游 `sessions[id].info.parentID`） */
  parentID?: string;
  connection: ConnectionState;
  surface: "sidebar" | "panel";
  panel: "chat" | "sessions" | "settings";
  busy: boolean;
}

export function Header({ title, session, parentID, connection, surface, panel, busy }: Props) {
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setMenu(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [menu]);

  const statusDot = connection.status === "connected" ? "ok" : connection.status === "error" ? "err" : "wait";

  return (
    <header className="header">
      {/* Child (subagent) view: a back arrow to the parent session in the top left, otherwise Open leaves no way out */}
      {/* 子会话（subagent）视图：左上角给一个返回父会话的箭头，否则点 Open 进来就出不去 */}
      {parentID ? (
        <button
          type="button"
          className="icon-button tiny header-back"
          title="Back to parent session"
          onClick={() => void selectSession(parentID)}
        >
          <span className="codicon codicon-arrow-left" />
        </button>
      ) : null}

      {/* The left side only holds the title (plain text upstream, no icon) */}
      {/* 左侧只放标题（上游是纯文本，不带图标） */}
      <div className="header-title" title={title}>
        <span className={classNames("status-dot", statusDot)} />
        <span className="header-text">{title || "New session"}</span>
        {/* Child (subagent) sessions get a badge after the title, same as upstream */}
        {/* 子会话（subagent）在标题后挂一个徽章，与上游一致 */}
        {parentID ? <span className="badge">subagent</span> : null}
        {busy ? <span className="codicon codicon-loading codicon-modifier-spin" /> : null}
      </div>

      <div className="header-actions" ref={ref}>
        <button
          type="button"
          className={classNames("icon-button", panel === "sessions" && "on")}
          title="Session history"
          onClick={() => setPanel(panel === "sessions" ? "chat" : "sessions")}
        >
          <span className="codicon codicon-history" />
        </button>
        <button type="button" className="icon-button" title="More" onClick={() => setMenu(!menu)}>
          <span className="codicon codicon-ellipsis" />
        </button>

        {menu ? (
          <div className="menu right">
            <button type="button" className="menu-item" onClick={() => { setMenu(false); newSession(); }}>
              <span className="codicon codicon-add" /> New session
            </button>
            <button type="button" className="menu-item" onClick={() => { setMenu(false); setPanel(panel === "settings" ? "chat" : "settings"); }}>
              <span className="codicon codicon-gear" /> Settings
            </button>
            <div className="menu-sep" />
            {session ? (
              <>
                <div className="menu-head">{session.title || session.id}</div>
                <button type="button" className="menu-item" onClick={() => { setMenu(false); void hostCall("openSessionDiff", { sessionID: session.id }); }}>
                  <span className="codicon codicon-diff" /> Show changes
                </button>
                <button type="button" className="menu-item" onClick={() => { setMenu(false); void compact(); }}>
                  <span className="codicon codicon-fold" /> Compact session
                </button>
                <button type="button" className="menu-item" onClick={() => { setMenu(false); void forkSession(session.id); }}>
                  <span className="codicon codicon-repo-forked" /> Fork session
                </button>
                <button type="button" className="menu-item" onClick={() => { setMenu(false); void hostCall("exportSession", { sessionID: session.id }); }}>
                  <span className="codicon codicon-export" /> Export JSON
                </button>
                <div className="menu-sep" />
                <button type="button" className="menu-item" onClick={() => { setMenu(false); void archiveSession(session.id, true); }}>
                  <span className="codicon codicon-archive" /> Archive
                </button>
                <button type="button" className="menu-item danger" onClick={() => { setMenu(false); void deleteSession(session.id); }}>
                  <span className="codicon codicon-trash" /> Delete
                </button>
              </>
            ) : (
              <div className="menu-empty">No active session</div>
            )}
            <div className="menu-sep" />
            <button type="button" className="menu-item" onClick={() => { setMenu(false); void hostCall("openTui"); }}>
              <span className="codicon codicon-terminal" /> Open TUI
            </button>
            <button type="button" className="menu-item" onClick={() => { setMenu(false); void hostCall("openWebUi"); }}>
              <span className="codicon codicon-globe" /> Open Web UI
            </button>
            {surface === "panel" ? (
              <>
                <button
                  type="button"
                  className="menu-item"
                  onClick={() => {
                    setMenu(false);
                    void hostCall("moveToSidebar", { sessionID: session?.id });
                  }}
                >
                  <span className="codicon codicon-layout-sidebar-left" /> Move to side panel
                </button>
                <button type="button" className="menu-item" onClick={() => { setMenu(false); void hostCall("closePanel"); }}>
                  <span className="codicon codicon-close" /> Close tab
                </button>
              </>
            ) : (
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setMenu(false);
                  void hostCall("openInTab", { sessionID: session?.id });
                }}
              >
                <span className="codicon codicon-link-external" /> Open in new tab
              </button>
            )}
            <button type="button" className="menu-item" onClick={() => { setMenu(false); void hostCall("showLogs"); }}>
              <span className="codicon codicon-output" /> Show logs
            </button>
            {session ? <div className="menu-foot">updated {relativeTime(session.time?.updated)}</div> : null}
          </div>
        ) : null}
      </div>
    </header>
  );
}
