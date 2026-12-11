/** Settings -> Permissions / Worktrees (upstream 37179-37233, 37955-38043). */
/**
 * Settings → Permissions / Worktrees（对应上游 37179–37233、37955–38043）。
 */
import { useState } from "react";
import { apiCall } from "../../host";
import { toast } from "../../store";
import { fetchProjectID, fetchSavedPermissions, fetchWorktrees, timestamp, type SavedPermission, type WorktreeInfo } from "./data";
import { AsyncGate, PaneHead, RefreshButton, Section, useAsync, usePaneFilter } from "./parts";

export function PermissionsPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const { match } = usePaneFilter(filter);
  const saved = useAsync<SavedPermission[]>(fetchSavedPermissions, []);
  const rows = (saved.data ?? []).filter((item) => match(item.action, item.resource));

  async function remove(permission: SavedPermission) {
    try {
      await apiCall("permission.saved.remove", { id: permission.id, action: permission.action, resource: permission.resource });
      saved.reload();
    } catch (error) {
      toast("error", (error as Error).message);
    }
  }

  return (
    <>
      <PaneHead title="Permissions" filter={filter} setFilter={setFilter} />
      <Section title="Saved permissions" actions={<RefreshButton onClick={saved.reload} />}>
        <AsyncGate state={saved} label="permissions">
          {() =>
            rows.length === 0 ? (
              <div className="muted small" style={{ padding: "4px" }}>
                No saved permissions. Choosing “Always allow” on a prompt saves a rule here.
              </div>
            ) : (
              <div className="list">
                {rows.map((permission, index) => (
                  <div className="list-row" key={permission.id ?? `${permission.action}-${permission.resource}-${index}`}>
                    <span className="codicon codicon-shield" />
                    <span className="row-title">{permission.action ?? "allow"}</span>
                    <code className="value-chip" title={permission.resource}>
                      {permission.resource ?? "—"}
                    </code>
                    <span className="spacer" />
                    <span className="muted small">{timestamp(permission.updatedAt ?? permission.updated)}</span>
                    <button type="button" className="icon-btn" title="Remove rule" onClick={() => void remove(permission)}>
                      <span className="codicon codicon-trash" />
                    </button>
                  </div>
                ))}
              </div>
            )
          }
        </AsyncGate>
      </Section>
    </>
  );
}

export function WorktreesPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const { match } = usePaneFilter(filter);
  const worktrees = useAsync<WorktreeInfo[]>(fetchWorktrees, []);
  const [branch, setBranch] = useState("");
  const [creating, setCreating] = useState(false);
  const [confirming, setConfirming] = useState("");
  const rows = (worktrees.data ?? []).filter((item) => match(item.directory, item.strategy));

  async function create() {
    setCreating(true);
    try {
      const projectID = await fetchProjectID();
      await apiCall("worktree.create", { projectID, branch: branch.trim() || undefined });
      setBranch("");
      worktrees.reload();
    } catch (error) {
      toast("error", (error as Error).message);
    } finally {
      setCreating(false);
    }
  }

  async function remove(directory: string) {
    try {
      const projectID = await fetchProjectID();
      await apiCall("worktree.remove", { projectID, directory });
      setConfirming("");
      worktrees.reload();
    } catch (error) {
      toast("error", (error as Error).message);
    }
  }

  return (
    <>
      <PaneHead title="Worktrees" count={worktrees.data?.length} filter={filter} setFilter={setFilter} />
      <Section title="Worktrees" actions={<RefreshButton onClick={worktrees.reload} />}>
        <AsyncGate state={worktrees} label="worktrees">
          {() =>
            rows.length === 0 ? (
              <div className="muted small" style={{ padding: "4px" }}>
                No worktrees.
              </div>
            ) : (
              <div className="list">
                {rows.map((worktree) => (
                  <div className="list-row" key={worktree.directory}>
                    <span className="codicon codicon-git-branch" />
                    <code className="value-chip" title={worktree.directory}>
                      {worktree.directory}
                    </code>
                    {worktree.strategy ? <span className="muted small">{worktree.strategy}</span> : null}
                    <span className="spacer" />
                    {confirming === worktree.directory ? (
                      <>
                        <button type="button" className="btn small danger" onClick={() => void remove(worktree.directory)}>
                          Confirm
                        </button>
                        <button type="button" className="btn small" onClick={() => setConfirming("")}>
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="icon-btn"
                        title="Remove worktree"
                        onClick={() => setConfirming(worktree.directory)}
                      >
                        <span className="codicon codicon-trash" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )
          }
        </AsyncGate>
      </Section>

      <Section title="Create worktree">
        <div className="form-grid">
          <input
            className="input grow"
            value={branch}
            placeholder="branch name (optional)"
            onChange={(event) => setBranch(event.target.value)}
          />
          <button type="button" className="btn primary" disabled={creating} onClick={() => void create()}>
            Create
          </button>
        </div>
      </Section>
    </>
  );
}
