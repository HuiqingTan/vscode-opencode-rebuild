/**
 * Data fetching and formatting for the Settings pages.
 *
 * All data goes through RPC forwarded by the host (`apiCall` -> chatManager callHost -> rpc.ts whitelist);
 * nothing is fetched here directly, so authentication and directory injection stay with the host.
 */
/**
 * Settings 各页的数据取数与格式化。
 *
 * 所有数据都走宿主转发的 RPC（`apiCall` → chatManager callHost → rpc.ts 白名单），
 * 不在这里直接 fetch，保证鉴权/目录注入都由宿主管。
 */
import { apiCall } from "../../host";

export interface ProviderInfo {
  id: string;
  integrationID?: string;
  name?: string;
  activation?: "enabled" | "disabled" | string;
  package?: string;
  settings?: Record<string, unknown>;
}

export interface ProviderMethod {
  type: "key" | "env" | "oauth" | string;
  names?: string[];
  label?: string;
}

export interface IntegrationInfo {
  id: string;
  name?: string;
  methods?: ProviderMethod[];
  connections?: Array<{ id?: string; active?: boolean; needsAuth?: boolean; needs_auth?: boolean; message?: string }>;
}

export interface CredentialInfo {
  id: string;
  integrationID: string;
  label?: string;
  active?: boolean;
  value?: { type?: string; key?: string };
}

export interface WorktreeInfo {
  directory: string;
  strategy?: string;
}

export interface SavedPermission {
  id?: string;
  action?: string;
  resource?: string;
  updatedAt?: number;
  updated?: number;
}

export interface ShellInfo {
  id: string;
  command?: string;
  status?: string;
  exitCode?: number;
  time?: { created?: number; started?: number; completed?: number };
}

export interface PtyInfo {
  id: string;
  title?: string;
  command?: string;
  status?: string;
}

export interface AutomationInfo {
  id: string;
  name?: string;
  paused?: boolean;
  status?: string;
  trigger?: { type?: string; cron?: string; at?: string | number; every?: string | number; event?: string };
  next?: number;
  prompt?: string;
}

export interface JobInfo {
  id: string;
  title?: string;
  sessionID?: string;
  sessionTitle?: string;
  kind?: string;
  status?: string;
  time?: { created?: number; updated?: number };
}

export interface UsageModelRow {
  model: { id: string; providerID: string; variant?: string };
  steps?: number;
  tokens?: { input?: number; output?: number; cache?: { read?: number } };
  cost?: number;
}

export interface SessionStats {
  range?: { from?: number; to?: number };
  sessions?: number;
  prompts?: number;
  steps?: number;
  cost?: number;
  tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
  activeDays?: number;
  streak?: number;
  models?: UsageModelRow[];
}

/**
 * The server answers in two shapes: a bare array or a `{ location, data }` wrapper.
 * Upstream smooths this with one helper; both functions are used here for the same reason, so no page can
 * call `.filter` on an object and crash.
 */
/**
 * 服务端返回有两种形态：裸数组 / `{ location, data }` 包装。
 * 上游用同一个 helper 抹平，这里也统一走这两个函数，避免某页拿到对象后调 `.filter` 直接崩。
 */
export function unwrapData<T>(value: unknown): T | undefined {
  if (value && typeof value === "object" && "data" in (value as Record<string, unknown>)) {
    return (value as { data: T }).data;
  }
  return value as T | undefined;
}

export function unwrapArray<T>(value: unknown): T[] {
  const data = unwrapData<unknown>(value);
  if (Array.isArray(data)) return data as T[];
  // a few endpoints wrap the list once more ({ data: { items } }), tolerated here
  // 少数接口把列表再包一层（{ data: { items } }），容错处理
  if (data && typeof data === "object") {
    const items = (data as Record<string, unknown>).items ?? (data as Record<string, unknown>).data;
    if (Array.isArray(items)) return items as T[];
  }
  return [];
}

export const fetchProviders = async () => unwrapArray<ProviderInfo>(await apiCall("provider.list", {}));
export const fetchIntegrations = async () => unwrapArray<IntegrationInfo>(await apiCall("integration.list", {}));
export const fetchCredentials = async () => unwrapArray<CredentialInfo>(await apiCall("credential.list", {}));
export const fetchSavedPermissions = async () => unwrapArray<SavedPermission>(await apiCall("permission.saved.list", {}));
export const fetchShells = async () => unwrapArray<ShellInfo>(await apiCall("shell.list", {}));
export const fetchPtys = async () => unwrapArray<PtyInfo>(await apiCall("pty.list", {}));
export const fetchAutomations = async () => unwrapArray<AutomationInfo>(await apiCall("experimental.automation.list", {}));
export const fetchJobs = async () => unwrapArray<JobInfo>(await apiCall("experimental.job.list", {}));
export const fetchStats = async () => {
  const data = unwrapData<SessionStats>(await apiCall("experimental.session.stats", { tools: "summary" }));
  const stats: SessionStats = data ?? {};
  // models can be wrapped too, normalise it so rendering never hits `undefined.filter`
  // models 也可能被包一层，统一抹平，避免渲染时 `undefined.filter`
  stats.models = unwrapArray<UsageModelRow>({ data: stats.models });
  return stats;
};

/** worktree.* needs projectID: call location.get first to get the current project id */
/** worktree.* 都要 projectID：先 location.get 拿当前项目 id */
export async function fetchProjectID(): Promise<string> {
  const location: any = await apiCall("location.get", {});
  return location?.project?.id ?? location?.data?.project?.id ?? "";
}

/** worktree.list needs projectID, so call location.get before querying */
/** worktree.list 需要 projectID，先 location.get 再查 */
export async function fetchWorktrees(): Promise<WorktreeInfo[]> {
  const projectID = await fetchProjectID();
  if (!projectID) return [];
  return unwrapArray<WorktreeInfo>(await apiCall("worktree.list", { projectID }));
}

/** Compact numbers such as 1.5M / 110k (same style as upstream) */
/** 1.5M / 110k 这类紧凑数字（上游同样风格） */
export function compact(value: number | undefined): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n) || n === 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

export function money(value: number | undefined): string {
  const n = Number(value ?? 0);
  if (!n) return "$0";
  return n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`;
}

export function timestamp(value: number | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

export function relative(value: number | undefined): string {
  if (!value) return "";
  const diff = value - Date.now();
  const abs = Math.abs(diff);
  const units: Array<[number, Intl.RelativeTimeFormatUnit]> = [
    [60_000, "second"],
    [3_600_000, "minute"],
    [86_400_000, "hour"],
    [2_592_000_000, "day"],
    [31_536_000_000, "month"],
  ];
  const format = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  if (abs < 60_000) return format.format(Math.round(diff / 1000), "second");
  for (let index = 0; index < units.length; index += 1) {
    const [limit, unit] = units[index];
    if (abs < limit * 60 || index === units.length - 1) {
      const divisor = index === 0 ? 1000 : units[index - 1][0];
      return format.format(Math.round(diff / divisor), unit);
    }
  }
  return "";
}
