/**
 * Settings -> Processes (shells, upstream 37557-37700).
 *
 * Two blocks: Shell commands (shell.list), Server terminals (pty.list).
 * Opening output and attaching to a terminal are delegated to the host (openShell / openPty).
 */
/**
 * Settings → Processes（shells，对应上游 37557–37700）。
 *
 * 两块：Shell commands（shell.list）、Server terminals（pty.list）。
 * 打开输出/附着到终端都交给宿主（openShell / openPty）。
 */
import { useState } from "react";
import { apiCall, hostCall } from "../../host";
import { toast } from "../../store";
import { fetchPtys, fetchShells, timestamp, type PtyInfo, type ShellInfo } from "./data";
import { AsyncGate, PaneHead, RefreshButton, Section, useAsync, usePaneFilter } from "./parts";

export function ProcessesPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const { match } = usePaneFilter(filter);
  const shells = useAsync<ShellInfo[]>(fetchShells, []);
  const ptys = useAsync<PtyInfo[]>(fetchPtys, []);
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [command, setCommand] = useState("");

  const shellRows = (shells.data ?? []).filter((shell) => match(shell.command, shell.status));
  const ptyRows = (ptys.data ?? []).filter((pty) => match(pty.title, pty.command, pty.status));

  async function removeShell(id: string) {
    try {
      await apiCall("shell.remove", { id });
      shells.reload();
    } catch (error) {
      toast("error", (error as Error).message);
    }
  }

  async function removePty(id: string) {
    try {
      await apiCall("pty.remove", { id });
      ptys.reload();
    } catch (error) {
      toast("error", (error as Error).message);
    }
  }

  async function createTerminal() {
    try {
      await hostCall("newPty", { title: title.trim() || undefined, command: command.trim() || undefined });
      setCreating(false);
      setTitle("");
      setCommand("");
      ptys.reload();
    } catch (error) {
      toast("error", (error as Error).message);
    }
  }

  return (
    <>
      <PaneHead title="Processes" filter={filter} setFilter={setFilter} />

      <Section title="Shell commands" actions={<RefreshButton onClick={shells.reload} />}>
        <AsyncGate state={shells} label="shell commands">
          {() =>
            shellRows.length === 0 ? (
              <div className="muted small" style={{ padding: "4px" }}>
                No shell commands.
              </div>
            ) : (
              <div className="list">
                {shellRows.map((shell) => {
                  const running = shell.status === "running";
                  return (
                    <div className="list-row" key={shell.id}>
                      {running ? <span className="spinner" /> : <span className="codicon codicon-terminal" />}
                      <code className="value-chip" title={shell.command}>
                        {(shell.command ?? shell.id).slice(0, 80)}
                      </code>
                      <span className="badge">{typeof shell.exitCode === "number" ? `exit ${shell.exitCode}` : shell.status ?? "done"}</span>
                      <span className="muted small">{timestamp(shell.time?.created ?? shell.time?.started)}</span>
                      <span className="spacer" />
                      <button type="button" className="link-btn" onClick={() => void hostCall("openShell", { id: shell.id, name: shell.command })}>
                        Output
                      </button>
                      <button type="button" className="icon-btn" title="Remove" onClick={() => void removeShell(shell.id)}>
                        <span className="codicon codicon-trash" />
                      </button>
                    </div>
                  );
                })}
              </div>
            )
          }
        </AsyncGate>
      </Section>

      <Section
        title="Server terminals"
        actions={
          <button type="button" className="btn small" onClick={() => setCreating(true)}>
            ＋ New
          </button>
        }
      >
        <AsyncGate state={ptys} label="terminals">
          {() =>
            ptyRows.length === 0 ? (
              <div className="muted small" style={{ padding: "4px" }}>
                No server terminals.
              </div>
            ) : (
              <div className="list">
                {ptyRows.map((pty) => (
                  <div className="list-row" key={pty.id}>
                    <span className="codicon codicon-terminal" />
                    <span className="row-title">{pty.title || pty.id}</span>
                    {pty.status ? <span className="badge">{pty.status}</span> : null}
                    <span className="spacer" />
                    <button type="button" className="link-btn" onClick={() => void hostCall("openPty", { id: pty.id, name: pty.title })}>
                      Attach
                    </button>
                    <button type="button" className="icon-btn" title="Remove" onClick={() => void removePty(pty.id)}>
                      <span className="codicon codicon-trash" />
                    </button>
                  </div>
                ))}
              </div>
            )
          }
        </AsyncGate>
      </Section>

      {creating ? (
        <div className="confirm-backdrop">
          <div className="confirm-card">
            <div className="confirm-title">New server terminal</div>
            <input className="input" value={title} placeholder="Title (optional)" onChange={(event) => setTitle(event.target.value)} />
            <input
              className="input"
              value={command}
              placeholder="Command to run (optional, e.g. bash -l)"
              onChange={(event) => setCommand(event.target.value)}
            />
            <div className="confirm-actions">
              <button type="button" className="btn" onClick={() => setCreating(false)}>
                Cancel
              </button>
              <button type="button" className="btn primary" onClick={() => void createTerminal()}>
                Create
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
