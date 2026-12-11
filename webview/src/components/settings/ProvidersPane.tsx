/**
 * Settings -> Providers (upstream 37380-37554).
 *
 * Three blocks: Configured (provider.list), Credentials (credential.list), Add provider (integration.list).
 */
/**
 * Settings → Providers（对应上游 37380–37554）。
 *
 * 三块：Configured（provider.list）、Credentials（credential.list）、Add provider（integration.list）。
 */
import { useEffect, useState } from "react";
import { apiCall, hostCall } from "../../host";
import { toast } from "../../store";
import {
  fetchCredentials,
  fetchIntegrations,
  fetchProviders,
  type CredentialInfo,
  type IntegrationInfo,
  type ProviderInfo,
} from "./data";
import { AsyncGate, ErrorRetry, PaneHead, RefreshButton, Section, ShowMore, useAsync, useLimit, usePaneFilter } from "./parts";

export function ProvidersPane({ filter, setFilter }: { filter: string; setFilter: (value: string) => void }) {
  const { match } = usePaneFilter(filter);
  const providers = useAsync<ProviderInfo[]>(fetchProviders, []);
  const credentials = useAsync<CredentialInfo[]>(fetchCredentials, []);
  const integrations = useAsync<IntegrationInfo[]>(fetchIntegrations, []);
  const limit = useLimit(6, 30);
  const [pending, setPending] = useState<string>("");

  // Refresh all three blocks when a configuration change happens (provider connected / disconnected)
  // 有配置变化（连接/断开 provider）时三块一起刷新
  useEffect(() => {
    if (pending) return;
    credentials.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const providerList = (providers.data ?? []).filter((item) => match(item.id, item.name, item.integrationID));
  const credentialList = (credentials.data ?? []).filter((item) => match(item.label, item.integrationID, item.value?.type));
  const integrationList = (integrations.data ?? []).filter((item) => match(item.id, item.name));
  const visibleIntegrations = limit.slice(integrationList);

  async function connectKey(integration: IntegrationInfo) {
    try {
      const key = await hostCall<string | undefined>("promptText", {
        title: `Connect ${integration.name ?? integration.id}`,
        prompt: "API key",
        password: true,
      });
      if (!key) return;
      setPending(integration.id);
      await apiCall("integration.connect.key", { integrationID: integration.id, key });
      toast("info", `${integration.name ?? integration.id} connected`);
      providers.reload();
      credentials.reload();
    } catch (error) {
      toast("error", (error as Error).message);
    } finally {
      setPending("");
    }
  }

  async function activate(credential: CredentialInfo) {
    try {
      await apiCall("credential.activate", { id: credential.id });
      credentials.reload();
      providers.reload();
    } catch (error) {
      toast("error", (error as Error).message);
    }
  }

  async function removeCredential(credential: CredentialInfo) {
    try {
      await apiCall("credential.remove", { id: credential.id });
      credentials.reload();
      providers.reload();
    } catch (error) {
      toast("error", (error as Error).message);
    }
  }

  return (
    <>
      <PaneHead title="Providers" filter={filter} setFilter={setFilter} />

      <Section
        title="Configured"
        count={providers.data?.length}
        actions={<RefreshButton onClick={providers.reload} />}
      >
        <AsyncGate state={providers} label="providers">
          {() =>
            providerList.length === 0 ? (
              <div className="muted small" style={{ padding: "4px" }}>
                No providers configured.
              </div>
            ) : (
              <div className="list">
                {providerList.map((provider) => {
                  const disabled = provider.activation === "disabled";
                  return (
                    <div className="list-row" key={provider.id}>
                      <span className={disabled ? "codicon codicon-circle-slash" : "codicon codicon-cloud"} />
                      <span className="row-title">{provider.name || provider.id}</span>
                      <span className="muted small">{provider.id}</span>
                      <span className="spacer" />
                      {provider.activation ? <span className="badge">{provider.activation}</span> : null}
                    </div>
                  );
                })}
              </div>
            )
          }
        </AsyncGate>
      </Section>

      <Section title="Credentials" actions={<RefreshButton onClick={credentials.reload} />}>
        <AsyncGate state={credentials} label="credentials">
          {() =>
            credentialList.length === 0 ? (
              <div className="muted small" style={{ padding: "4px" }}>
                No stored credentials.
              </div>
            ) : (
              <div className="list">
                {credentialList.map((credential) => (
                  <div className="list-row" key={credential.id}>
                    <span className="codicon codicon-key" />
                    <span className="row-title">{credential.label ?? credential.value?.type ?? "Credential"}</span>
                    <span className="muted small">
                      {credential.integrationID} · {credential.value?.type ?? "key"}
                    </span>
                    <span className="spacer" />
                    {!credential.active ? (
                      <button type="button" className="link-btn" onClick={() => void activate(credential)}>
                        Activate
                      </button>
                    ) : (
                      <span className="badge">active</span>
                    )}
                    <button type="button" className="icon-btn" title="Remove credential" onClick={() => void removeCredential(credential)}>
                      <span className="codicon codicon-trash" />
                    </button>
                  </div>
                ))}
              </div>
            )
          }
        </AsyncGate>
      </Section>

      <Section title="Add provider">
        <AsyncGate state={integrations} label="integrations">
          {() =>
            integrationList.length === 0 ? (
              <ErrorRetry message="Couldn't load integrations." onRetry={integrations.reload} />
            ) : (
              <>
                <div className="list">
                  {visibleIntegrations.map((integration) => {
                    const methods = integration.methods ?? [];
                    const needsAuth = (integration.connections ?? []).some((item) => item.needsAuth ?? item.needs_auth);
                    const connected = (integration.connections ?? []).length > 0;
                    const envNames = methods.filter((method) => method.type === "env").flatMap((method) => method.names ?? []);
                    const keyMethod = methods.find((method) => method.type === "key");
                    const icon = connected ? "codicon-pass-filled" : needsAuth ? "codicon-warning" : "codicon-circle-large-outline";
                    const iconColor = connected ? "var(--ok)" : needsAuth ? "var(--warn)" : "var(--muted)";
                    return (
                      <div className="list-row" key={integration.id}>
                        <span className={`codicon ${icon}`} style={{ color: iconColor }} />
                        <span className="row-title">{integration.name || integration.id}</span>
                        {envNames.length > 0 ? <span className="muted small">{envNames.join(", ")}</span> : null}
                        <span className="spacer" />
                        {methods
                          .filter((method) => method.type === "env")
                          .map((method) => (
                            <button
                              key={`env-${integration.id}`}
                              type="button"
                              className="btn small"
                              title={`Set ${(method.names ?? []).join(" / ")} in your environment`}
                              onClick={() => toast("info", `Set ${(method.names ?? []).join(" / ")} in your environment, then reload`)}
                            >
                              Env
                            </button>
                          ))}
                        {keyMethod ? (
                          <button
                            type="button"
                            className="btn small"
                            disabled={pending === integration.id}
                            onClick={() => void connectKey(integration)}
                          >
                            {(keyMethod.label ?? "API key").slice(0, 28)}
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                <ShowMore remaining={integrationList.length - visibleIntegrations.length} onMore={limit.more} />
              </>
            )
          }
        </AsyncGate>
      </Section>
    </>
  );
}
