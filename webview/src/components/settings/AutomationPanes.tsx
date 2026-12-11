/**
 * Settings -> Automations / Jobs (upstream 35383-35620, 36540-36640).
 *
 * Both experimental endpoints return 404 on older servers and the page then explains that the server does not
 * expose the API, same as upstream.
 */
/**
 * Settings → Automations / Jobs（对应上游 35383–35620、36540–36640）。
 *
 * 这两个 experimental 接口在老服务端上是 404，页面按上游显示“服务端不暴露该接口”的说明。
 */
import { useState } from "react";
import { apiCall } from "../../host";
import { useAppState, toast } from "../../store";
import { fetchAutomations, fetchJobs, relative, timestamp, type AutomationInfo, type JobInfo } from "./data";
import { AsyncGate, PaneHead, RefreshButton, Section, useAsync, usePaneFilter } from "./parts";

/** 404 / method not found -> treat it as an experimental API the server does not expose */
/** 404 / 找不到方法 → 认为服务端没这个实验接口 */
function isMissingAPI(message: string | undefined): boolean {
  if (!message) return false;
  return /404|not found|unknown method|not implemented/i.test(message);
}

function triggerText(trigger: AutomationInfo["trigger"]): string {
  if (!trigger) return "";
  switch (trigger.type) {
    case "cron":
      return `cron ${trigger.cron ?? ""}`.trim();
    case "at":
      return `at ${typeof trigger.at === "number" ? timestamp(trigger.at) : trigger.at ?? ""}`.trim();
    case "every":
      return `every ${typeof trigger.every === "number" ? `${Math.round(trigger.every / 60000)} minutes` : trigger.every ?? ""}`.trim();
    case "event":
      return `event ${trigger.event ?? ""}`.trim();
    default:
      return trigger.type ?? "";
  }
}

export function AutomationsPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const state = useAppState();
  const { match } = usePaneFilter(filter);
  const automations = useAsync<AutomationInfo[]>(fetchAutomations, [state.sessionID, state.connection.status]);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [type, setType] = useState<"in" | "at" | "every" | "cron">("in");
  const [when, setWhen] = useState("");
  const [timezone, setTimezone] = useState("");
  const [expires, setExpires] = useState("");
  const [prompt, setPrompt] = useState("");
  const [creating, setCreating] = useState(false);

  const connected = state.connection.status === "connected";
  const missing = isMissingAPI(automations.error);
  const rows = (automations.data ?? []).filter((item) => match(item.name, item.id, triggerText(item.trigger), item.status));

  async function create() {
    setCreating(true);
    try {
      await apiCall("experimental.automation.create", {
        sessionID: state.sessionID,
        name,
        trigger: { type, value: when || undefined },
        timezone: timezone || undefined,
        expires: expires || undefined,
        prompt,
      });
      setFormOpen(false);
      setName("");
      setWhen("");
      setPrompt("");
      automations.reload();
      toast("info", "Automation created");
    } catch (error) {
      toast("error", (error as Error).message);
    } finally {
      setCreating(false);
    }
  }

  async function action(code: "pause" | "resume" | "run" | "delete", id: string) {
    try {
      await apiCall(`experimental.automation.${code}`, { id });
      automations.reload();
    } catch (error) {
      toast("error", (error as Error).message);
    }
  }

  return (
    <>
      <PaneHead title="Automations" count={connected ? automations.data?.length : undefined} filter={filter} setFilter={setFilter} />

      <Section
        title="Automations"
        actions={
          <>
            <button type="button" className="btn small" onClick={() => setFormOpen(true)}>
              New automation
            </button>
            <RefreshButton onClick={automations.reload} />
          </>
        }
      >
        {missing ? (
          <div className="muted small" style={{ padding: "4px" }}>
            The connected server (OpenCode {state.connection.version ?? "unknown"}) doesn’t expose the experimental automations
            API, so automations can’t be listed or created here.
          </div>
        ) : (
          <AsyncGate state={automations} label="automations">
            {() =>
              rows.length === 0 ? (
                <div className="muted small" style={{ padding: "4px" }}>
                  No automations.
                </div>
              ) : (
                <div className="list">
                  {rows.map((item) => {
                    const paused = item.paused || item.status === "paused";
                    return (
                      <div className="list-row wrap" key={item.id}>
                        <span className={`codicon ${paused ? "codicon-debug-pause" : item.status === "error" ? "codicon-error" : "codicon-watch"}`} />
                        <span className="row-title">{item.name || item.id}</span>
                        <span className="muted small">{triggerText(item.trigger)}</span>
                        <span className="badge">{item.status ?? (paused ? "paused" : "active")}</span>
                        {item.next ? <span className="muted small">next {relative(item.next)}</span> : null}
                        <span className="spacer" />
                        <button type="button" className="btn small" onClick={() => void action("run", item.id)}>
                          Run now
                        </button>
                        <button type="button" className="btn small" onClick={() => void action(paused ? "resume" : "pause", item.id)}>
                          {paused ? "Resume" : "Pause"}
                        </button>
                        <button type="button" className="icon-btn" title="Delete" onClick={() => void action("delete", item.id)}>
                          <span className="codicon codicon-trash" />
                        </button>
                      </div>
                    );
                  })}
                </div>
              )
            }
          </AsyncGate>
        )}
      </Section>

      <Section title="New automation">
        {!formOpen ? (
          <button type="button" className="btn" onClick={() => setFormOpen(true)}>
            Open the new-automation form
          </button>
        ) : (
          <div className="automation-grid">
            <input className="input half" value={name} placeholder="name" onChange={(event) => setName(event.target.value)} />
            <select className="input half" value={type} onChange={(event) => setType(event.target.value as typeof type)}>
              <option value="in">in (after a delay)</option>
              <option value="at">at (once, at a date &amp; time)</option>
              <option value="every">every (repeating interval)</option>
              <option value="cron">cron</option>
            </select>
            <input
              className="input"
              type={type === "at" ? "datetime-local" : "text"}
              value={when}
              placeholder={
                type === "at"
                  ? "at: pick a date & time"
                  : type === "in"
                    ? "in: 5 minutes"
                    : type === "every"
                      ? "every: 2 hours"
                      : "cron: 0 9 * * 1-5"
              }
              onChange={(event) => setWhen(event.target.value)}
            />
            <input className="input half" value={timezone} placeholder="timezone (optional)" onChange={(event) => setTimezone(event.target.value)} />
            <input className="input half" type="datetime-local" value={expires} onChange={(event) => setExpires(event.target.value)} />
            <textarea className="input" rows={2} value={prompt} placeholder="prompt" onChange={(event) => setPrompt(event.target.value)} />
            <button type="button" className="btn primary" disabled={creating || !name.trim()} onClick={() => void create()}>
              Create automation
            </button>
          </div>
        )}
      </Section>
    </>
  );
}

