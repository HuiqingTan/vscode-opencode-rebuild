/**
 * Settings -> Models (upstream 37030-37176).
 *
 * The Default row comes from `model.default`; the list comes from `models` in the store (already loaded in the
 * catalog, 94 entries).
 */
/**
 * Settings → Models（对应上游 37030–37176）。
 *
 * Default 行来自 `model.default`；列表来自 store 的 `models`（catalog 里已拉好，94 条）。
 */
import { useEffect, useMemo, useState } from "react";
import { apiCall, hostCall } from "../../host";
import { setModel } from "../../actions";
import { useAppState, toast } from "../../store";
import { compact } from "./data";
import { Field, PaneHead, Section, ShowMore, useLimit, usePaneFilter } from "./parts";

interface DefaultModel {
  location?: unknown;
  data?: { id: string; providerID: string; name?: string } | null;
}

export function ModelsPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const state = useAppState();
  const { match } = usePaneFilter(filter);
  const limit = useLimit(8, 8);
  const [defaultID, setDefaultID] = useState<string>("");

  // the default model is fetched only once when the page opens
  // 默认模型只在进页时取一次
  useEffect(() => {
    apiCall<DefaultModel>("model.default", {})
      .then((result) => setDefaultID(result?.data ? `${result.data.providerID}/${result.data.id}` : ""))
      .catch(() => setDefaultID(""));
  }, []);

  const current = state.composer.model;
  const currentKey = current ? `${current.providerID}/${current.id}` : "";
  const rows = useMemo(
    () =>
      state.models.filter((model) =>
        match(
          model.id,
          model.name,
          model.providerID,
          model.provider?.id,
          model.provider?.name,
          `${model.providerID ?? model.provider?.id ?? ""}/${model.id}`,
        ),
      ),
    [state.models, match],
  );
  const visible = limit.slice(rows);

  async function makeDefault(providerID: string, id: string) {
    try {
      // upstream writes the opencode config file; here the host handles it (project-level config)
      // 上游写 opencode 配置文件；这里交给宿主处理（写项目级配置）
      await hostCall("setModelDefault", { providerID, id });
      setDefaultID(`${providerID}/${id}`);
    } catch (error) {
      toast("error", (error as Error).message);
    }
  }

  return (
    <>
      <PaneHead title="Models" count={rows.length} filter={filter} setFilter={setFilter} />

      <Section title="Default">
        <Field label="Default" desc="used for new sessions when no agent model is set">
          <code className="value-chip">{defaultID || "server default"}</code>
        </Field>
      </Section>

      <Section title="Available">
        <div className="muted small" style={{ padding: "0 0 4px" }}>
          Pick a model to use it in the current session (or the next one); “Make default” uses it for new sessions.
        </div>
        <div className="list">
          {visible.map((model) => {
            const providerID = model.providerID ?? model.provider?.id ?? "";
            const key = `${providerID}/${model.id}`;
            const inUse = key === currentKey;
            const isDefault = key === defaultID;
            const disabled = (model as any).disabled === true;
            const context = model.limit?.context;
            const status = (model as any).status as string | undefined;
            return (
              <div className="list-row" key={key || model.id}>
                <span className={disabled ? "codicon codicon-circle-slash" : "codicon codicon-chip"} />
                <span className="row-title">{model.name || model.id}</span>
                <span className="muted small">{key}</span>
                <span className="spacer" />
                {isDefault ? <span className="badge">default</span> : null}
                {inUse ? <span className="badge" style={{ background: "var(--ok)", color: "var(--vscode-editor-background)" }}>in use</span> : null}
                {context ? <span className="muted small">{compact(context)} ctx</span> : null}
                {status && status !== "active" ? <span className="badge">{status}</span> : null}
                <button
                  type="button"
                  className="btn small"
                  disabled={disabled}
                  onClick={() => setModel({ id: model.id, providerID, variant: (current as any)?.variant })}
                >
                  Use
                </button>
                {!isDefault && !disabled ? (
                  <button type="button" className="btn small" onClick={() => void makeDefault(providerID, model.id)}>
                    Make default
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
        {rows.length === 0 ? (
          <div className="muted small" style={{ padding: "4px" }}>
            No models match.
          </div>
        ) : null}
        <ShowMore remaining={rows.length - visible.length} onMore={limit.more} />
      </Section>
    </>
  );
}
