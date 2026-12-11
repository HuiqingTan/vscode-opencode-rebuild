/**
 * Settings -> Agents / Skills / Commands (around upstream 35318-35860).
 * All three pages are plain lists fed from the catalog (state.agents / skills / commands).
 */
/**
 * Settings → Agents / Skills / Commands（对应上游 35318–35860 一带）。
 * 三页都是纯列表，数据来自 catalog（state.agents / skills / commands）。
 */
import { setComposer } from "../../actions";
import { closeSettings } from "../../actions";
import { useAppState } from "../../store";
import { PaneHead, Section, usePaneFilter } from "./parts";

export function AgentsPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const state = useAppState();
  const { match } = usePaneFilter(filter);
  const rows = state.agents.filter((agent) =>
    match(agent.id, agent.name, agent.description, agent.model ? `${agent.model.providerID}/${agent.model.id}` : undefined),
  );

  return (
    <>
      <PaneHead title="Agents" count={state.agents.length} filter={filter} setFilter={setFilter} />
      <Section title="Agents">
        <div className="list">
          {rows.length === 0 ? (
            <div className="muted small" style={{ padding: "4px" }}>
              No agents configured.
            </div>
          ) : (
            rows.map((agent) => (
              <div className="list-row wrap" key={agent.id}>
                <span className="dot" style={{ background: (agent as any).color ?? "var(--vscode-focusBorder)" }} />
                <span className="row-title">{agent.name || agent.id}</span>
                {agent.mode ? <span className="badge">{agent.mode}</span> : null}
                {agent.hidden ? <span className="badge">hidden</span> : null}
                {agent.model ? (
                  <span className="muted small">
                    {agent.model.providerID}/{agent.model.id}
                  </span>
                ) : null}
                {agent.description ? <div className="row-desc">{agent.description}</div> : null}
              </div>
            ))
          )}
        </div>
      </Section>
    </>
  );
}

export function SkillsPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const state = useAppState();
  const { match } = usePaneFilter(filter);
  const rows = state.skills.filter((skill) => match(skill.id, skill.name, skill.description));

  return (
    <>
      <PaneHead title="Skills" count={state.skills.length} filter={filter} setFilter={setFilter} />
      <Section title="Skills">
        <div className="list">
          {rows.length === 0 ? (
            <div className="muted small" style={{ padding: "4px" }}>
              No skills available.
            </div>
          ) : (
            rows.map((skill) => (
              <div className="list-row wrap" key={skill.id}>
                <span className="codicon codicon-lightbulb" />
                <span className="row-title">{skill.name || skill.id}</span>
                {skill.description ? <div className="row-desc">{skill.description}</div> : null}
              </div>
            ))
          )}
        </div>
      </Section>
    </>
  );
}

export function CommandsPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const state = useAppState();
  const { match } = usePaneFilter(filter);
  const rows = state.commands.filter((command) => match(command.name, command.description));

  return (
    <>
      <PaneHead title="Commands" count={state.commands.length} filter={filter} setFilter={setFilter} />
      <Section title="Commands">
        <div className="list">
          {rows.length === 0 ? (
            <div className="muted small" style={{ padding: "4px" }}>
              No commands available.
            </div>
          ) : (
            rows.map((command) => (
              <div
                className="list-row clickable"
                key={command.name}
                role="button"
                tabIndex={0}
                title="Insert into the composer"
                onClick={() => {
                  setComposer({ text: `/${command.name} ` });
                  closeSettings();
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  setComposer({ text: `/${command.name} ` });
                  closeSettings();
                }}
              >
                <code>/{command.name}</code>
                {command.description ? <span className="muted small">{command.description}</span> : null}
              </div>
            ))
          )}
        </div>
      </Section>
    </>
  );
}
