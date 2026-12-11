/**
 * Settings panel shell (the 1.4.3 Settings route, webview.pretty.js 38096-38235).
 *
 * Layout:
 * div.settings
 * |- div.header <- back button + "Settings" + global search on the right
 * +- div.settings-split
 * |- nav.rail <- 14 icon-only entries stacked (tooltip after 300ms hover, optional warning dot)
 * +- div.settings-body <- the current sub-page
 *
 * Search: while non-empty the rail keeps only pages matching label / keywords, and when the current page is
 * filtered out the first match is selected automatically.
 */
/**
 * Settings 面板外壳（对应上游 1.4.3 的 Settings 路由，webview.pretty.js 38096–38235）。
 *
 * 布局：
 *   div.settings
 *   ├─ div.header      ← 返回按钮 + “Settings” + 右侧全局搜索
 *   └─ div.settings-split
 *      ├─ nav.rail     ← 14 个纯图标竖排（hover 300ms 出 tooltip，可选告警点）
 *      └─ div.settings-body ← 当前子页
 *
 * 搜索：非空时 rail 只保留 label / keywords 命中的页；当前页被过滤掉时自动跳到第一个命中页。
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { closeSettings, setSettingsFilter, setSettingsTab } from "../actions";
import { useAppState } from "../store";
import type { SettingsTab } from "../types";
import { GeneralPane } from "./settings/GeneralPane";
import { ProvidersPane } from "./settings/ProvidersPane";
import { ModelsPane } from "./settings/ModelsPane";
import { McpPane } from "./settings/McpPane";
import { AgentsPane, CommandsPane, SkillsPane } from "./settings/CatalogPanes";
import { PermissionsPane, WorktreesPane } from "./settings/MaintenancePanes";
import { AutomationsPane, JobsPane } from "./settings/AutomationPanes";
import { ProcessesPane } from "./settings/ProcessesPane";
import { UsagePane } from "./settings/UsagePane";
import { ContextPane } from "./ContextPane";
import { PaneBoundary, Section } from "./settings/parts";

/** Page table (upstream dp, its order is the rail order) */
/** 页签表（上游 dp，顺序即 rail 顺序） */
const TABS: Array<{ id: SettingsTab; icon: string; label: string }> = [
  { id: "general", icon: "settings-gear", label: "General" },
  { id: "providers", icon: "cloud", label: "Providers" },
  { id: "models", icon: "chip", label: "Models" },
  { id: "mcp", icon: "server", label: "MCP" },
  { id: "agents", icon: "hubot", label: "Agents" },
  { id: "skills", icon: "lightbulb", label: "Skills" },
  { id: "commands", icon: "symbol-event", label: "Commands" },
  { id: "permissions", icon: "shield", label: "Permissions" },
  { id: "worktrees", icon: "git-branch", label: "Worktrees" },
  { id: "automations", icon: "watch", label: "Automations" },
  { id: "jobs", icon: "tasklist", label: "Jobs" },
  { id: "context", icon: "pulse", label: "Context" },
  { id: "shells", icon: "terminal", label: "Processes" },
  { id: "usage", icon: "graph", label: "Usage" },
];

/** Search keyword table (upstream dz) */
/** 搜索关键词表（上游 dz） */
const KEYWORDS: Record<SettingsTab, string> = {
  general:
    "server connection status version workspace reconnect restart reload logs behavior enter to send reasoning tool output steer auto approve editor context open web ui tui",
  providers: "provider api key oauth command login credential auth connect key integration",
  models: "model variant provider default apply context tokens",
  mcp: "mcp server start stop resource prompt tool",
  agents: "agent model color mode description",
  skills: "skill description",
  commands: "command description",
  permissions: "permission allow always reject rule",
  worktrees: "worktree branch create remove",
  automations: "automation trigger cron pause resume delete schedule recurring prompt event",
  jobs: "job background cancel running shell subagent image video generation codemode task",
  context:
    "context window tokens budget compaction compact cache read write media prompt usage breakdown raw parts",
  shells: "process shell pty terminal kill",
  usage: "usage cost budget tokens spend limit",
};

