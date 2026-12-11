/**
 * Workspace directory (location) management.
 *
 * Every OpenCode API uses `location.directory` as the working directory.
 * A VS Code window can hold several folders, so the last one picked by the user is remembered
 * and persisted in workspaceState (survives a window reload).
 */
/**
 * 工作区目录（location）管理。
 *
 * OpenCode 的所有 API 都以 `location.directory` 作为工作目录。
 * 一个 VS Code 窗口可能有多个 folder，这里记住用户上次选的那个，
 * 并把它持久化到 workspaceState（重启窗口后仍生效）。
 */
import * as vscode from "vscode";
import * as os from "node:os";
import * as path from "node:path";

const STATE_KEY = "opencode.activeDirectory";

export class WorkspaceScope implements vscode.Disposable {
  private readonly emitter = new vscode.EventEmitter<string>();
  readonly onDidChange = this.emitter.event;

  private current: string;
  private readonly subscription: vscode.Disposable;

  constructor(private readonly context: vscode.ExtensionContext) {
    const stored = context.workspaceState.get<string>(STATE_KEY);
    this.current = stored && this.all().includes(stored) ? stored : this.all()[0];
    // After folder changes, fall back to the first folder if the current directory disappeared
    // 工作区文件夹变化后，如果当前目录已被移除就回落到第一个
    this.subscription = vscode.workspace.onDidChangeWorkspaceFolders(() => {
      if (!this.all().includes(this.current)) this.set(this.all()[0]);
    });
  }

  /** All available directories; falls back to the user home directory when no folder is open */
  /** 所有可用的目录；没有打开文件夹时退化为用户主目录 */
  all(): string[] {
    const folders =
      vscode.workspace.workspaceFolders?.filter((f) => f.uri.scheme === "file").map((f) => f.uri.fsPath) ?? [];
    return folders.length ? folders : [os.homedir()];
  }

  get(): string {
    return this.current;
  }

  set(directory: string): void {
    if (directory === this.current) return;
    this.current = directory;
    void this.context.workspaceState.update(STATE_KEY, directory);
    this.emitter.fire(directory);
  }

  /** Absolute to relative path (returns the input unchanged when it cannot, the front end trims for display) */
  /** 绝对路径转相对路径（取不到时原样返回，前端再做展示裁剪） */
  relative(file: string): string {
    const rel = path.relative(this.current, file);
    return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : file;
  }

  /** Show a picker in multi-root workspaces */
  /** 多根工作区时弹出选择框 */
  async pick(): Promise<void> {
    const dirs = this.all();
    if (dirs.length < 2) return;
    const picked = await vscode.window.showQuickPick(
      dirs.map((dir) => ({ label: path.basename(dir), description: dir, dir })),
      { title: "OpenCode: select workspace folder" },
    );
    if (picked) this.set(picked.dir);
  }

  dispose(): void {
    this.subscription.dispose();
    this.emitter.dispose();
  }
}
