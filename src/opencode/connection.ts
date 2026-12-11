/**
 * Connection management (upstream `k` class).
 *
 * Four modes (opencode.server.mode):
 * auto - reuse the background service, fall back to spawning a private process when it is disabled
 * service - shared background service only (sessions shared with the TUI / desktop app)
 * standalone - this window spawns its own `opencode serve`
 * url - connect to an existing endpoint (optional Basic Auth, password kept in VS Code SecretStorage)
 *
 * State machine: connecting -> connected / error; EventStream calls markLost/reconnect when the link drops.
 */
/**
 * 连接管理（对应上游 `k` 类）。
 *
 * 支持四种模式（opencode.server.mode）：
 *   auto       —— 优先复用后台服务，后台服务被禁用时退化为 spawn 私有进程
 *   service    —— 只用共享后台服务（与 TUI / 桌面端共享会话）
 *   standalone —— 由本窗口拉起私有 `opencode serve`
 *   url        —— 连接已有服务地址（可选 Basic Auth，密码存 VS Code SecretStorage）
 *
 * 状态机：connecting -> connected / error；断线时由 EventStream 调用 markLost/reconnect。
 */
import * as vscode from "vscode";
import { OpenCode } from "@opencode/client";
import type { OpenCodeClient } from "@opencode/client";
import { getSetting } from "../core/config";
import { errorMessage, log } from "../core/logger";
import type { ConnectionState } from "../protocol";
import { BinaryNotFoundError, resolveBinary } from "./binary";
import { ensureService, StandaloneServer, stopService, type Endpoint } from "./service";
import * as path from "node:path";

/** Password key in SecretStorage (shared with the connection form in Settings -> General) */
/** SecretStorage 里的密码键（Settings → General 的连接表单与这里共用） */
export const PASSWORD_KEY = "opencode.url.password";

