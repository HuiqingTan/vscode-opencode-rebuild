/**
 * Settings -> General (upstream 36290-36520).
 *
 * Sections: Server (connection state + inline connection sub-form + four action buttons), Behavior (six
 * switches),
 * Appearance (font size +/- in the 10-24 range, default 13).
 */
/**
 * Settings → General（对应上游 36290–36520）。
 *
 * 组成：Server（连接状态 + 内嵌连接子表单 + 四个操作按钮）、Behavior（六个开关）、
 * Appearance（字号 +/-，范围 10–24，默认 13）。
 */
import { useEffect, useMemo, useState } from "react";
import { hostCall } from "../../host";
import { saveSetting, toggleAutoApprove } from "../../actions";
import { useAppState, toast } from "../../store";
import { Field, PaneHead, Section, ToggleRow, usePaneFilter } from "./parts";

type Mode = "auto" | "service" | "standalone" | "url";

interface ConnectionConfig {
  mode?: Mode;
  url?: string;
  username?: string;
  binary?: string;
  hasPassword?: boolean;
}

const MODE_OPTIONS: Array<{ value: Mode; label: string }> = [
  { value: "auto", label: "Auto — find or start a server" },
  { value: "service", label: "Service — shared background server" },
  { value: "standalone", label: "Standalone — private server" },
  { value: "url", label: "URL — connect to a server URL" },
];

