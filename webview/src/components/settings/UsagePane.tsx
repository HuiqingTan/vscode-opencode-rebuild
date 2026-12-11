/**
 * Settings -> Usage (upstream 37823-37950).
 *
 * Statistics come from experimental.session.stats({tools:"summary"}), limits from
 * experimental.usage.limits (which returns data:null on this machine's 2.4.4 server).
 */
/**
 * Settings → Usage（对应上游 37823–37950）。
 *
 * 统计来自 experimental.session.stats({tools:"summary"})，
 * 限额来自 experimental.usage.limits（本机 2.4.4 返回 data:null）。
 */
import { useState } from "react";
import { apiCall } from "../../host";
import { compact, fetchStats, money, relative, unwrapData, type SessionStats } from "./data";
import { AsyncGate, Field, PaneHead, Section, Stat, useAsync, usePaneFilter } from "./parts";

interface LimitBudget {
  id?: string;
  name?: string;
  scope?: string;
  per?: string;
  used?: number;
  limit?: number;
  resets?: number;
  resetsAt?: number;
}

interface LimitsPayload {
  budgets?: LimitBudget[];
}

export function UsagePane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const { match } = usePaneFilter(filter);
  const stats = useAsync<SessionStats>(fetchStats, []);
  const limits = useAsync<LimitsPayload>(
    async () => unwrapData<LimitsPayload>(await apiCall("experimental.usage.limits", {})) ?? {},
    [],
  );
  const [showModels, setShowModels] = useState(8);

  const models = (stats.data?.models ?? []).filter((row) =>
    match(row.model?.id, row.model?.providerID, row.model?.variant),
  );
  const budgets = limits.data?.budgets ?? [];

  return (
    <>
      <PaneHead title="Usage" filter={filter} setFilter={setFilter} />

      <Section title="All time">
        <AsyncGate state={stats} label="usage">
          {(data) => (
            <>
              <div className="stats">
                <Stat label="Sessions" value={compact(data.sessions)} />
                <Stat label="Prompts" value={compact(data.prompts)} />
                <Stat label="Steps" value={compact(data.steps)} />
                <Stat label="Cost" value={money(data.cost)} />
                <Stat label="Input" value={compact(data.tokens?.input)} />
                <Stat label="Output" value={compact(data.tokens?.output)} />
                <Stat label="Cache read" value={compact(data.tokens?.cache?.read)} />
                <Stat label="Streak" value={`${data.streak ?? 0}d`} />
              </div>

              {models.length > 0 ? (
                <div className="list">
                  {models.slice(0, showModels).map((row) => (
                    <div className="list-row" key={`${row.model?.providerID}/${row.model?.id}/${row.model?.variant ?? ""}`}>
                      <span className="codicon codicon-chip" />
                      <span className="row-title">
                        {row.model?.id}
                        {row.model?.variant && row.model.variant !== "default" ? ` · ${row.model.variant}` : ""}
                      </span>
                      <span className="muted small">{row.model?.providerID}</span>
                      <span className="spacer" />
                      <span className="muted small">
                        {compact(row.steps)} steps · {compact(row.tokens?.input)} in · {compact(row.tokens?.output)} out · {money(row.cost)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
              {models.length > showModels ? (
                <button type="button" className="more" onClick={() => setShowModels((value) => value + 8)}>
                  <span className="codicon codicon-chevron-down" />
                  Show {models.length - showModels} more…
                </button>
              ) : null}
            </>
          )}
        </AsyncGate>
      </Section>

      <Section title="Limits">
        <AsyncGate state={limits} label="limits">
          {() =>
            budgets.length === 0 ? (
              <div className="muted small" style={{ padding: "4px" }}>
                No limits configured.
              </div>
            ) : (
              budgets.map((budget, index) => {
                const used = Number(budget.used ?? 0);
                const limit = Number(budget.limit ?? 0);
                const ratio = limit > 0 ? Math.min(1, used / limit) : 0;
                const level = ratio >= 1 ? "err" : ratio >= 0.8 ? "warn" : "";
                const resets = budget.resets ?? budget.resetsAt;
                return (
                  <Field
                    key={budget.id ?? `${budget.name}-${index}`}
                    label={budget.name ?? budget.id ?? "budget"}
                    desc={[budget.scope, budget.per, resets ? `resets ${relative(resets)}` : undefined].filter(Boolean).join(" · ")}
                  >
                    <span className="meter">
                      <i className={level} style={{ width: `${Math.round(ratio * 100)}%` }} />
                    </span>
                    <span className="muted small">
                      {compact(used)} / {compact(limit)}
                    </span>
                  </Field>
                );
              })
            )
          }
        </AsyncGate>
      </Section>
    </>
  );
}