export class Connection implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<ConnectionState>();
  readonly onDidChange = this.emitter.event;

  private _state: ConnectionState = { status: "connecting" };
  private _client: OpenCodeClient | undefined;
  private endpoint: Endpoint | undefined;
  private generation = 0;
  private waiters: Array<{ resolve: (client: OpenCodeClient) => void; reject: (error: unknown) => void }> = [];
  private readonly standalone = new StandaloneServer();
  private userAction = false;

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly logFile: string,
  ) {}

  get state(): ConnectionState {
    return this._state;
  }

  /**
   * Auth header for the current endpoint (in service mode Basic base64("opencode:<password>")).
   * Plain HTTP requests get it from the SDK automatically; the IDE MCP bridge speaks WebSocket and must pass it
   * by hand.
   */
  /**
   * 当前端点的认证头（service 模式下是 Basic base64("opencode:<password>")）。
   * 普通 HTTP 请求由 SDK 自动带上；IDE MCP 桥走的是 WebSocket，必须手动传。
   */
  get authHeaders(): Record<string, string> | undefined {
    return this.endpoint?.headers;
  }

  get client(): OpenCodeClient | undefined {
    return this._client;
  }

  /** The error needs the user (missing CLI, failed auth), so do not auto reconnect */
  /** 出错后需要用户手动介入（缺 CLI、认证失败），此时不要自动重连 */
  get needsUserAction(): boolean {
    return this.userAction;
  }

  private setState(state: ConnectionState): void {
    this._state = state;
    this.emitter.fire(state);
  }

  /** Wait until the connection is up; returns immediately when already connected */
  /** 等待连接建立；已连接则立即返回 */
  ready(): Promise<OpenCodeClient> {
    if (this._client && this._state.status === "connected") return Promise.resolve(this._client);
    return new Promise<OpenCodeClient>((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  private flush(): void {
    if (!this._client) return;
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter.resolve(this._client);
  }

  private fail(error: unknown): void {
    const waiters = this.waiters;
    this.waiters = [];
    for (const waiter of waiters) waiter.reject(error);
  }

  /** Establish the connection (called by the connect/reconnect command and on activation) */
  /** 建立连接（“连接/重连”命令、激活时都会调用） */
  async connect(): Promise<void> {
    const generation = ++this.generation;
    this.userAction = false;
    this._client = undefined;
    this.setState({ status: "connecting" });

    const mode = getSetting<"auto" | "service" | "standalone" | "url">("server.mode", "auto");
    try {
      if (mode === "url") {
        await this.connectUrl(generation);
        return;
      }

      const binary = await resolveBinary();
      const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? process.cwd();

      let endpoint: Endpoint;
      if (mode === "standalone") {
        endpoint = await this.standalone.start(binary, cwd, this.logFile);
      } else {
        endpoint = await ensureService(binary, cwd, this.logFile);
      }
      if (generation !== this.generation) return;

      const client = OpenCode.make({ baseUrl: endpoint.url, headers: endpoint.headers });
      const info = await client.server.info();
      if (generation !== this.generation) return;

      this.endpoint = endpoint;
      this._client = client;
      this.setState({
        status: "connected",
        url: sanitizeUrl(endpoint.url),
        version: info.version,
        mode: endpoint.mode,
      });
      log.info(`connected to ${sanitizeUrl(endpoint.url)} (${endpoint.mode}, opencode ${info.version})`);
      this.flush();
    } catch (error) {
      if (generation !== this.generation) return;
      const message = errorMessage(error);
      this.userAction =
        error instanceof BinaryNotFoundError || /authenticat|unauthori[sz]ed|401|403/i.test(message);
      log.error(`connect failed: ${message}`);
      this.setState({ status: "error", message });
      this.fail(error);
    }
  }

  /** url mode: address from settings, password from SecretStorage, prompt for input on 401 */
  /** url 模式：地址来自配置，密码来自 SecretStorage，401 时提示输入 */
  private async connectUrl(generation: number): Promise<void> {
    const url = getSetting("server.url", "").trim();
    if (!url) throw new Error("`opencode.server.url` is empty. Set it or switch `opencode.server.mode` back to `auto`.");
    const username = getSetting("server.username", "opencode");

    let password = await this.context.secrets.get(PASSWORD_KEY);
    let headers = password ? { authorization: basic(username, password) } : undefined;

    let client = OpenCode.make({ baseUrl: url, headers });
    let info;
    try {
      info = await client.server.info();
    } catch (error) {
      if (!looksUnauthorized(error)) throw error;
      password = await vscode.window.showInputBox({
        title: "OpenCode server password",
        prompt: `Basic auth password for ${sanitizeUrl(url)} (user "${username}")`,
        password: true,
        ignoreFocusOut: true,
      });
      if (!password) throw new Error("Authentication cancelled.");
      await this.context.secrets.store(PASSWORD_KEY, password);
      headers = { authorization: basic(username, password) };
      client = OpenCode.make({ baseUrl: url, headers });
      info = await client.server.info();
    }
    if (generation !== this.generation) return;

    this.endpoint = { url, headers, mode: "url" };
    this._client = client;
    this.setState({ status: "connected", url: sanitizeUrl(url), version: info.version, mode: "url" });
    log.info(`connected to ${sanitizeUrl(url)} (url mode, opencode ${info.version})`);
    this.flush();
  }

  async reconnect(): Promise<void> {
    log.info("reconnecting…");
    await this.connect();
  }

  /** The event stream decided the link is dead: mark error but still allow automatic reconnects */
  /** 事件流判定连接已死：标记 error，但允许自动重连 */
  markLost(message: string): void {
    if (this._state.status !== "connected") return;
    this._client = undefined;
    this.setState({ status: "error", message });
  }

  /** Turn a server 401 into a friendly message shown in the webview */
  /** 把服务端返回的 401 转成友好提示（webview 里展示） */
  explain(error: unknown): Error {
    if (looksUnauthorized(error)) {
      return new Error("The OpenCode server rejected the credentials. Run 'OpenCode: Reconnect to Server' to re-enter the password.");
    }
    return error instanceof Error ? error : new Error(errorMessage(error));
  }

  /** Stop the private service process (standalone mode); the shared background service is left alone */
  /** 关闭私有服务进程（standalone 模式）；共享后台服务不动 */
  killChild(): void {
    this.standalone.stop();
  }

  /** Stop the shared background service (only the explicit Restart Service command does this) */
  /** 停止共享后台服务（仅「重启服务」命令显式调用） */
  async stopService(): Promise<void> {
    if (this.endpoint?.mode === "service") await stopService(this.endpoint.record);
  }

  dispose(): void {
    this.generation++;
    this.standalone.stop();
    this.emitter.dispose();
  }
}

function basic(username: string, password: string): string {
  return `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
}

function looksUnauthorized(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { status?: number; tag?: string; message?: string };
  if (candidate.status === 401 || candidate.tag === "UnauthorizedError") return true;
  return /401|unauthori[sz]ed/i.test(candidate.message ?? "");
}

/** Credentials must never leak into logs or the UI */
/** 日志/界面里不要出现账号密码 */
export function sanitizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    return parsed.toString().replace(/\/$/, "");
  } catch {
    return url;
  }
}

/** Exposed for the diagnostics report: path of the server log file */
/** 供诊断报告使用：服务端日志文件路径 */
export function serviceLogPath(storageDir: string): string {
  return path.join(storageDir, "logs", "service.log");
}