export function JobsPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const state = useAppState();
  const { match } = usePaneFilter(filter);
  const jobs = useAsync<JobInfo[]>(fetchJobs, [state.sessionID, state.connection.status]);
  const missing = isMissingAPI(jobs.error);
  const rows = (jobs.data ?? []).filter((job) => match(job.title, job.kind, job.status, job.sessionTitle));

  async function cancel(id: string) {
    try {
      await apiCall("experimental.job.cancel", { id });
      jobs.reload();
    } catch (error) {
      toast("error", (error as Error).message);
    }
  }

  return (
    <>
      <PaneHead title="Jobs" filter={filter} setFilter={setFilter} />
      <Section title="Background jobs" actions={<RefreshButton onClick={jobs.reload} />}>
        {missing ? (
          <div className="muted small" style={{ padding: "4px" }}>
            The connected server (OpenCode {state.connection.version ?? "unknown"}) doesn’t expose the experimental jobs API, so
            background jobs can’t be listed or cancelled here.
          </div>
        ) : (
          <AsyncGate state={jobs} label="jobs">
            {() =>
              rows.length === 0 ? (
                <div className="muted small" style={{ padding: "4px" }}>
                  No background jobs in this session.
                </div>
              ) : (
                <div className="list">
                  {rows.map((job) => {
                    const status = job.status ?? "";
                    const icon =
                      status === "running" ? "spinner" : status === "completed" ? "codicon-pass-filled" : status === "error" ? "codicon-error" : "codicon-circle-large-outline";
                    return (
                      <div className="list-row wrap" key={job.id}>
                        {icon === "spinner" ? <span className="spinner" /> : <span className={`codicon ${icon}`} />}
                        <span className="row-title">{job.title || job.id}</span>
                        {job.kind ? <span className="badge">{job.kind}</span> : null}
                        {status ? <span className="badge">{status}</span> : null}
                        {job.sessionTitle ? <span className="muted small">{job.sessionTitle}</span> : null}
                        <span className="muted small">{timestamp(job.time?.created)}</span>
                        <span className="spacer" />
                        <button type="button" className="btn small" onClick={() => void cancel(job.id)}>
                          Cancel
                        </button>
                      </div>
                    );
                  })}
                </div>
              )
            }
          </AsyncGate>
        )}
      </Section>
    </>
  );
}
