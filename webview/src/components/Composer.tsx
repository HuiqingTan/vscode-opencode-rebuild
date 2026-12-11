/**
 * Composer (the Composer component of the upstream webview).
 *
 * Capabilities:
 * - auto height, Enter sends / Shift+Enter newline (Ctrl+Enter can be chosen in settings)
 * - `@` opens the mention menu: skills (new in 1.4.3), agents, files (aligned with the TUI since 1.4.3)
 * - `/` opens slash commands (from command.list, commands only, no skills)
 * - attachment chips (selection, file, diagnostics) plus chips for attached skills
 * - model / agent pickers (the draft state is reported to the host and reused by new sessions)
 * - while busy the button becomes Stop and the delivery mode can switch between steer and queue
 */
/**
 * 输入区（对应上游 webview 的 Composer 组件）。
 *
 * 能力：
 *   - 自适应高度、Enter 发送 / Shift+Enter 换行（可在设置里切换为 Ctrl+Enter 发送）
 *   - `@` 触发引用菜单：技能（1.4.3 新增）、agent、文件（1.4.3 起与 TUI 对齐）
 *   - `/` 触发斜杠命令（命令来自 command.list，只放命令，不放技能）
 *   - 附件胶囊（选区、文件、诊断）+ 已附加技能的胶囊
 *   - 模型 / agent 选择器（草稿态记到宿主，新会话沿用）
 *   - 忙碌时按钮变成 Stop，并可切换 steer / queue 投递方式
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { Attachment, CommandInfo, McpServer, ModelRef, SkillInfo } from "../types";

import { addAttachment, attachSkill, compact, forkSession, newSession, removeAttachment, removeSkill, renameSession, refreshMcp, send, setAgent, setComposer, setModel, setPanel, setSettingsTab, stop, toggleMcp } from "../actions";
import { apiCall, hostCall } from "../host";
import { getState } from "../store";
import { classNames, shortPath } from "../utils";
import { ContextMeter } from "./ContextMeter";

interface Props {
  text: string;
  /** Current session ID: the context usage / cost at the bottom right is reported per session */
  /** 当前会话 ID：输入区右下角的上下文用量 / 花费按会话显示 */
  sessionID?: string;
  attachments: Attachment[];
  skills: SkillInfo[];
  attachedSkills: { id: string; name: string }[];
  busy: boolean;
  model?: ModelRef;
  agent?: string;
  models: any[];
  agents: any[];
  mcp: McpServer[];
  commands: CommandInfo[];
  directory: string;
  enterToSend: boolean;
  delivery: "steer" | "queue";
  autoApprove: boolean;
  onToggleAutoApprove: (value: boolean) => void;
}

/** One candidate row of the `@` menu */
/** `@` 菜单的一条候选项 */
interface MentionItem {
  key: string;
  kind: "skill" | "agent" | "subagent" | "file" | "folder";
  label: string;
  sub?: string;
  /**
   * Extra action on selection (attach a skill, attach a file); agent mentions have no action, they only write
   * text
   */
  /** 选中后的额外动作（挂技能、挂附件）；agent 提及没有动作，只写进正文 */
  run?: () => void;
}

/**
 * Built-in slash commands (the `Jb` list in the upstream bundle).
 *
 * The upstream `/` menu is the server's `command.list` (including .opencode/command files and custom commands
 * from the config) plus this built-in table; on a name clash the server wins (upstream dedupes with
 * `!commands.some(...)`). When takesArgs is true the command is not executed but `/name ` is inserted into
 * the composer so the user can add arguments.
 */
/**
 * 内置斜杠命令（对应上游 bundle 里的 `Jb` 列表）。
 *
 * 上游的 `/` 菜单 = 服务端 `command.list`（含项目里 .opencode/command 与配置里的自定义命令）
 * + 这张内置表；同名时以服务端为准（上游用 `!commands.some(...)` 去重）。
 * takesArgs 为真时不直接执行，而是把 `/name ` 填进输入框等用户补参数。
 */
interface BuiltinCommand {
  name: string;
  description: string;
  takesArgs?: boolean;
  run: (args: string) => void | Promise<void>;
}

