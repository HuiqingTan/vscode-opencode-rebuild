/**
 * Discovery and lifecycle of the OpenCode background service.
 *
 * Reverse-engineering notes:
 * - service info lives in `$XDG_STATE_HOME/opencode/service.json` (~/.local/state by default),
 * shaped { id, version, url, pid }. The TUI, the desktop app and this extension share the same
 * background service, which is why sessions are shared.
 * - availability is probed with GET /api/info:
 * 200 + JSON -> usable (and version / pid are validated against it)
 * 404 -> service is up but too old (incompatible)
 * 401/403 -> credentials required
 * other/timeout -> unusable
 * - when needed, `opencode serve --service` starts a detached process and the probe above is polled.
 */
/**
 * OpenCode 后台服务（service）发现与生命周期管理。
 *
 * 逆向要点：
 *   - 服务信息写在 `$XDG_STATE_HOME/opencode/service.json`（默认 ~/.local/state），
 *     结构为 { id, version, url, pid }。TUI、桌面端、本扩展共用同一个后台服务，
 *     因此会话是互通的。
 *   - 判断「服务是否可用」靠 GET /api/info：
 *       200 + JSON  -> 可用（并据此校验 version / pid）
 *       404         -> 服务在跑但版本太老（不兼容）
 *       401/403     -> 需要凭据
 *       其它/超时    -> 不可用
 *   - 需要时用 `opencode serve --service` 拉起一个游离（detached）进程，再轮询上面的探测。
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { spawn } from "node:child_process";
import { errorMessage, log } from "../core/logger";

export interface ServiceRecord {
  id?: string;
  version?: string;
  url?: string;
  pid?: number;
  username?: string;
  password?: string;
}

export interface Endpoint {
  url: string;
  headers?: Record<string, string>;
  mode: "service" | "standalone" | "url";
  record?: ServiceRecord;
}

type Probe =
  | { kind: "ok"; info: { version?: string; pid?: number } }
  // port is open but there is no /api/info JSON (old or incompatible build)
  | { kind: "ready" } // 端口通但没有 /api/info 的 JSON（老版本或不兼容）
  | { kind: "denied" }
  | { kind: "failed" }
  | { kind: "incompatible" }
  | { kind: "down" };

export function serviceStatePath(): string {
  const stateHome =
    process.env.XDG_STATE_HOME && process.env.XDG_STATE_HOME.trim()
      ? process.env.XDG_STATE_HOME
      : path.join(os.homedir(), ".local", "state");
  return path.join(stateHome, "opencode", "service.json");
}

export async function readServiceRecord(): Promise<ServiceRecord | undefined> {
  try {
    const text = await fs.readFile(serviceStatePath(), "utf8");
    const parsed = JSON.parse(text) as ServiceRecord;
    if (!parsed || typeof parsed !== "object" || typeof parsed.url !== "string") return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * Basic Auth header for the background service.
 *
 * Note: service.json usually holds **a password but no username** (upstream fixes the user name to
 * "opencode"). An early implementation bailed out on `!record.username` and every request returned 401
 * - visible in the UI as "Authentication required" plus "No models configured".
 */
/**
 * 后台服务的 Basic Auth 头。
 *
 * 注意：service.json 里通常**只有 password 没有 username**（上游约定用户名固定为
 * "opencode"）。早期实现误判 `!record.username` 就直接放弃认证，导致所有请求 401
 * ——界面上表现为 “Authentication required” + “No models configured”。
 */
function basicAuth(record?: ServiceRecord): Record<string, string> | undefined {
  if (!record?.password) return undefined;
  const token = Buffer.from(`${record.username ?? "opencode"}:${record.password}`).toString("base64");
  return { authorization: `Basic ${token}` };
}

/** Probe the OpenCode service at a given URL */
/** 探测一个地址上的 OpenCode 服务 */
export async function probe(url: string, timeoutMs = 1500, record?: ServiceRecord): Promise<Probe> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(new URL("/api/info", url), {
      headers: basicAuth(record),
      signal: controller.signal,
    });
    if (response.status === 404) return { kind: "incompatible" };
    if (response.status === 401 || response.status === 403) return { kind: "denied" };
    if (!response.ok) return { kind: "failed" };
    try {
      const body = (await response.json()) as { version?: string; pid?: number };
      return { kind: "ok", info: body };
    } catch {
      // Port is open but the body is not JSON we understand
      // 端口是通的，但返回体不是我们认识的 JSON
      return { kind: "ready" };
    }
  } catch {
    return { kind: "down" };
  } finally {
    clearTimeout(timer);
  }
}

