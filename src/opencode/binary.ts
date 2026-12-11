/**
 * opencode CLI discovery (upstream `je` / `Vt`).
 *
 * Resolution order:
 * 1. the opencode.binaryPath setting
 * 2. opencode on PATH (on Windows also opencode.cmd / opencode.exe)
 * 3. common install locations: ~/.opencode/bin, ~/.local/bin, ~/bin, /usr/local/bin
 * The extension never downloads the CLI (no silent installs), it just shows clear guidance when it is missing.
 */
/**
 * opencode CLI 定位（对应上游 `je` / `Vt` 函数）。
 *
 * 解析顺序：
 *   1. 配置项 opencode.binaryPath
 *   2. PATH 中的 opencode（Windows 上还会尝试 opencode.cmd / opencode.exe）
 *   3. 常见安装位置：~/.opencode/bin、~/.local/bin、~/bin、/usr/local/bin
 * 扩展本身不下载 CLI（避免在用户机器上静默安装），缺失时给出明确的引导文案。
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { getSetting } from "../core/config";
import { errorMessage, log } from "../core/logger";

const execFileAsync = promisify(execFile);
const isWindows = process.platform === "win32";

export class BinaryNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BinaryNotFoundError";
  }
}

async function isExecutable(file: string): Promise<boolean> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return false;
    if (!isWindows) await fs.access(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Search PATH for an executable, honouring the platform extension rules */
/** 在 PATH 里按扩展名规则查找可执行文件 */
async function searchPath(name: string): Promise<string | undefined> {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const exts = isWindows ? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT").split(";").filter(Boolean) : [""];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, name + ext.toLowerCase());
      if (await isExecutable(candidate)) return candidate;
    }
  }
  return undefined;
}

let cached: { path: string; version?: string } | undefined;

/** Clear the cache (called after the user edits binaryPath) */
/** 清空缓存（用户改了 binaryPath 后调用） */
export function resetBinaryCache(): void {
  cached = undefined;
}

export async function resolveBinary(): Promise<string> {
  const configured = getSetting("binaryPath", "").trim();
  if (configured) {
    const resolved = configured.replace(/^~(?=$|[\\/])/, os.homedir());
    if (!(await isExecutable(resolved))) {
      throw new BinaryNotFoundError(`Configured opencode.binaryPath is not executable: ${resolved}`);
    }
    return resolved;
  }

  if (cached) return cached.path;

  const fromPath = await searchPath("opencode");
  if (fromPath) {
    cached = { path: fromPath };
    return fromPath;
  }

  const home = os.homedir();
  const guesses = [
    path.join(home, ".opencode", "bin", "opencode"),
    path.join(home, ".local", "bin", "opencode"),
    path.join(home, "bin", "opencode"),
    isWindows ? path.join(process.env.LOCALAPPDATA ?? home, "Programs", "opencode", "opencode.exe") : "/usr/local/bin/opencode",
  ];
  for (const guess of guesses) {
    for (const candidate of isWindows ? [guess + ".exe", guess + ".cmd", guess] : [guess]) {
      if (await isExecutable(candidate)) {
        cached = { path: candidate };
        return candidate;
      }
    }
  }

  throw new BinaryNotFoundError(
    "OpenCode CLI not found. Install it from https://opencode.ai and make sure `opencode` is on your PATH, or set `opencode.binaryPath`.",
  );
}

/** Run `opencode --version`; returns undefined when parsing fails (the main flow is unaffected) */
/** 执行 `opencode --version`，解析失败时返回 undefined（不影响主流程） */
export async function binaryVersion(binary: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync(binary, ["--version"], { timeout: 10_000, windowsHide: true });
    const version = stdout.trim().split(/\s+/).pop();
    return version && /^\d+\.\d+/.test(version) ? version : undefined;
  } catch (error) {
    log.debug(`opencode --version failed: ${errorMessage(error)}`);
    return undefined;
  }
}

/** Convenience combination of locate + version, used by the status bar and diagnostics */
/** 组合使用：定位 + 版本，供状态栏/诊断使用 */
export async function detectBinary(): Promise<{ path: string; version?: string }> {
  const binary = await resolveBinary();
  const version = await binaryVersion(binary);
  cached = { path: binary, version };
  return cached;
}