export function Composer(props: Props) {
  const { text, attachments, busy, directory } = props;
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [menu, setMenu] = useState<"model" | "agent" | "delivery" | "mcp" | null>(null);
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null);
  const [cursor, setCursor] = useState(0);
  /** Selected row of the `/` menu (upstream `.suggestion.selected`, first row by default) */
  /** `/` 菜单的选中项（上游 `.suggestion.selected`，默认第一条） */
  const [slashCursor, setSlashCursor] = useState(0);
  /** Hidden after the user closes the `/` menu with Esc, until the text changes again */
  /** 用户按 Esc 关掉 `/` 菜单后隐藏，直到文本再次变化 */
  const [slashHidden, setSlashHidden] = useState(false);
  const [files, setFiles] = useState<{ path: string; type: "file" | "directory" }[]>([]);
  /** The user just pressed Esc: Tab should go back to moving focus instead of cycling agents */
  /** 用户刚按过 Esc：此时 Tab 应该恢复成「移动焦点」而不是轮换 agent */
  const escapeReleased = useRef(false);
  /** In-flight state of the inline MCP Start / Stop buttons (keyed by server name) */
  /** MCP 行内 Start / Stop 的进行中状态（按 server 名） */
  const [mcpPending, setMcpPending] = useState<Record<string, "start" | "stop">>({});

  // auto height
  // 自适应高度
  useEffect(() => {
    const node = textarea.current;
    if (!node) return;
    node.style.height = "0px";
    node.style.height = `${Math.min(node.scrollHeight, 320)}px`;
  }, [text]);

  // Focus automatically when the view becomes active
  // 视图激活时自动聚焦
  useEffect(() => {
    const timer = window.setTimeout(() => textarea.current?.focus(), 50);
    return () => window.clearTimeout(timer);
  }, []);

  const commandQuery = useMemo(() => {
    const match = /^\/(\S*)$/.exec(text);
    return match ? match[1].toLowerCase() : undefined;
  }, [text]);

  // Reset the `/` menu selection and the Esc-hidden state whenever the text changes (upstream also resets on
  // query change)
  // 文本一变就重置 `/` 菜单的选中位置与「Esc 隐藏」状态（上游同样在 query 变化时归零）
  useEffect(() => {
    setSlashCursor(0);
    setSlashHidden(false);
  }, [commandQuery]);

  // ---------------------------------------------------------------- @ menu
  // ---------------------------------------------------------------- @ 菜单

  /** Decide from the text before the caret whether we are inside an @ mention */
  /** 根据光标前的内容判断是否处于 @ 引用状态 */
  const readMention = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    const match = /(?:^|\s)@([\w./-]*)$/.exec(before);
    if (!match) return null;
    return { query: match[1], start: before.length - match[0].length + (match[0].startsWith("@") ? 0 : 1) };
  };

  // File candidates: same as upstream, an empty query becomes "." to get recent files, 80ms debounce,
  // directories included, 30 rows max
  // 文件候选：与上游一致，空查询用 "." 拿「最近文件」，80ms 防抖，含目录，最多 30 条
  useEffect(() => {
    if (!mention) {
      setFiles([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      apiCall<{ data: any[] }>("file.find", { query: mention.query || ".", limit: 30 })
        .then((response) => {
          if (cancelled) return;
          setFiles(
            ((response?.data ?? []) as any[])
              .filter((entry) => entry && typeof entry.path === "string")
              .map((entry) => ({ path: String(entry.path), type: entry.type === "directory" ? "directory" : "file" })),
          );
        })
        .catch(() => {
          if (!cancelled) setFiles([]);
        });
    }, 80);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mention?.query]);

  /** Write a candidate into the text: replace the `@query` before the caret and put the caret after the insertion */
  /** 把一个候选写入正文：替换掉光标前的 `@query`，并把光标放到插入内容之后 */
  const applyMention = (label: string, run?: () => void) => {
    const node = textarea.current;
    const caret = node?.selectionStart ?? text.length;
    const start = mention?.start ?? Math.max(0, caret - 1);
    const before = text.slice(0, start);
    const after = text.slice(caret);
    // The label already carries `@` (`@reviewer`), adding another would produce `@@reviewer`
    // label 自带 `@`（`@reviewer`），这里不能再加一个，否则会变成 `@@reviewer`
    const inserted = `${label.startsWith("@") ? label : `@${label}`} `;
    setComposer({ text: `${before}${inserted}${after}` });
    setMention(null);
    setCursor(0);
    run?.();
    window.requestAnimationFrame(() => {
      const position = before.length + inserted.length;
      node?.focus();
      node?.setSelectionRange(position, position);
    });
  };

  const mentionItems: MentionItem[] = useMemo(() => {
    if (!mention) return [];
    const query = mention.query.toLowerCase();
    const attached = new Set(props.attachedSkills.map((skill) => skill.id));
    const items: MentionItem[] = [];

    // 1) skills: already attached ones only appear as chips and never in the menu (same as upstream)
    // 1) 技能：已附加的只作为胶囊展示，不再出现在菜单里（与上游一致）
    for (const skill of props.skills) {
      if (attached.has(skill.id)) continue;
      if (query && !`${skill.id} ${skill.name}`.toLowerCase().includes(query)) continue;
      items.push({
        key: `skill:${skill.id}`,
        kind: "skill",
        label: `@${skill.id}`,
        sub: skill.description ? `skill — ${skill.description}` : "skill",
        run: () => attachSkill({ id: skill.id, name: skill.name }),
      });
    }

    // 2) agents: main agents and subagents are both listed, subagents are labelled.
    // @ only adds that agent to this single message and does not change the composer's agent (same as upstream)
    // 2) agent：主 agent 与 subagent 都列出来，subagent 额外标注。
    //    @ 只是「这一条消息临时带上这个 agent」，不改当前输入区的 agent（与上游一致）
    for (const agent of props.agents) {
      if (agent.hidden) continue;
      const isSub = agent.mode === "subagent";
      if (query && !`${agent.id} ${agent.name}`.toLowerCase().includes(query)) continue;
      items.push({
        key: `agent:${agent.id}`,
        kind: isSub ? "subagent" : "agent",
        label: `@${agent.id}`,
        sub: `${isSub ? "subagent" : "agent"}${agent.description ? ` — ${agent.description}` : ""}`,
      });
    }

    // 3) files and directories (searched by the server, recent files for an empty query)
    // 3) 文件与目录（服务端搜索，空查询时给最近文件）
    for (const file of files) {
      const isDir = file.type === "directory";
      const relative = file.path.replace(/\\/g, "/").replace(/[\\/]$/, "");
      const name = relative.split("/").pop() ?? relative;
      items.push({
        key: `file:${relative}`,
        kind: isDir ? "folder" : "file",
        label: `@${relative}${isDir ? "/" : ""}`,
        sub: isDir ? `folder — ${relative}` : `file — ${relative}`,
        run: () => {
          // directories only insert a mention, files are also attached
          // 目录只插入提及，文件同时挂成附件
          if (isDir) return;
          const absolute = `${directory.replace(/[\\/]+$/, "")}/${relative}`;
          addAttachment({ uri: `file://${absolute}`, name, path: absolute, description: "file" });
        },
      });
      // avoid key collisions when a label repeats a file name
      // 避免 label 与文件名重复导致 key 冲突
      void name;
    }

    return items.slice(0, 60);
  }, [mention, props.skills, props.attachedSkills, props.agents, files, directory]);

  const moveCursor = (delta: number) => {
    if (mentionItems.length === 0) return;
    setCursor((current) => (current + delta + mentionItems.length) % mentionItems.length);
  };

  /** Switchable agents: non-subagent and not hidden (upstream Lc()) */
  /** 可切换的 agent：非 subagent、未隐藏（上游 Lc()） */
  const primaryAgents = useMemo(
    () => props.agents.filter((agent) => agent.mode !== "subagent" && !agent.hidden),
    [props.agents],
  );

  /** Tab cycles agents while the composer is empty (upstream dl()) */
  /** Tab 在空输入框里轮换 agent（上游 dl()） */
  const cycleAgent = (delta = 1) => {
    if (primaryAgents.length === 0) return;
    const current = props.agent ?? primaryAgents.find((agent) => agent.id === "build")?.id;
    const index = primaryAgents.findIndex((agent) => agent.id === current);
    const next = primaryAgents[(index + delta + primaryAgents.length) % primaryAgents.length];
    setAgent(next.id);
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Do not intercept while an IME is composing, otherwise Enter to commit becomes run command
    // 中文输入法组词中不拦截，否则回车上屏会被当成「执行命令」
    if (event.nativeEvent.isComposing) return;

    // While the `/` menu is open, arrow keys / Enter / Tab / Esc are consumed first (upstream: Enter runs the
    // selected item instead of sending /xxx)
    // `/` 菜单打开时优先吃掉上下键 / 回车 / Tab / Esc（上游：Enter 执行选中项，而不是把 /xxx 发出去）
    if (slashOpen) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setSlashCursor((current) => (current + 1) % slashItems.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setSlashCursor((current) => (current - 1 + slashItems.length) % slashItems.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const item = slashItems[Math.min(slashCursor, slashItems.length - 1)];
        item?.run();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSlashHidden(true);
        return;
      }
    }

    // While the @ menu is open, arrow keys / Enter / Tab / Esc are consumed first
    // @ 菜单打开时优先吃掉上下键 / 回车 / Tab / Esc
    if (mention && mentionItems.length > 0) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        moveCursor(1);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        moveCursor(-1);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const item = mentionItems[Math.min(cursor, mentionItems.length - 1)];
        applyMention(item.label, item.run);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMention(null);
        return;
      }
    }

    if (event.key === "Tab" && !event.shiftKey && text.length === 0 && !menu) {
      // Tab cycles agents while the composer is empty (Build -> Plan -> ...); after Esc, Tab moves focus again
      // 空输入框按 Tab 轮换 agent（Build → Plan → …）；Esc 后 Tab 仍用于移动焦点
      if (!escapeReleased.current) {
        event.preventDefault();
        cycleAgent(event.shiftKey ? -1 : 1);
        return;
      }
      escapeReleased.current = false;
    }

    if (event.key === "Enter") {
      const withModifier = event.metaKey || event.ctrlKey;
      const shouldSend = withModifier || (props.enterToSend && !event.shiftKey && !event.altKey);
      if (shouldSend) {
        event.preventDefault();
        void submit();
        return;
      }
    }
    if (event.key === "Escape") {
      escapeReleased.current = true;
      setMenu(null);
    }
  };

  const submit = async () => {
    if (busy) return;
    // Fallback: when the text is `/command` or `/command args` (menu closed with Esc, or pasted and sent),
    // run the built-in command right away instead of sending it to the model as a message
    // 兜底：正文是 `/<命令>` 或 `/<命令> 参数`（菜单被 Esc 关掉、粘贴后直接回车）时，
    // 内置命令当场执行，不要当成普通消息发给模型
    const exact = /^\/([A-Za-z0-9_-]+)(?:\s+([\s\S]*))?$/.exec(text.trim());
    if (exact && exact[1] !== "") {
      const name = exact[1].toLowerCase();
      const args = (exact[2] ?? "").trim();
      const builtin = builtinCommands.find((command) => command.name === name);
      const isServerCommand = props.commands.some((command) => command.name === name);
      if (builtin && !isServerCommand) {
        setMention(null);
        if (args) {
          // with arguments: run immediately (/rename debug opencode ex)
          // 带参数：直接执行（/rename debug opencode ex）
          setComposer({ text: "" });
          void builtin.run(args);
          return;
        }
        setComposer({ text: builtin.takesArgs ? `/${builtin.name} ` : "" });
        if (!builtin.takesArgs) void builtin.run("");
        return;
      }
    }
    await send();
    setMention(null);
  };

  const applyCommand = (command: CommandInfo) => {
    setComposer({ text: `/${command.name} ` });
    setMention(null);
    textarea.current?.focus();
  };

  /**
   * Built-in command table (upstream `Jb`). Commands taking arguments only fill the composer, the rest run
   * immediately
   */
  /** 内置命令表（上游 `Jb`）。带参数的只填入输入框，其余立即执行 */
  const builtinCommands: BuiltinCommand[] = [
    { name: "new", description: "start a new session", run: () => newSession() },
    { name: "clear", description: "start a new session", run: () => newSession() },
    { name: "compact", description: "summarize the conversation to free up context", run: () => void compact() },
    {
      name: "btw",
      description: "ask a side question about the conversation (not added to it)",
      takesArgs: true,
      run: () => undefined,
    },
    {
      name: "fork",
      description: "fork this session into a new one",
      run: () => {
        const id = getState().sessionID;
        if (id) void forkSession(id);
      },
    },
    {
      name: "rename",
      description: "rename this session",
      takesArgs: true,
      run: async (args) => {
        const id = getState().sessionID;
        const title = args.trim();
        if (id && title) await renameSession(id, title);
      },
    },
    {
      name: "export",
      description: "export this session to JSON",
      run: () => void hostCall("exportSession", { sessionID: getState().sessionID }),
    },
    { name: "models", description: "switch model", run: () => setMenu("model") },
    { name: "agents", description: "switch agent", run: () => setMenu("agent") },
    { name: "sessions", description: "browse sessions", run: () => setPanel("sessions") },
    {
      name: "changes",
      description: "review all file changes in this session",
      run: () => void hostCall("openSessionDiff", { sessionID: getState().sessionID }),
    },
    { name: "terminal", description: "open the OpenCode TUI for this session", run: () => void hostCall("openTui", { sessionID: getState().sessionID }) },
    { name: "settings", description: "open settings", run: () => { setPanel("settings"); setSettingsTab("general"); } },
    { name: "mcp", description: "manage MCP servers", run: () => { setPanel("settings"); setSettingsTab("mcp"); } },
    { name: "connect", description: "connect a provider", run: () => { setPanel("settings"); setSettingsTab("models"); } },
    { name: "web", description: "open the OpenCode web UI", run: () => void hostCall("openWebUi") },
  ];

  /** `/` menu = server commands (custom commands included) + built-ins, the server wins on name clashes */
  /** `/` 菜单 = 服务端命令（含项目里的自定义命令）+ 内置命令，同名以服务端为准 */
  const slashItems = useMemo(() => {
    if (commandQuery === undefined) {
      return [] as Array<{ key: string; label: string; detail?: string; icon: string; run: () => void }>;
    }
    const hit = (name: string) => name.toLowerCase().includes(commandQuery);
    const fromServer = props.commands
      .filter((command) => hit(command.name))
      .map((command) => ({
        key: `c:${command.name}`,
        label: `/${command.name}`,
        detail: command.description,
        icon: "symbol-event",
        run: () => applyCommand(command),
      }));
    const fromBuiltin = builtinCommands
      .filter((command) => hit(command.name) && !props.commands.some((item) => item.name === command.name))
      .map((command) => ({
        key: `b:${command.name}`,
        label: `/${command.name}`,
        detail: command.description,
        icon: "zap",
        run: () => {
          if (command.takesArgs) {
            setComposer({ text: `/${command.name} ` });
            setMention(null);
            textarea.current?.focus();
            return;
          }
          setComposer({ text: "" });
          setMention(null);
          void command.run("");
        },
      }));
    return [...fromServer, ...fromBuiltin].slice(0, 50);
    // builtinCommands is rebuilt on every render but its content is stable, so only query and server commands
    // matter here
    // builtinCommands 每次渲染重建，但内容稳定，这里只需跟随 query 与服务端命令变化
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [commandQuery, props.commands]);

  /** Whether the `/` popup is visible (stays hidden after Esc until the text changes) */
  /** `/` 弹层是否可见（Esc 关掉后保持隐藏直到文本变化） */
  const slashOpen = !slashHidden && commandQuery !== undefined && slashItems.length > 0;

  // The upstream model pill shows the model name (falling back to the id), not "provider/id"
  // 上游模型胶囊显示的是模型 name（fallback 到 id），不是 "provider/id"
  const currentModel =
    props.models.find(
      (model) => model.id === props.model?.id && (model.providerID ?? model.provider?.id) === props.model?.providerID,
    )?.name ??
    props.model?.id ??
    "";
  const mcpConnected = props.mcp.filter((server) => server.status?.status === "connected").length;
  const mcpError = props.mcp.some((server) => server.status?.status === "failed");
  // Prefer the name from the list (Build); without a list, capitalise the id as a fallback
  // 展示名优先取列表里的 name（Build），没有列表时把 id 首字母大写兜底
  const agentId = props.agent ?? "build";
  const currentAgent =
    props.agents.find((agent) => agent.id === agentId)?.name ??
    (agentId ? agentId.charAt(0).toUpperCase() + agentId.slice(1) : "Build");

  return (
    <div className="composer">
      {slashOpen ? (
        <div className="suggestions" role="listbox">
          {slashItems.map((item, index) => (
            <div
              key={item.key}
              role="option"
              aria-selected={index === slashCursor}
              className={classNames("suggestion", index === slashCursor && "selected")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={item.run}
              onMouseEnter={() => setSlashCursor(index)}
            >
              <i className={`codicon codicon-${item.icon}`} />
              <span className="suggestion-label">{item.label}</span>
              {item.detail ? <span className="suggestion-detail">{item.detail}</span> : null}
            </div>
          ))}
        </div>
      ) : null}

      {/* Explain an empty command list so pressing / never looks like a no-op */}
      {/* 命令列表为空时给一句说明，避免「按了 / 什么都没发生」的错觉 */}
      {commandQuery !== undefined && slashItems.length === 0 ? (
        <div className="suggestions" role="listbox">
          <div className="menu-empty">No matching command</div>
        </div>
      ) : null}

      {mention && mentionItems.length > 0 ? (
        <div className="suggestions" role="listbox">
          {mentionItems.map((item, index) => (
            <div
              key={item.key}
              role="option"
              aria-selected={index === cursor}
              className={classNames("suggestion", index === cursor && "selected")}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => applyMention(item.label, item.run)}
              onMouseEnter={() => setCursor(index)}
            >
              <i
                className={`codicon codicon-${
                  item.kind === "skill"
                    ? "lightbulb"
                    : item.kind === "agent"
                      ? "hubot"
                      : item.kind === "subagent"
                        ? "organization"
                        : item.kind === "folder"
                          ? "folder"
                          : "file"
                }`}
              />
              <span className="suggestion-label">{item.label}</span>
              {item.sub ? <span className="suggestion-detail">{item.sub}</span> : null}
            </div>
          ))}
        </div>
      ) : null}

      {attachments.length > 0 || props.attachedSkills.length > 0 ? (
        <div className="composer-files">
          {props.attachedSkills.map((skill) => (
            <span key={`skill-${skill.id}`} className="file-chip skill-chip" title={`Skill: ${skill.name}`}>
              <span className="codicon codicon-lightbulb" />
              {skill.id}
              <button type="button" className="chip-close" onClick={() => removeSkill(skill.id)} title="Remove skill">
                <span className="codicon codicon-close" />
              </button>
            </span>
          ))}
          {attachments.map((file) => (
            <span key={`${file.uri}-${file.range?.startLine ?? 0}`} className="file-chip">
              <span className="codicon codicon-file" />
              {shortPath(file.name, directory)}
              <button type="button" className="chip-close" onClick={() => removeAttachment(file.uri)} title="Remove">
                <span className="codicon codicon-close" />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      <textarea
        ref={textarea}
        className="composer-input"
        value={text}
        rows={1}
        placeholder={
          busy
            ? props.delivery === "steer"
              ? "Steer the agent… (sent into the current turn)"
              : "Queue a follow-up… (sent when the agent finishes)"
            : "Ask OpenCode anything… (@ to mention files, agents and skills, / for commands, ! for shell)"
        }
        onChange={(event) => {
          const value = event.target.value;
          setComposer({ text: value });
          // Recompute the @ state on input (the caret position is current inside onChange)
          // 输入时立即重算 @ 状态（光标位置在 onChange 里是最新的）
          setMention(readMention(value, event.target.selectionStart ?? value.length));
          setCursor(0);
        }}
        onClick={(event) => setMention(readMention(text, event.currentTarget.selectionStart ?? 0))}
        onKeyDown={onKeyDown}
        spellCheck={false}
      />

      <div className="composer-bar">
        <div className="composer-left">
          {/* Same order as upstream: agent, then model, then the tool buttons */}
          {/* 顺序与上游一致：先 agent，再 model，最后工具按钮 */}
          <div className="menu-wrap">
            <button type="button" className="pill" onClick={() => setMenu(menu === "agent" ? null : "agent")} title="Agent (Tab to cycle)">
              <span className="codicon codicon-hubot" />
              <span className="pill-text">{currentAgent}</span>
              <span className="codicon codicon-chevron-up" />
            </button>
            {menu === "agent" ? (
              <Menu onClose={() => setMenu(null)}>
                {primaryAgents.map((agent) => (
                  <button
                    key={agent.id}
                    type="button"
                    className={classNames("menu-item", agentId === agent.id && "active")}
                    onClick={() => {
                      setAgent(agent.id);
                      setMenu(null);
                    }}
                  >
                    <span className="menu-title">{agent.name}</span>
                    <span className="menu-sub">{agent.description}</span>
                    {agentId === agent.id ? <span className="codicon codicon-check" /> : null}
                  </button>
                ))}
              </Menu>
            ) : null}
          </div>

          <div className="menu-wrap">
            <button type="button" className="pill" onClick={() => setMenu(menu === "model" ? null : "model")} title="Model">
              <span className="codicon codicon-chip" />
              <span className="pill-text">{currentModel || "model"}</span>
              <span className="codicon codicon-chevron-up" />
            </button>
            {menu === "model" ? (
              <Menu onClose={() => setMenu(null)}>
                {props.models.length === 0 ? <div className="menu-empty">No models configured</div> : null}
                {props.models.map((model) => {
                  const ref: ModelRef = { id: model.id, providerID: model.providerID ?? model.provider?.id, variant: model.variant };
                  const active = props.model?.id === ref.id && props.model?.providerID === ref.providerID;
                  return (
                    <button
                      key={`${ref.providerID}/${ref.id}`}
                      type="button"
                      className={classNames("menu-item", active && "active")}
                      onClick={() => {
                        setModel(ref);
                        setMenu(null);
                      }}
                    >
                      <span className="menu-title">{model.name ?? model.id}</span>
                      <span className="menu-sub">{model.providerID ?? model.provider?.id}</span>
                      {active ? <span className="codicon codicon-check" /> : null}
                    </button>
                  );
                })}
              </Menu>
            ) : null}
          </div>

          <button
            type="button"
            className={classNames("icon-button", props.autoApprove && "on")}
            title={
              props.autoApprove
                ? "Auto-approve for the session started by your next message (click to disable)"
                : "Auto-approve for the session started by your next message (click to enable, off by default)"
            }
            onClick={() => props.onToggleAutoApprove(!props.autoApprove)}
          >
            <span className={classNames("codicon", props.autoApprove ? "codicon-pass-filled" : "codicon-pass")} />
          </button>

          {/*
           * MCP runtime state: icon plus a badge with the connected count, click to Start / Stop each one (runtime only,
           * a server restart resets it)
          */}
          {/* MCP 运行状态：图标 + 已连接数量徽章，点开可逐个 Start / Stop（仅运行时，重启服务端失效） */}
          <div className="menu-wrap">
            <button
              type="button"
              className="icon-button mcp-button"
              title={`MCP servers: ${mcpConnected} of ${props.mcp.length} connected — click to start or stop (runtime only)`}
              onClick={() => {
                const next = menu === "mcp" ? null : "mcp";
                setMenu(next);
                if (next && props.mcp.length === 0) void refreshMcp();
              }}
            >
              <span
                className={classNames(
                  "codicon",
                  "codicon-server",
                  mcpError ? "err" : "",
                  mcpConnected > 0 ? "ok" : "",
                )}
              />
              {props.mcp.length > 0 ? <span className="picker-badge">{mcpConnected}</span> : null}
            </button>
            {menu === "mcp" ? (
              <Menu onClose={() => setMenu(null)}>
                <div className="picker-note">Start or stop MCP servers for this workspace. Runtime only — cleared on server restart.</div>
                {props.mcp.length === 0 ? (
                  <div className="menu-empty">No MCP servers configured.</div>
                ) : (
                  props.mcp.map((server) => {
                    const status = server.status?.status;
                    const pending = mcpPending[server.name];
                    const connected = status === "connected";
                    return (
                      <div className="menu-item mcp-row" key={server.name} title={server.status?.error || server.name}>
                        <span
                          className={classNames(
                            "codicon",
                            pending
                              ? "codicon-loading codicon-modifier-spin"
                              : connected
                                ? "codicon-pass-filled ok"
                                : status === "failed"
                                  ? "codicon-error err"
                                  : status === "needs_auth"
                                    ? "codicon-key warn"
                                    : status === "pending"
                                      ? "codicon-loading codicon-modifier-spin"
                                      : "codicon-circle-large-outline",
                          )}
                        />
                        <span className="menu-title">{server.name}</span>
                        <span className="spacer" />
                        <button
                          type="button"
                          className={classNames("btn small", status === "failed" && "danger")}
                          disabled={Boolean(pending) || status === "pending"}
                          onClick={async (event) => {
                            event.stopPropagation();
                            setMcpPending((current) => ({ ...current, [server.name]: connected ? "stop" : "start" }));
                            await toggleMcp(server.name, connected);
                            setMcpPending((current) => {
                              const next = { ...current };
                              delete next[server.name];
                              return next;
                            });
                          }}
                        >
                          {pending === "start" ? "Starting…" : pending === "stop" ? "Stopping…" : connected ? "Stop" : status === "failed" ? "Retry" : "Start"}
                        </button>
                      </div>
                    );
                  })
                )}
                <div className="picker-footer">
                  <a
                    href="#"
                    onClick={(event) => {
                      event.preventDefault();
                      setPanel("settings");
                      setSettingsTab("mcp");
                      setMenu(null);
                    }}
                  >
                    <span className="codicon codicon-gear" /> Manage in settings
                  </a>
                </div>
              </Menu>
            ) : null}
          </div>

          <button type="button" className="icon-button" title="Attach files" onClick={() => void hostCall("attachFile")}>
            <span className="codicon codicon-attach" />
          </button>

          <button type="button" className="icon-button" title="Attach images" onClick={() => void hostCall("attachImage")}>
            <span className="codicon codicon-file-media" />
          </button>
        </div>

        <div className="composer-right">
          <ContextMeter sessionID={props.sessionID} />

          {busy ? (
            <div className="menu-wrap">
              <button type="button" className="pill subtle" onClick={() => setMenu(menu === "delivery" ? null : "delivery")} title="Delivery while running">
                <span className="pill-text">{props.delivery}</span>
                <span className="codicon codicon-chevron-down" />
              </button>
              {menu === "delivery" ? (
                <Menu onClose={() => setMenu(null)} align="right" up>
                  <button type="button" className="menu-item" onClick={() => { setComposer({ delivery: "steer" }); setMenu(null); }}>
                    <span className="menu-title">Steer</span>
                    <span className="menu-sub">Inject into the running turn</span>
                  </button>
                  <button type="button" className="menu-item" onClick={() => { setComposer({ delivery: "queue" }); setMenu(null); }}>
                    <span className="menu-title">Queue</span>
                    <span className="menu-sub">Wait for this turn to finish</span>
                  </button>
                </Menu>
              ) : null}
            </div>
          ) : null}

          {busy ? (
            <button type="button" className="send-button stop" onClick={() => void stop()} title="Stop">
              <span className="codicon codicon-debug-stop" />
            </button>
          ) : (
            <button
              type="button"
              className="send-button"
              disabled={!text.trim() && attachments.length === 0 && props.attachedSkills.length === 0}
              onClick={() => void submit()}
              title="Send"
            >
              <span className="codicon codicon-send" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function Menu({
  children,
  onClose,
  align = "left",
  up = false,
}: {
  children: React.ReactNode;
  onClose: () => void;
  align?: "left" | "right";
  /**
   * The composer sits at the bottom, so menus must open upwards or the panel edge clips them (`.menu.right`
   * opens downwards for the header)
   */
  /** 输入区贴底，菜单一律向上弹，否则会被面板下沿裁掉（`.menu.right` 默认是给顶栏用的向下弹） */
  up?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  return (
    <div ref={ref} className={classNames("menu", align === "right" && "right", up && "up")}>
      {children}
    </div>
  );
}
