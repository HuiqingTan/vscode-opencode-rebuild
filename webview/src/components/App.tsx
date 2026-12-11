/**
 * Root component (the App of the upstream webview).
 *
 * Layout:
 * header
 * |- chat area (message list + welcome page)
 * |- session list panel
 * |- settings panel
 * permission requests (above the composer)
 * composer
 * Toast
 */
/**
 * 根组件（对应上游 webview 的 App）。
 *
 * 布局：
 *   header
 *   ├─ 聊天区（消息列表 + 欢迎页）
 *   ├─ 会话列表面板
 *   └─ 设置面板
 *   权限请求（贴在输入区上方）
 *   输入区
 *   Toast
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useAppState, setState, toast } from "../store";
import { boot, effectiveModel, loadOlder, selectSession, send, setPanel, setComposer, addAttachment } from "../actions";
import { Header } from "./Header";
import { Message } from "./Message";
import { Composer } from "./Composer";
import { SessionList } from "./SessionList";
import { SettingsPanel } from "./SettingsPanel";
import { PermissionPrompt } from "./PermissionPrompt";
import { PinnedPrompt } from "./PinnedPrompt";
import { SubagentTray } from "./SubagentCard";
import { Toasts } from "./Toasts";
import { hostCall } from "../host";
import { asString, classNames, relativeTime, shortPath } from "../utils";
import type { SessionInfo } from "../types";

export function App() {
  const state = useAppState();
  const scroller = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);

  useEffect(() => {
    boot();
  }, []);

  // font size setting -> CSS variable
  // 字号设置 -> CSS 变量
  useEffect(() => {
    document.documentElement.style.setProperty("--chat-font-size", `${state.settings.fontSize}px`);
  }, [state.settings.fontSize]);

  // Restore the stick-to-bottom state when switching sessions, so the previous session's scroll position is not
  // reused
  // 切换会话时恢复「贴底」状态，避免沿用上一个会话的上滚位置
  const sessionID = state.sessionID;
  const pinnedRef = useRef(true);
  const content = useRef<HTMLDivElement>(null);

  const stickToBottom = useCallback(() => {
    const node = scroller.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, []);

  useEffect(() => {
    pinnedRef.current = pinned;
  }, [pinned]);

  useLayoutEffect(() => {
    pinnedRef.current = true;
    setPinned(true);
  }, [sessionID]);

  // Snap to the bottom once when messages change (no smooth animation, it cannot keep up with streaming)
  // 消息变化时先贴底一次（不做平滑动画，否则跟不上流式速度）
  useLayoutEffect(() => {
    if (pinned) stickToBottom();
  }, [state.messages, pinned, stickToBottom]);

  // While streaming, text grows frame by frame and Markdown rendering may lag one frame, so the single
  // scroll above stays half a screen behind. A ResizeObserver watches the content height and keeps
  // snapping to the bottom as long as the user has not scrolled up (pinnedRef), until output ends.
  // 流式输出时文字是逐帧长高的，且 Markdown 渲染可能滞后一帧，
  // 只靠上面那一次滚动会一直落后半个屏幕。这里用 ResizeObserver 盯内容高度，
  // 只要用户没有主动上滚（pinnedRef）就持续贴底，直到输出结束。
  useEffect(() => {
    const node = content.current;
    if (!node) return;
    // ResizeObserver fires after layout and before paint, so snapping synchronously is enough;
    // no requestAnimationFrame wrapper (rAF may not fire in headless or frame-less environments).
    // ResizeObserver 回调在布局之后、绘制之前触发，直接同步贴底即可，
    // 不再套 requestAnimationFrame（headless 等无帧环境下 rAF 可能不触发）。
    const follow = () => {
      if (pinnedRef.current) stickToBottom();
    };
    const observer = new ResizeObserver(follow);
    observer.observe(node);
    return () => observer.disconnect();
    // The list node does not exist for an empty session, attach the observer after the first message renders
    // 空会话时列表节点不存在，等第一条消息渲染出来后再挂观察器
  }, [state.panel, state.messages.length === 0, stickToBottom]);

  // The intent to scroll up must be captured synchronously: wheel or touch immediately cancels
  // stick-to-bottom, otherwise ResizeObserver may pull you back before the scroll event arrives
  // (which feels like scrolling is stuck).
  // 用户主动上滚的意图要「同步」捕捉：滚轮/触摸一发生就取消贴底，
  // 否则 ResizeObserver 可能在 scroll 事件到达前先把你拽回底部（表现为滚不动）。
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const release = () => {
      pinnedRef.current = false;
      setPinned(false);
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) release();
    };
    node.addEventListener("wheel", onWheel, { passive: true });
    node.addEventListener("touchmove", release, { passive: true });
    return () => {
      node.removeEventListener("wheel", onWheel);
      node.removeEventListener("touchmove", release);
    };
  }, [state.panel]);

  // After send (Enter or the Send button) force the view back to the newest message, even if the user had
  // scrolled up
  // 发送（回车或点 Send）后强制把视图拉回最新一条，即使用户此前上滚过
  useLayoutEffect(() => {
    if (state.scrollNonce === 0) return;
    pinnedRef.current = true;
    setPinned(true);
    stickToBottom();
    // Align once more after the new message (attachment chips included) has been laid out, so a height change
    // leaves no offset
    // 新消息（含附件 chip）布局完成后再对齐一次，防止高度变化留下偏差
    const raf = requestAnimationFrame(stickToBottom);
    return () => cancelAnimationFrame(raf);
  }, [state.scrollNonce, stickToBottom]);

  const session = state.sessions.find((item) => item.id === state.sessionID);
  const pending = state.permissions.filter((request) => !request.sessionID || request.sessionID === state.sessionID);

  // ------------------------------------------------------------ whose turn is this banner
  // Mirrors upstream .pinned-prompt: while scrolling, the user prompt of the turn owning the viewport is
  // frozen at the top of the message area. hidden = that bubble is still in view (no need to repeat it,
  // `.off` fades it out).
  // ------------------------------------------------------------ 「这一轮是谁问的」悬浮条
  // 对应上游 .pinned-prompt：滚动时把当前视口所属那轮的用户 prompt 冻在消息区顶部。
  // hidden = 用户那条气泡本身还在视口里（不用重复显示，`.off` 把它淡出）。
  const pinnedPromptRef = useRef<{ id: string; hidden: boolean } | undefined>(undefined);
  const [pinnedPrompt, setPinnedPromptState] = useState<{ id: string; hidden: boolean } | undefined>(undefined);
  const [promptExpanded, setPromptExpanded] = useState(false);

  const measurePrompt = useCallback(() => {
    const viewport = scroller.current;
    const container = content.current;
    const wraps = container ? Array.from(container.querySelectorAll<HTMLElement>(".message-wrap.user-prompt")) : [];
    if (!viewport || !wraps.length) {
      if (pinnedPromptRef.current === undefined) return;
      pinnedPromptRef.current = undefined;
      setPinnedPromptState(undefined);
      return;
    }
    const box = viewport.getBoundingClientRect();
    const top = box.top;
    const bottom = top + viewport.clientHeight;
    let id = wraps[0].dataset.msgId ?? "";
    let overlapping = false;
    for (const node of wraps) {
      const rect = node.getBoundingClientRect();
      if (rect.top <= top + 2) id = node.dataset.msgId ?? id;
      if (!overlapping && rect.bottom > top + 8 && rect.top < bottom - 8) overlapping = true;
    }
    // When pinned to the bottom, take the last turn directly (same as upstream)
    // 贴底时直接认最后一轮（与上游一致）
    if (viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 40) id = wraps[wraps.length - 1].dataset.msgId ?? id;
    const next = { id, hidden: overlapping };
    const current = pinnedPromptRef.current;
    if (current && current.id === next.id && current.hidden === next.hidden) return;
    pinnedPromptRef.current = next;
    setPinnedPromptState(next);
  }, []);

  // Re-measure after messages or window size change (otherwise switching sessions keeps the previous turn's
  // title)
  // 消息变化 / 窗口尺寸变化后重新量一次（不然换了会话会留着上一轮的标题）
  useLayoutEffect(() => {
    measurePrompt();
  }, [state.messages, sessionID, measurePrompt]);

  useEffect(() => {
    const node = scroller.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => measurePrompt());
    observer.observe(node);
    return () => observer.disconnect();
  }, [measurePrompt, state.panel]);

  // Collapse the expanded state when another turn takes over
  // 换到另一轮时收起展开态
  const pinnedID = pinnedPrompt?.id;
  useEffect(() => {
    setPromptExpanded(false);
  }, [pinnedID]);

  const jumpToPrompt = (id: string) => {
    const viewport = scroller.current;
    const node = content.current?.querySelector<HTMLElement>(`.message-wrap[data-msg-id="${id}"]`);
    if (!viewport || !node) return;
    viewport.scrollTo({
      top: viewport.scrollTop + (node.getBoundingClientRect().top - viewport.getBoundingClientRect().top) - 1,
      behavior: "smooth",
    });
  };

  const pinnedMessage = pinnedPrompt ? state.messages.find((item) => item.id === pinnedPrompt.id) : undefined;
  const streaming = state.messages.some((message) => message.parts.some((part) => part.streaming));
  // Effective model: explicit pick > session's own > agent config (opencode.json) > last choice
  // 生效模型：用户手挑 > 会话自身 > agent 配置（opencode.json） > 上次选择
  const activeModel = effectiveModel(state);
  const activeModelName =
    state.models.find(
      (item) => item.id === activeModel?.id && (item.providerID ?? item.provider?.id) === activeModel?.providerID,
    )?.name ??
    activeModel?.id ??
    "";

  return (
    <div className={classNames("app", state.surface === "panel" && "is-panel")}>
      <Header
        title={session?.title ?? (state.sessionID ? state.sessionID : "")}
        session={session}
        parentID={session?.parentID ?? (state.sessionID ? state.parents[state.sessionID] : undefined)}
        connection={state.connection}
        surface={state.surface}
        panel={state.panel}
        busy={state.busy}
      />

      {state.connection.status === "error" && state.panel !== "settings" ? (
        <div className="banner error">
          <span className="codicon codicon-warning" />
          <span className="banner-text">{state.connection.message ?? "Unable to reach the OpenCode server."}</span>
          <button type="button" className="button small" onClick={() => void hostCall("openSettings")}>
            Fix
          </button>
        </div>
      ) : null}

      <main className="content">
        {state.panel === "sessions" ? (
          <SessionList
            sessions={state.sessions}
            archived={state.archivedSessions}
            current={state.sessionID}
            search={state.sessionSearch}
            onSearch={(value) => setState({ sessionSearch: value })}
          />
        ) : null}

        {state.panel === "settings" ? <SettingsPanel /> : null}

        {state.panel === "chat" ? (
          <>
          <div
            className="chat"
            ref={scroller}
            onScroll={(event) => {
              const node = event.currentTarget;
              const atBottom = node.scrollHeight - node.scrollTop - node.clientHeight < 40;
              // Sync the ref: the ResizeObserver callback must know immediately whether the user scrolled up
              // 同步 ref：ResizeObserver 回调里要立刻知道用户是否上滚了
              pinnedRef.current = atBottom;
              setPinned(atBottom);
              measurePrompt();
            }}
          >
            {state.messages.length === 0 ? (
              <Welcome
                directory={state.directory}
                agent={
                  state.agents.find((item) => item.id === state.composer.agent)?.name ??
                  (state.composer.agent ? state.composer.agent.charAt(0).toUpperCase() + state.composer.agent.slice(1) : "")
                }
                model={activeModelName}
                sessions={state.sessions}
                onPick={(text) => {
                  setComposer({ text });
                  void send(text);
                }}
                onOpenSession={(id) => void selectSession(id)}
              />
            ) : (
              <div className="messages" ref={content}>
                <button type="button" className="load-older" onClick={() => loadOlder()}>
                  Load earlier messages
                </button>
                {state.messages.map((message, index) => (
                  <div
                    key={message.id}
                    className={classNames("message-wrap", message.role === "user" && "user-prompt")}
                    data-msg-id={message.id}
                  >
                    <Message
                      message={message}
                      directory={state.directory}
                      showReasoning={state.settings.showReasoning}
                      expandToolOutput={state.settings.expandToolOutput}
                      isLast={index === state.messages.length - 1}
                      streaming={streaming && index === state.messages.length - 1}
                    />
                  </div>
                ))}
                {state.busy && !streaming ? (
                  <div className="working">
                    <span className="codicon codicon-loading codicon-modifier-spin" />
                    <span>Working…</span>
                  </div>
                ) : null}
              </div>
            )}

            {!pinned ? (
              <button
                type="button"
                className="scroll-bottom"
                onClick={() => {
                  // The user explicitly asked to return to the newest message, so animate smoothly
                  // 这里是用户主动要求回到最新，给个平滑动画
                  pinnedRef.current = true;
                  setPinned(true);
                  const node = scroller.current;
                  if (node) node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
                }}
              >
                <span className="codicon codicon-arrow-down" />
              </button>
            ) : null}
          </div>

          {/*
           * Whose turn this is: freeze that turn's user prompt at the top of the message area while scrolling (upstream
           * .pinned-prompt)
          */}
          {/* 这一轮属于谁：滚动时把该轮的用户 prompt 冻在消息区顶上（对应上游 .pinned-prompt） */}
          {pinnedMessage ? (
            <div className={classNames("pinned-prompt", pinnedPrompt?.hidden && "off")}>
              <PinnedPrompt
                message={pinnedMessage}
                expanded={promptExpanded}
                onActivate={() => {
                  setPromptExpanded((current) => !current);
                  if (pinnedPrompt) jumpToPrompt(pinnedPrompt.id);
                }}
              />
            </div>
          ) : null}
          </>
        ) : null}
      </main>

      {state.panel === "chat" ? (
        <div className="dock">
          {state.settings.includeActiveEditorContext && state.editorContext ? (
            <div className="context-chip-row">
              <button
                type="button"
                className="context-chip"
                onClick={() =>
                  addAttachment({
                    uri: `file://${state.editorContext!.path}`,
                    name: state.editorContext!.selection
                      ? `${state.editorContext!.relative}:${state.editorContext!.selection.startLine}-${state.editorContext!.selection.endLine}`
                      : state.editorContext!.relative,
                    path: state.editorContext!.path,
                    description: state.editorContext!.selection ? "selection" : "file",
                    range: state.editorContext!.selection
                      ? { startLine: state.editorContext!.selection.startLine, endLine: state.editorContext!.selection.endLine }
                      : undefined,
                  })
                }
                title="Attach current editor context"
              >
                <span className="codicon codicon-code" />
                {shortPath(state.editorContext.relative, state.directory)}
                {state.editorContext.selection ? ` (${state.editorContext.selection.startLine}-${state.editorContext.selection.endLine})` : ""}
              </button>
            </div>
          ) : null}

          <SubagentTray messages={state.messages} />

          <PermissionPrompt requests={pending} />

          <Composer
            text={state.composer.text}
            sessionID={state.sessionID}
            attachments={state.composer.attachments}
            skills={state.skills}
            attachedSkills={state.composer.skills}
            busy={state.busy}
            model={activeModel}
            agent={state.composer.agent}
            models={state.models}
            agents={state.agents}
            mcp={state.mcp}
            commands={state.commands}
            directory={state.directory}
            enterToSend={state.settings.enterToSend}
            delivery={state.composer.delivery}
            autoApprove={state.autoApprove}
            onToggleAutoApprove={(value) => void import("../actions").then((actions) => actions.toggleAutoApprove(value))}
          />
        </div>
      ) : null}

      <Toasts toasts={state.toasts} />
    </div>
  );
}