/** Version compatibility: compare major versions only, so patch bumps do not trigger restart loops */
/** 版本兼容性：只比较主版本号，避免补丁版本差异导致反复重启 */
export function versionsCompatible(expected?: string, actual?: string): boolean {
  if (!expected || !actual) return true;
  const major = (v: string) => Number.parseInt(v.split(".")[0] ?? "", 10);
  const a = major(expected);
  const b = major(actual);
  return Number.isNaN(a) || Number.isNaN(b) ? true : a === b;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function removeRecord(): Promise<void> {
  await fs.rm(serviceStatePath(), { force: true }).catch(() => {});
}

/**
 * Stop the background service.
 * First verify via service.json that the pid really belongs to OpenCode (pid reuse could kill an unrelated
 * process), then SIGTERM and SIGKILL after 2 seconds.
 */
/**
 * 停止后台服务。
 * 先按 service.json 确认 pid 属于 OpenCode（防止 pid 复用后被误杀），再 SIGTERM，2 秒后 SIGKILL。
 */
export async function stopService(record: ServiceRecord | undefined): Promise<void> {
  if (!record?.pid) return;
  const probeResult = record.url ? await probe(record.url, 1000, record) : { kind: "down" as const };
  const belongsToUs =
    probeResult.kind === "ok" ? !probeResult.info.pid || probeResult.info.pid === record.pid : isAlive(record.pid);
  if (!belongsToUs) {
    await removeRecord();
    return;
  }
  try {
    process.kill(record.pid, "SIGTERM");
  } catch {
    await removeRecord();
    return;
  }
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline) {
    if (!isAlive(record.pid)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (isAlive(record.pid)) {
    try {
      process.kill(record.pid, "SIGKILL");
    } catch {
      /* process already exited */
      /* 进程已退出 */
    }
  }
  await removeRecord();
  log.info(`stopped opencode service pid=${record.pid}`);
}

interface SpawnOptions {
  binary: string;
  cwd: string;
  logFile: string;
}

async function spawnServe({ binary, cwd, logFile }: SpawnOptions): Promise<void> {
  await fs.mkdir(path.dirname(logFile), { recursive: true });
  // Send server stdout/stderr to the log file for diagnostics
  // 把服务端 stdout/stderr 落到日志文件，方便诊断
  const out = await fs.open(logFile, "a").catch(() => undefined);
  const child = spawn(binary, ["serve", "--service"], {
    cwd,
    detached: true,
    stdio: ["ignore", out?.fd ?? "ignore", out?.fd ?? "ignore"],
    windowsHide: true,
    env: { ...process.env, OPENCODE_SERVICE_MODE: "1" },
  });
  child.unref();
  await out?.close();
  log.info(`spawned opencode serve --service (pid=${child.pid ?? "?"})`);
}

/**
 * Make sure the background service is usable:
 * 1. read service.json
 * 2. probe; return directly when usable
 * 3. incompatible -> stop the old service and start a new one
 * 4. unusable -> spawn the service and poll (30 seconds max)
 */
/**
 * 确保后台服务可用：
 *   1. 读 service.json
 *   2. 探测；可用直接返回
 *   3. 不兼容 -> 停止旧服务后重启
 *   4. 不可用 -> 拉起服务并轮询等待（最多 30 秒）
 */
export async function ensureService(binary: string, cwd: string, logFile: string): Promise<Endpoint> {
  let record = await readServiceRecord();

  if (record) {
    const result = await probe(record.url!, 1500, record);
    if (result.kind === "ok" || result.kind === "ready") {
      if (versionsCompatible(result.kind === "ok" ? result.info.version : record.version, record.version)) {
        return { url: record.url!, headers: basicAuth(record), mode: "service", record };
      }
      log.warn(`service version mismatch (expected ${record.version}); restarting`);
      await stopService(record);
      record = undefined;
    } else if (result.kind === "denied") {
      // Credentials required: let the caller prompt for the password
      // 需要凭据：交给上层提示用户输入密码
      return { url: record.url!, mode: "service", record };
    } else if (result.kind === "incompatible") {
      log.warn("service responded 404 on /api/info; restarting it");
      await stopService(record);
      record = undefined;
    }
  }

  const deadline = Date.now() + 30_000;
  let delay = 150;
  while (Date.now() < deadline) {
    const current = await readServiceRecord();
    if (!current?.url) {
      // Only spawn when no service exists; when one is already starting, just wait
      // 只在还没有服务时拉起；已有服务（正在启动）就只等待
      if (!record) await spawnServe({ binary, cwd, logFile }).catch((error) => {
        log.warn(`spawn opencode serve failed: ${errorMessage(error)}`);
      });
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 1500);
      continue;
    }
    const result = await probe(current.url, 1500, current);
    if (result.kind === "ok" || result.kind === "ready") {
      return { url: current.url, headers: basicAuth(current), mode: "service", record: current };
    }
    record = current;
    delay = Math.min(delay * 2, 1500);
    await new Promise((resolve) => setTimeout(resolve, delay));
  }

  throw new Error(
    "Timed out waiting for the OpenCode service to start. Run `opencode serve` in a terminal to see the error, or switch `opencode.server.mode` to `standalone`.",
  );
}

/** Standalone mode: this VS Code window spawns its own private `opencode serve` */
/** 独占模式：由本 VS Code 窗口拉起一个私有 `opencode serve` 进程 */
export class StandaloneServer {
  private child: ReturnType<typeof spawn> | undefined;
  private url: string | undefined;

  async start(binary: string, cwd: string, logFile: string): Promise<Endpoint> {
    await fs.mkdir(path.dirname(logFile), { recursive: true });
    const out = await fs.open(logFile, "a");
    const child = spawn(binary, ["serve", "--port", "0", "--hostname", "127.0.0.1"], {
      cwd,
      stdio: ["ignore", out.fd, out.fd],
      windowsHide: true,
    });
    this.child = child;
    await out.close();

    const url = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Timed out waiting for `opencode serve` to listen")), 30_000);
      let buffer = "";
      const onData = (chunk: Buffer) => {
        buffer += chunk.toString();
        // The server prints the actual listening address on startup
        // 服务端启动时会打印实际监听地址
        const match = buffer.match(/https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+/);
        if (match) {
          clearTimeout(timer);
          resolve(match[0]);
        }
      };
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`\`opencode serve\` exited with code ${code}\n${buffer.slice(-2000)}`));
      });
    });

    this.url = url;
    child.on("exit", () => {
      this.child = undefined;
      this.url = undefined;
    });
    return { url, mode: "standalone" };
  }

  stop(): void {
    if (!this.child) return;
    try {
      this.child.kill("SIGTERM");
      setTimeout(() => this.child?.kill("SIGKILL"), 2000);
    } catch {
      /* already exited */
      /* 已退出 */
    }
    this.child = undefined;
    this.url = undefined;
  }

  get endpoint(): string | undefined {
    return this.url;
  }
}