export function GeneralPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const state = useAppState();
  const { match } = usePaneFilter(filter);
  const connection = state.connection;
  const connected = connection.status === "connected";

  // Connection sub-form: pull the current configuration from the host when the page opens
  // 连接子表单：进页时从宿主取一次当前配置
  const [config, setConfig] = useState<ConnectionConfig>({});
  const [draftURL, setDraftURL] = useState("");
  const [draftUser, setDraftUser] = useState("");
  const [draftPassword, setDraftPassword] = useState("");
  const [draftBinary, setDraftBinary] = useState("");
  const [draftMode, setDraftMode] = useState<Mode | undefined>(undefined);
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    hostCall<ConnectionConfig>("getConnection")
      .then((info) => {
        if (cancelled) return;
        setConfig(info ?? {});
        setDraftMode(info?.mode);
        setDraftURL(info?.url ?? "");
        setDraftUser(info?.username ?? "");
        setDraftBinary(info?.binary ?? "");
        setDraftPassword("");
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const dirty = useMemo(() => {
    return (
      draftMode !== config.mode ||
      draftURL !== (config.url ?? "") ||
      draftUser !== (config.username ?? "") ||
      draftBinary !== (config.binary ?? "") ||
      draftPassword.length > 0
    );
  }, [config, draftMode, draftURL, draftUser, draftBinary, draftPassword]);

  async function saveAndReconnect() {
    setBusy(true);
    try {
      await hostCall("setConnection", {
        mode: draftMode,
        url: draftURL,
        username: draftUser,
        password: draftPassword || undefined,
        binary: draftBinary,
      });
      await hostCall("reconnect");
      toast("info", "Reconnecting…");
    } catch (error) {
      toast("error", (error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const mode = draftMode ?? config.mode ?? "auto";
  const fontSize = state.settings.fontSize;

  return (
    <>
      <PaneHead title="General" filter={filter} setFilter={setFilter} />

      {match("server", "connection", "status", "version", "workspace", "mode", "url", "username", "password", "binary", "reconnect", "restart", "logs") ? (
        <Section title="Server">
        <Field label="Status">
          <span className={connected ? "codicon codicon-pass-filled" : "codicon codicon-error"} style={{ color: connected ? "var(--ok)" : "var(--error)" }} />
          <span className="muted small">
            {connected ? "Connected" : connection.status === "connecting" ? "Connecting…" : connection.message ?? "Disconnected"}
          </span>
        </Field>

        {connected && connection.url ? (
          <Field label="Server">
            <code className="value-chip" title={connection.url}>
              {connection.url}
            </code>
          </Field>
        ) : null}

        <Field label="Version">
          <code className="value-chip">{connection.version ?? "unknown"}</code>
          <code className="value-chip">{connection.mode ?? mode}</code>
        </Field>

        <Field label="Workspace">
          {state.directories.length > 1 ? (
            <select
              className="input pselect"
              value={state.directory}
              onChange={(event) => void hostCall("setDirectory", { directory: event.target.value })}
            >
              {state.directories.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          ) : (
            <code className="value-chip" title={state.directory}>
              {state.directory}
            </code>
          )}
        </Field>

        {/* Connection sub-form (inline inside the Server section upstream) */}
        {/* 连接子表单（上游内嵌在 Server 小节里） */}
        <Field label="Mode">
          <select
            className="input pselect"
            value={mode}
            onChange={(event) => setDraftMode(event.target.value as Mode)}
          >
            {MODE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>

        {mode === "url" ? (
          <>
            <Field label="Server URL">
              <div className="pcontrol">
                <input className="input" value={draftURL} placeholder="http://127.0.0.1:4096" onChange={(event) => setDraftURL(event.target.value)} />
              </div>
            </Field>
            <Field label="Username">
              <div className="pcontrol">
                <input className="input" value={draftUser} placeholder="opencode" onChange={(event) => setDraftUser(event.target.value)} />
              </div>
            </Field>
            <Field label="Password">
              <div className="pcontrol">
                <input
                  className="input"
                  type={showPassword ? "text" : "password"}
                  value={draftPassword}
                  placeholder={config.hasPassword ? "••••••••  (blank = keep the stored password)" : "password (optional)"}
                  onChange={(event) => setDraftPassword(event.target.value)}
                />
                <button type="button" className="icon-btn" title="Show password" onClick={() => setShowPassword((value) => !value)}>
                  <span className={showPassword ? "codicon codicon-eye-closed" : "codicon codicon-eye"} />
                </button>
              </div>
            </Field>
          </>
        ) : (
          <Field label="Binary" desc="opencode executable; blank = found on PATH">
            <div className="pcontrol">
              <input className="input" value={draftBinary} placeholder="opencode" onChange={(event) => setDraftBinary(event.target.value)} />
            </div>
          </Field>
        )}

        {dirty ? (
          <div className="prow">
            <span className="spacer" />
            <button type="button" className="btn primary small" disabled={busy} onClick={() => void saveAndReconnect()}>
              ✓ Save &amp; reconnect
            </button>
          </div>
        ) : null}

        <div className="prow actions">
          <button type="button" className="btn small" onClick={() => void hostCall("reconnect")}>
            <span className="codicon codicon-plug" />
            Reconnect
          </button>
          <button type="button" className="btn small" onClick={() => void hostCall("restartServer")}>
            <span className="codicon codicon-debug-restart" />
            Restart
          </button>
          <button type="button" className="btn small" onClick={() => location.reload()}>
            <span className="codicon codicon-refresh" />
            Reload config
          </button>
          <button type="button" className="btn small" onClick={() => void hostCall("showLogs")}>
            <span className="codicon codicon-output" />
            Logs
          </button>
        </div>
        </Section>
      ) : null}

      {match("behavior", "reasoning", "tool output", "enter to send", "steer", "editor context", "auto approve") ? (
        <Section title="Behavior">
          <ToggleRow label="Show reasoning" on={state.settings.showReasoning} onToggle={(next) => void saveSetting("chat.showReasoning", next)} />
          <ToggleRow label="Expand tool output" on={state.settings.expandToolOutput} onToggle={(next) => void saveSetting("chat.expandToolOutput", next)} />
          <ToggleRow label="Enter to send" on={state.settings.enterToSend} onToggle={(next) => void saveSetting("chat.enterToSend", next)} />
          <ToggleRow
            label="Steer while busy"
            on={state.settings.defaultDelivery === "steer"}
            onToggle={(next) => void saveSetting("chat.defaultDelivery", next ? "steer" : "queue")}
          />
          <ToggleRow
            label="Include active editor"
            desc="attach the open file context to prompts"
            on={state.settings.includeActiveEditorContext}
            onToggle={(next) => void saveSetting("chat.includeActiveEditorContext", next)}
          />
          <ToggleRow
            label="Auto-approve permissions"
            desc="skip all permission prompts — dangerous"
            danger
            on={state.settings.autoApprove}
            onToggle={(next) => void toggleAutoApprove(next)}
          />
          <div className="prow">
            <a href="#" onClick={(event) => { event.preventDefault(); void hostCall("openSettingsJson"); }}>
              ⚙ Open settings.json
            </a>
          </div>
        </Section>
      ) : null}

      {match("appearance", "font", "font size", "text size", "size") ? (
        <Section title="Appearance">
        <Field label="Font size">
          <button type="button" className="icon-btn" title="Smaller" onClick={() => void saveSetting("chat.fontSize", Math.max(10, fontSize - 1))}>
            <span className="codicon codicon-dash" />
          </button>
          <code className="value-chip">{fontSize}px</code>
          <button type="button" className="icon-btn" title="Larger" onClick={() => void saveSetting("chat.fontSize", Math.min(24, fontSize + 1))}>
            <span className="codicon codicon-add" />
          </button>
          {fontSize !== 13 ? (
            <button type="button" className="link-btn" onClick={() => void saveSetting("chat.fontSize", 13)}>
              Reset
            </button>
          ) : null}
        </Field>
        </Section>
      ) : null}
    </>
  );
}