/**
 * Welcome page of an empty session (upstream 1.4.3 Welcome, class names kept where possible):
 *
 * logo (SVG)
 * OpenCode
 * [repo icon] <directory name> <parent path...> <- clickable in a multi-root workspace
 * Build . deepseek-flash <- agent . model
 * [Explain this repository] [What changed recently?] [Find and fix the failing test]
 * / Commands and skills ... <- shortcut hints (upstream shows the first 4)
 * @ Mention files ...
 * Tab Cycle agent ...
 * RECENT SESSIONS
 */
/**
 * 空会话的欢迎页（对应上游 1.4.3 的 Welcome，类名也尽量沿用）：
 *
 *   logo (SVG)
 *   OpenCode
 *   [repo icon] <目录名>  <父路径…>      ← 多根工作区时可点开切换
 *   Build · deepseek-flash               ← agent · model
 *   [Explain this repository] [What changed recently?] [Find and fix the failing test]
 *   /  Commands and skills …             ← 快捷键提示（上游只取前 4 条）
 *   @  Mention files …
 *   Tab Cycle agent …
 *   RECENT SESSIONS
 */
export function Welcome({
  directory,
  agent,
  model,
  sessions,
  onPick,
  onOpenSession,
}: {
  directory: string;
  agent: string;
  model: string;
  sessions: SessionInfo[];
  onPick: (text: string) => void;
  onOpenSession: (id: string) => void;
}) {
  const starters = ["Explain this repository", "What changed recently?", "Find and fix the failing test"];
  const tips: Array<{ key: string; what: string }> = [
    { key: "/", what: "Commands and skills (in the composer)" },
    { key: "!", what: "Run a shell command (in the composer)" },
    { key: "@", what: "Mention files, folders and subagents (in the composer)" },
    { key: "Tab", what: "Cycle agent (empty composer)" },
  ];
  // Same as upstream: top-level (non-subagent) sessions only, not archived, newest first, 6 at most
  // 与上游一致：只看顶层（非 subagent）、未归档的会话，按最近更新排前 6 条
  const recent = useMemo(
    () =>
      sessions
        .filter((item) => !item.parentID && !item.time?.archived)
        .slice()
        .sort((a, b) => (b.time?.updated ?? 0) - (a.time?.updated ?? 0))
        .slice(0, 6),
    [sessions],
  );
  const base = directory ? directory.split(/[\\/]/).filter(Boolean).pop() ?? directory : "workspace";
  const parent = directory ? directory.slice(0, Math.max(0, directory.length - base.length)).replace(/[\\/]+$/, "") : "";

  return (
    <div className="welcome">
      <div className="logo" aria-hidden="true">
        <svg viewBox="0 0 24 30" width="36" height="45">
          <path d="M18 24H6V12H18V24Z" fill="currentColor" opacity="0.35" />
          <path d="M18 6H6V24H18V6ZM24 30H0V0H24V30Z" fill="currentColor" />
        </svg>
      </div>
      <h2>OpenCode</h2>

      <span className="pill workspace-pill" title={directory}>
        <i className="codicon codicon-repo" />
        <span className="workspace-label">
          <span className="workspace-name">{base}</span>
          {parent ? <span className="muted">{parent}</span> : null}
        </span>
      </span>

      {agent || model ? (
        <p className="muted small welcome-model">
          {agent}
          {agent && model ? " · " : ""}
          {model}
        </p>
      ) : null}

      <div className="starters">
        {starters.map((text) => (
          <button key={text} type="button" className="starter-chip" onClick={() => onPick(text)}>
            {text}
          </button>
        ))}
      </div>

      <div className="tips">
        {tips.map((tip) => (
          <div key={tip.key}>
            <kbd>{tip.key}</kbd> <span className="tip-what">{tip.what}</span>
          </div>
        ))}
      </div>

      <div className="recent">
        <div className="section-title">Recent sessions</div>
        {recent.length === 0 ? (
          <div className="muted small recent-empty">No sessions yet — start one above.</div>
        ) : (
          recent.map((item) => {
            // Upstream ga(): show "New session" when there is no title and truncate to 60 characters so a raw sessionID
            // never leaks
            // 上游 ga()：没有标题时显示 “New session”，并截到 60 字，避免出现整串 sessionID
            const raw = (item.title ?? "").replace(/\s+/g, " ").trim() || "New session";
            const title = raw.length > 60 ? `${raw.slice(0, 60)}…` : raw;
            return (
              <button key={item.id} type="button" className="recent-item" onClick={() => onOpenSession(item.id)}>
                <i className="codicon codicon-comment-discussion" />
                <span className="recent-title">{title}</span>
                <span className="muted small">{relativeTime(item.time?.updated)}</span>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}


