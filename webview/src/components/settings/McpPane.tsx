/**
 * Settings -> MCP (upstream 36800-36990).
 *
 * Three blocks: Servers (mcp.list + connect/disconnect/remove), Add server (experimental.mcp.add),
 * Resources (resources and templates from mcp.resource.catalog).
 */
/**
 * Settings → MCP（对应上游 36800–36990）。
 *
 * 三块：Servers（mcp.list + connect/disconnect/remove）、Add server（experimental.mcp.add）、
 * Resources（mcp.resource.catalog 的 resources + templates）。
 */
import { useState } from "react";
import { apiCall } from "../../host";
import { refreshMcp, refreshMcpTemplates, toggleMcp } from "../../actions";
import { useAppState, toast } from "../../store";
import { AsyncGate, ErrorRetry, PaneHead, RefreshButton, Section, useAsync, usePaneFilter } from "./parts";
import { unwrapData } from "./data";

interface ResourceCatalog {
  resources?: Array<{ server?: string; name?: string; uri?: string; description?: string; mimeType?: string }>;
  templates?: Array<{ server?: string; name?: string; uriTemplate?: string; description?: string }>;
}

const NAME_PATTERN = /^[\w-]+$/;

export function McpPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const state = useAppState();
  const { match } = usePaneFilter(filter);
  const catalog = useAsync<ResourceCatalog>(
    async () => unwrapData<ResourceCatalog>(await apiCall("mcp.resource.catalog", {})) ?? {},
    [],
  );

  const [editing, setEditing] = useState<string>("");
  const [name, setName] = useState("");
  const [type, setType] = useState<"local" | "remote">("local");
  const [command, setCommand] = useState("");
  const [url, setUrl] = useState("");
  const [environment, setEnvironment] = useState("");
  const [saving, setSaving] = useState(false);

  const servers = state.mcp.filter((server) => match(server.name, server.status.status, server.status.error));
  const resources = (catalog.data?.resources ?? []).filter((item) => match(item.name, item.uri, item.server, item.description));
  const templates = (catalog.data?.templates ?? []).filter((item) => match(item.name, item.uriTemplate, item.server, item.description));

  function resetForm() {
    setEditing("");
    setName("");
    setType("local");
    setCommand("");
    setUrl("");
    setEnvironment("");
  }

  async function save() {
    if (!NAME_PATTERN.test(name) || (type === "local" ? !command.trim() : !url.trim())) {
      toast("error", "Name must match ^[\\w-]+$ and the command/URL can't be empty");
      return;
    }
    setSaving(true);
    try {
      await apiCall("experimental.mcp.add", {
        name,
        type,
        ...(type === "local"
          ? { command, environment: environment.trim() ? environment : undefined }
          : { url }),
      });
      // Upstream leaves the forced restart of main to the server, here the list is simply refreshed
      // 上游把 main 的是否强制重启交给服务端，这里直接刷新列表
      await refreshMcp();
      await catalog.reload();
      resetForm();
      toast("info", `${name} saved`);
    } catch (error) {
      toast("error", (error as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function remove(server: string) {
    try {
      await apiCall("experimental.mcp.remove", { name: server });
      await refreshMcp();
    } catch (error) {
      toast("error", (error as Error).message);
    }
  }

  return (
    <>
      <PaneHead title="MCP" filter={filter} setFilter={setFilter} />

      <Section title="Servers" count={state.mcp.length} actions={<RefreshButton onClick={() => void refreshMcp()} />}>
        {servers.length === 0 ? (
          <div className="muted small" style={{ padding: "4px" }}>
            No MCP servers configured.
          </div>
        ) : (
          <div className="list">
            {servers.map((server) => {
              const status = server.status.status;
              const icon =
                status === "connected"
                  ? "codicon-pass-filled"
                  : status === "error"
                    ? "codicon-error"
                    : "codicon-circle-large-outline";
              const color = status === "connected" ? "var(--ok)" : status === "error" ? "var(--error)" : "var(--muted)";
              return (
                <div className="list-row wrap" key={server.name}>
                  <span className={`codicon ${icon}`} style={{ color }} />
                  <span className="row-title">{server.name}</span>
                  <span className="muted small">
                    {status}
                    {typeof server.tools === "number" ? ` · ${server.tools} tools` : ""}
                  </span>
                  {server.status.error ? (
                    <span className="muted small" style={{ color: "var(--error)", flexBasis: "100%", paddingLeft: "22px" }}>
                      {server.status.error}
                    </span>
                  ) : null}
                  <span className="spacer" />
                  <button type="button" className="btn small" onClick={() => void toggleMcp(server.name, status === "connected")}>
                    {status === "connected" ? "Disconnect" : "Connect"}
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Edit"
                    onClick={() => {
                      setEditing(server.name);
                      setName(server.name);
                      setType("local");
                    }}
                  >
                    <span className="codicon codicon-edit" />
                  </button>
                  <button type="button" className="icon-btn" title="Remove" onClick={() => void remove(server.name)}>
                    <span className="codicon codicon-trash" />
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </Section>

      <Section title="Add server">
        <div className="form-grid">
          <input
            className="input grow"
            value={name}
            placeholder="name"
            disabled={Boolean(editing)}
            onChange={(event) => setName(event.target.value)}
          />
          <select className="input" value={type} onChange={(event) => setType(event.target.value as "local" | "remote")}>
            <option value="local">local (command)</option>
            <option value="remote">remote (URL)</option>
          </select>
          {type === "local" ? (
            <>
              <input
                className="input"
                style={{ flexBasis: "100%" }}
                value={command}
                placeholder="npx -y @modelcontextprotocol/server-filesystem ."
                onChange={(event) => setCommand(event.target.value)}
              />
              <textarea
                className="input"
                style={{ flexBasis: "100%" }}
                rows={2}
                value={environment}
                placeholder="environment (one KEY=value per line, optional)"
                onChange={(event) => setEnvironment(event.target.value)}
              />
            </>
          ) : (
            <input
              className="input"
              style={{ flexBasis: "100%" }}
              value={url}
              placeholder="https://example.com/mcp"
              onChange={(event) => setUrl(event.target.value)}
            />
          )}
          <button type="button" className="btn primary" disabled={saving} onClick={() => void save()}>
            {editing ? "Save" : "Add"}
          </button>
          {editing ? (
            <button type="button" className="btn" onClick={resetForm}>
              Cancel
            </button>
          ) : null}
        </div>
      </Section>

      <Section title="Resources" count={resources.length + templates.length} actions={<RefreshButton onClick={catalog.reload} />}>
        <AsyncGate state={catalog} label="resources">
          {() =>
            resources.length + templates.length === 0 ? (
              <div className="muted small" style={{ padding: "4px" }}>
                No resources exposed.
              </div>
            ) : (
              <div className="list">
                {templates.map((template, index) => (
                  <div className="list-row resource-row" key={`t-${template.server}-${template.name}-${index}`}>
                    <span className="codicon codicon-zap" />
                    <div className="resource-main">
                      <div className="resource-head">
                        <span className="row-title">{template.name}</span>
                        <span className="badge badge-template">template</span>
                        <span className="muted small">{template.server}</span>
                      </div>
                      <code className="resource-uri">{template.uriTemplate}</code>
                      {template.description ? <div className="row-desc">{template.description}</div> : null}
                    </div>
                  </div>
                ))}
                {resources.map((resource, index) => (
                  <div className="list-row resource-row" key={`r-${resource.server}-${resource.uri}-${index}`}>
                    <span className="codicon codicon-file" />
                    <div className="resource-main">
                      <div className="resource-head">
                        <span className="row-title">{resource.name}</span>
                        <span className="badge">resource</span>
                        <span className="muted small">{resource.server}</span>
                      </div>
                      <code className="resource-uri">{resource.uri}</code>
                      {resource.description ? <div className="row-desc">{resource.description}</div> : null}
                    </div>
                  </div>
                ))}
              </div>
            )
          }
        </AsyncGate>
        {catalog.error ? <ErrorRetry message="Couldn't load resources." onRetry={catalog.reload} /> : null}
      </Section>
    </>
  );
}