export function SettingsPanel() {
  const state = useAppState();
  const tab = state.settingsTab;
  const search = state.settingsFilter;

  // Per-page filter: initialised from the global search term, reset when switching pages (upstream ht)
  // 页内 Filter：进页时为全局搜索词，切页时重置（上游 ht 的行为）
  const [paneFilter, setPaneFilter] = useState(search);
  useEffect(() => {
    setPaneFilter(search);
  }, [search, tab]);

  const matches = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return TABS;
    return TABS.filter(
      (item) => item.label.toLowerCase().includes(needle) || KEYWORDS[item.id].toLowerCase().includes(needle),
    );
  }, [search]);

  // The current page is filtered out -> jump to the first match
  // 当前页被搜索过滤掉 → 自动跳到第一个命中页
  useEffect(() => {
    if (matches.length === 0) return;
    if (!matches.some((item) => item.id === tab)) setSettingsTab(matches[0].id);
  }, [matches, tab]);

  // rail tooltip: appears after 300ms of hover (upstream behaviour)
  // rail tooltip：hover 300ms 后出现（上游行为）
  const [tip, setTip] = useState<{ label: string; top: number } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const dots = useMemo(() => {
    const map: Partial<Record<SettingsTab, boolean>> = {};
    map.general = state.connection.status === "error";
    map.mcp = state.mcp.some((server) => server.status.status === "error");
    return map;
  }, [state.connection.status, state.mcp]);

  const connected = state.connection.status === "connected";
  const body = (() => {
    if (matches.length === 0) {
      return (
        <div className="center muted" style={{ padding: "24px 10px" }}>
          No settings match “{search}”.
        </div>
      );
    }
    const props = { filter: paneFilter, setFilter: setPaneFilter };
    switch (tab) {
      case "general":
        return <GeneralPane {...props} />;
      case "providers":
        return <ProvidersPane {...props} />;
      case "models":
        return <ModelsPane {...props} />;
      case "mcp":
        return <McpPane {...props} />;
      case "agents":
        return <AgentsPane {...props} />;
      case "skills":
        return <SkillsPane {...props} />;
      case "commands":
        return <CommandsPane {...props} />;
      case "permissions":
        return <PermissionsPane {...props} />;
      case "worktrees":
        return <WorktreesPane {...props} />;
      case "automations":
        return <AutomationsPane {...props} />;
      case "jobs":
        return <JobsPane {...props} />;
      case "context":
        return (
          <>
            <div className="pane-head">
              <span className="pane-title">Context</span>
              <span className="spacer" />
              <input
                className="input pane-filter"
                value={paneFilter}
                placeholder="Filter"
                onChange={(event) => setPaneFilter(event.target.value)}
              />
            </div>
            <Section title="Context window">
              <ContextPane sessionID={state.sessionID} serverVersion={state.connection.version} />
            </Section>
          </>
        );
      case "shells":
        return <ProcessesPane {...props} />;
      case "usage":
        return <UsagePane {...props} />;
      default:
        return null;
    }
  })();

  return (
    <div className="settings">
      <div className="header">
        <button type="button" className="icon-btn" title="Back to chat" onClick={() => closeSettings()}>
          <span className="codicon codicon-arrow-left" />
        </button>
        <div className="title">
          <span className="title-text">Settings</span>
        </div>
        <span className="spacer" />
        <div className="settings-search">
          <span className="codicon codicon-search" />
          <input
            className="input"
            value={search}
            placeholder="Search settings…"
            onChange={(event) => setSettingsFilter(event.target.value)}
          />
          {search ? (
            <button type="button" className="icon-btn" title="Clear" onClick={() => setSettingsFilter("")}>
              <span className="codicon codicon-close" />
            </button>
          ) : null}
        </div>
      </div>

      {!connected && tab !== "general" ? (
        <div className="connection-banner error">
          <span className="codicon codicon-warning" />
          <span>{state.connection.message ?? "Not connected to the OpenCode server."}</span>
        </div>
      ) : null}

      <div className="settings-split">        <nav className="rail">
          {matches.length === 0 ? (
            <div className="muted small rail-empty">No settings match.</div>
          ) : (
            matches.map((item) => (
              <button
                key={item.id}
                type="button"
                className={item.id === tab ? "rail-item active" : "rail-item"}
                aria-label={item.label}
                onClick={() => setSettingsTab(item.id)}
                onMouseEnter={(event) => {
                  window.clearTimeout(timer.current);
                  const rect = event.currentTarget.getBoundingClientRect();
                  timer.current = window.setTimeout(() => setTip({ label: item.label, top: rect.top + rect.height / 2 }), 300);
                }}
                onMouseLeave={() => {
                  window.clearTimeout(timer.current);
                  setTip(null);
                }}
              >
                <span className={`codicon codicon-${item.icon}`} />
                {dots[item.id] ? <span className="rail-dot" /> : null}
              </button>
            ))
          )}
        </nav>

        <div className="settings-body">
          <PaneBoundary key={tab}>{body}</PaneBoundary>
        </div>
      </div>

      {tip ? (
        <div className="rail-tip" style={{ left: 52, top: tip.top }}>
          {tip.label}
        </div>
      ) : null}
    </div>
  );
}
