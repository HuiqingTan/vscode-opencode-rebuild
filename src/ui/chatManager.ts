/**
 * Webview controllers and session view management (upstream `Me`("ChatView") and `Ve`("ChatViews")).
 *
 * One WebviewController = one webview instance (sidebar view or editor tab).
 * Responsibilities:
 * - render HTML / keep serializable state / handle webview messages
 * - push SDK events, connection state and settings changes to the front end in real time
 * - implement host methods (host.*): open file, diff, terminal, clipboard, settings, ...
 *
 * Key upstream design: the same webview can move between the sidebar and an editor tab. During the
 * move the front-end state is collected (collectState) and injected into the new instance, so the user
 * never sees the session break.
 */
/**
 * Webview 控制器与会话视图管理（对应上游 `Me`("ChatView") 和 `Ve`("ChatViews")）。
 *
 * 一个 WebviewController = 一个 webview 实例（侧边栏视图 或 编辑器标签页）。
 * 职责：
 *   - 生成 HTML / 维护可序列化状态 / 处理 webview 消息
 *   - 把 SDK 事件、连接状态、设置变化实时推给前端
 *   - 实现「宿主方法」（host.*）：打开文件、diff、终端、剪贴板、设置……
 *
 * 上游的一个关键设计：同一个 webview 可以在「侧边栏」和「编辑器标签页」之间迁移，
 * 迁移时把前端状态回收（collectState）再注入新实例，用户看不到会话中断。
 */
import * as vscode from "vscode";
import * as path from "node:path";
import type { OpenCodeClient } from "@opencode/client";
import * as fs from "node:fs/promises";
import { currentSettings, editableSettings, getSetting } from "../core/config";
import { errorMessage, log } from "../core/logger";
import type { AutoApproveRegistry } from "../core/autoApprove";
import type { EventStream, ServerEvent } from "../core/eventStream";
import type { LastChoice } from "../core/lastChoice";
import type { WorkspaceScope } from "../core/workspace";
import type { Connection } from "../opencode/connection";
import { PASSWORD_KEY } from "../opencode/connection";
import { callApi, capabilities } from "../opencode/rpc";
import type {
  ConnectionState,
  HostMessage,
  InitPayload,
  ModelRefLike,
  ReportedState,
  Surface,
  WebviewMessage,
} from "../protocol";
import { openFileDiff, openSessionDiff, type DiffDocumentProvider } from "./diff";
import { renderHtml } from "./webviewHtml";
import type { Terminals } from "./terminals";
import { fileAttachment, selectionAttachment } from "./editorContext";

/**
 * Opening a file depends on its type: images go to the built-in preview, binaries are revealed, everything
 * else opens as text
 */
/** 打开文件时按扩展名分流：图片 → 内置预览，二进制 → reveal，其余按文本打开 */
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp", ".ico", ".svg", ".avif"]);

const BINARY_EXTENSIONS = new Set([
  ".zip", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".tar",
  ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
  ".exe", ".dll", ".so", ".dylib", ".bin", ".class", ".jar", ".wasm",
  ".mp3", ".wav", ".ogg", ".flac", ".mp4", ".mov", ".avi", ".mkv", ".webm",
  ".ttf", ".otf", ".woff", ".woff2", ".db", ".sqlite", ".parquet",
]);

/** Dependency bag for host methods (so the controller does not depend on the whole extension object) */
/** 宿主方法的依赖集合（避免控制器直接依赖整个扩展对象） */
export interface HostDeps {
  context: vscode.ExtensionContext;
  connection: Connection;
  stream: EventStream;
  workspace: WorkspaceScope;
  lastChoice: LastChoice;
  autoApprove: AutoApproveRegistry;
  diff: DiffDocumentProvider;
  terminals: Terminals;
  manager: ChatViews;
  isVisible: () => boolean;
}

/** UI state reported by the front end, attached to the controller */
/** 前端上报的界面状态，附加到控制器上 */
const RPC_TIMEOUT = 20_000;

/**
 * RPCs that drive the model (or rewrite the session); log them so unexplained "runs by itself" cases can be
 * traced
 */
/** 会驱动模型（或改写会话）的 RPC，命中时记一条日志便于排查“自动在跑” */
const WRITE_METHOD = /^session\.(prompt|command|shell|compact|synthetic|background|inbox|revert|fork|update|create)/;

/** Session rename events are not forwarded (the front end already updated its title, avoids flicker) */
/** 会话重命名事件不转发给前端（前端自己已经改过标题，避免闪烁） */
function isDroppedEvent(event: ServerEvent): boolean {
  return event.type === "session.updated" && Boolean(event.data?.index) && !event.data?.title;
}

export class WebviewController implements vscode.Disposable {
  private ready = false;
  private disposed = false;
  private queue: HostMessage[] = [];
  private messageID = 0;
  private readonly pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: unknown) => void; timer: NodeJS.Timeout }>();
  private readonly disposables: vscode.Disposable[] = [];
  private state: ReportedState = {};
  private readonly sessionID: string | undefined;
  private readonly restore: ReportedState | undefined;

  constructor(
    private readonly deps: HostDeps,
    private readonly surface: Surface,
    private readonly webview: vscode.Webview,
    private readonly host: vscode.WebviewView | vscode.WebviewPanel,
    options: { sessionID?: string; restore?: ReportedState },
  ) {
    this.sessionID = options.sessionID;
    this.restore = options.restore;

    this.webview.options = {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.joinPath(deps.context.extensionUri, "dist"), vscode.Uri.joinPath(deps.context.extensionUri, "media")],
    };
    this.webview.html = renderHtml(this.webview, deps.context.extensionUri);

    this.disposables.push(
      this.webview.onDidReceiveMessage((message: WebviewMessage) => void this.onMessage(message)),
      // event stream -> front end
      // 事件流 -> 前端
      deps.stream.onEvent((event) => this.post({ type: "event", event: { type: event.type, data: event.data, created: event.created } })),
      deps.stream.onDidReconnect(() => this.post({ type: "connection", state: deps.connection.state })),
      deps.connection.onDidChange((state) => this.post({ type: "connection", state })),
      deps.workspace.onDidChange((directory) => {
        this.post({ type: "directory", directory, lastChoice: deps.lastChoice.getDraft() });
      }),
    );
  }

  // ---------------------------------------------------------------- lifecycle
  // ---------------------------------------------------------------- 生命周期

  /** Notify the front end when view visibility changes (pause/resume animations and scrolling) */
  /** 视图可见性变化时通知前端（用于暂停/恢复动画与滚动） */
  setVisible(visible: boolean): void {
    this.post({ type: "command", command: { name: visible ? "resume" : "pause" } });
  }

  post(message: HostMessage): void {
    if (this.disposed) return;
    if (!this.ready) {
      this.queue.push(message);
      // Keep only essential messages so memory cannot grow while the front end is slow to become ready
      // 只保留必要消息，防止前端迟迟不 ready 时内存膨胀
      if (this.queue.length > 200) this.queue.shift();
      return;
    }
    void this.webview.postMessage(message);
  }

  private async onMessage(message: WebviewMessage): Promise<void> {
    try {
      switch (message.type) {
        case "ready":
          await this.init();
          break;
        case "state":
          this.state = message as ReportedState;
          this.deps.manager.reportState(this, this.state);
          if (message.draft) this.deps.lastChoice.setDraft(message.draft);
          break;
        case "call":
          await this.onCall(message);
          break;
        case "result": {
          // reply to a reverse request (collectState and friends)
          // 反向请求（collectState 等）的回包
          const pending = this.pending.get(message.id);
          if (pending) {
            clearTimeout(pending.timer);
            this.pending.delete(message.id);
            pending.resolve(message.data);
          }
          break;
        }
      }
    } catch (error) {
      log.error(`webview message failed: ${errorMessage(error)}`);
    }
  }

  private async init(): Promise<void> {
    if (this.ready) return;
    this.ready = true;
    const payload: InitPayload = {
      surface: this.surface,
      // sessionID is only attached when a session is explicitly requested (openSession / showSidebar(id)).
      // There is no fallback to the last reported state.sessionID any more - otherwise rebuilding the webview
      // would drop the user straight into a possibly running session, which looks like "the plugin starts
      // talking to the model as soon as it opens".
      // 只有显式要求打开某个会话（openSession / showSidebar(id)）才带 sessionID。
      // 这里不再回退到上一次上报的 state.sessionID —— 否则 webview 重建时会把用户
      // 直接丢回一个可能正在跑的会话里，看起来像「一打开插件就在和模型对话」。
      sessionID: this.sessionID,
      directory: this.deps.workspace.get(),
      directories: this.deps.workspace.all(),
      settings: currentSettings(),
      connection: this.deps.connection.state,
      platform: process.platform,
      lastChoice: this.deps.lastChoice.getDraft(),
      capabilities: capabilities(),
    };
    await this.webview.postMessage({ type: "init", payload } satisfies HostMessage);
    if (this.restore) await this.webview.postMessage({ type: "command", command: { name: "restore", state: this.restore } } satisfies HostMessage);
    const queue = this.queue;
    this.queue = [];
    for (const message of queue) await this.webview.postMessage(message);
  }

  // ---------------------------------------------------------------- RPC

  private async onCall(message: Extract<WebviewMessage, { type: "call" }>): Promise<void> {
    const { id, target, method, args } = message;
    // Leave a trace for calls that really drive the model: if "it runs by itself on open" ever happens,
    // the output panel shows whether the front end initiated it
    // 真正会驱动模型的调用留一条痕迹：如果哪天出现「一打开就自己在跑」，
    // 直接看输出面板就能判断是不是前端发起的
    if (target === "api" && WRITE_METHOD.test(method)) log.info(`webview -> ${method}`);
    try {
      const result =
        target === "api" ? await this.callApi(method, args) : await this.callHost(method, args ?? {});
      this.post({ type: "result", id, ok: true, data: result ?? null });
    } catch (error) {
      const normalized = this.deps.connection.explain(error) as any;
      log.warn(`rpc ${target}:${method} failed: ${errorMessage(normalized)}`);
      this.post({
        type: "result",
        id,
        ok: false,
        error: {
          name: normalized?.name ?? "Error",
          tag: normalized?.tag,
          message: errorMessage(normalized),
          status: normalized?.status,
        },
      });
    }
  }

  private async callApi(method: string, args: unknown): Promise<unknown> {
    const client: OpenCodeClient = await this.deps.connection.ready();
    return callApi({ client, directory: this.deps.workspace.get() }, method, args);
  }

  private async callHost(method: string, args: Record<string, any>): Promise<unknown> {
    const deps = this.deps;
    switch (method) {
      // ---------------- files and editors ----------------
      // ---------------- 文件与编辑器 ----------------
      case "openFile": {
        const file = String(args.path ?? "");
        if (!file) throw new Error("path is required");
        const uri = path.isAbsolute(file) ? vscode.Uri.file(file) : vscode.Uri.joinPath(vscode.Uri.file(deps.workspace.get()), file);
        const ext = path.extname(uri.fsPath).toLowerCase();
        // Images use the VS Code built-in preview (matches upstream: image links open the built-in preview)
        // 图片走 VS Code 内置预览（对齐上游：图片链接开 built-in preview）
        if (IMAGE_EXTENSIONS.has(ext)) {
          await vscode.commands.executeCommand("vscode.open", uri);
          return true;
        }
        // Other binaries are revealed in the explorer so openTextDocument cannot throw
        // 其它二进制在资源管理器里 reveal，避免 openTextDocument 直接抛错
        if (BINARY_EXTENSIONS.has(ext)) {
          await vscode.commands.executeCommand("revealInExplorer", uri);
          return true;
        }
        const line = Math.max(0, Number(args.line ?? 1) - 1);
        const endLine = Math.max(line, Number(args.endLine ?? args.line ?? 1) - 1);
        try {
          const document = await vscode.workspace.openTextDocument(uri);
          const range = new vscode.Range(line, 0, endLine, document.lineAt(Math.min(endLine, document.lineCount - 1)).text.length);
          await vscode.window.showTextDocument(document, { selection: args.line ? range : undefined, preview: args.preview !== false });
        } catch {
          // No extension but binary content, or a missing path: degrade to reveal instead of surfacing an error to the
          // front end
          // 没有扩展名但其实是二进制、或路径不存在：退化成 reveal，不要报错到前端
          await vscode.commands.executeCommand("revealInExplorer", uri);
        }
        return true;
      }
      case "revealInExplorer": {
        const file = String(args.path ?? "");
        await vscode.commands.executeCommand("revealInExplorer", vscode.Uri.file(path.isAbsolute(file) ? file : path.join(deps.workspace.get(), file)));
        return true;
      }
      case "openDiff": {
        await openFileDiff(
          deps.diff,
          { directory: String(args.directory ?? deps.workspace.get()), sessionID: String(args.sessionID ?? this.state.sessionID ?? "") },
          { file: String(args.file ?? ""), patch: String(args.patch ?? ""), before: args.before, after: args.after },
          args.preview !== false,
        );
        return true;
      }
      case "openSessionDiff": {
        const client = await deps.connection.ready();
        const sessionID = String(args.sessionID ?? this.state.sessionID ?? "");
        if (!sessionID) throw new Error("no active session");
        const directory = deps.workspace.get();
        const result: any = await client.session.diff({ sessionID, location: { directory } } as any);
        const files = result?.data ?? result ?? [];
        await openSessionDiff(deps.diff, { directory, sessionID }, files);
        return true;
      }
      case "readFile": {
        const file = String(args.path ?? "");
        const uri = path.isAbsolute(file) ? vscode.Uri.file(file) : vscode.Uri.joinPath(vscode.Uri.file(deps.workspace.get()), file);
        const bytes = await vscode.workspace.fs.readFile(uri);
        return { text: Buffer.from(bytes).toString("utf8") };
      }

      // ---------------- host capabilities ----------------
      // ---------------- 宿主能力 ----------------
      case "openExternal": {
        const url = String(args.url ?? "");
        if (!/^https?:\/\//i.test(url)) throw new Error("only http(s) links may be opened");
        await vscode.env.openExternal(vscode.Uri.parse(url));
        return true;
      }
      case "copyToClipboard": {
        await vscode.env.clipboard.writeText(String(args.text ?? ""));
        return true;
      }
      case "setSetting": {
        const key = String(args.key ?? "");
        const validate = editableSettings[key];
        if (!validate) throw new Error(`setting "${key}" is not editable from the chat`);
        if (!validate(args.value)) throw new Error(`invalid value for "${key}"`);
        await vscode.workspace.getConfiguration("opencode").update(key, args.value, vscode.ConfigurationTarget.Global);
        deps.manager.broadcast({ type: "settings", settings: currentSettings() });
        return true;
      }
      case "setAutoApprove": {
        const sessionID = String(args.sessionID ?? "");
        if (!sessionID) throw new Error("sessionID is required");
        deps.autoApprove.set(sessionID, Boolean(args.enabled));
        this.post({ type: "autoApprove", sessionID, enabled: Boolean(args.enabled) });
        return true;
      }
      case "selectDirectory": {
        await deps.workspace.pick();
        return deps.workspace.get();
      }
      case "setDirectory": {
        const directory = String(args.directory ?? "");
        if (!deps.workspace.all().includes(directory)) throw new Error("unknown workspace folder");
        deps.workspace.set(directory);
        return directory;
      }
      case "newTerminal": {
        await deps.terminals.newPty({ title: typeof args.title === "string" ? args.title : undefined });
        return true;
      }
      case "openTui": {
        await deps.terminals.openTui();
        return true;
      }
      case "openWebUi": {
        const url = deps.terminals.webUrl();
        if (!url) throw new Error("not connected");
        await vscode.env.openExternal(vscode.Uri.parse(url));
        return true;
      }
      case "showLogs": {
        log.show();
        return true;
      }
      case "openSettings": {
        await vscode.commands.executeCommand("workbench.action.openSettings", "opencode");
        return true;
      }

      // ---------------- capabilities needed by Settings -> General / Processes ----------------
      // ---------------- Settings → General / Processes 需要的能力 ----------------
      case "getConnection": {
        // Initial values of the connection sub-form on the upstream General page
        // 上游 General 页的“连接子表单”初值
        return {
          mode: getSetting("server.mode", "auto"),
          url: getSetting("server.url", ""),
          username: getSetting("server.username", "opencode"),
          binary: getSetting("binaryPath", ""),
          hasPassword: Boolean(await deps.context.secrets.get(PASSWORD_KEY)),
        };
      }
      case "setConnection": {
        const mode = String(args.mode ?? "");
        if (!["auto", "service", "standalone", "url"].includes(mode)) throw new Error(`unknown server mode "${mode}"`);
        const config = vscode.workspace.getConfiguration("opencode");
        await config.update("server.mode", mode, vscode.ConfigurationTarget.Global);
        if (mode === "url") {
          await config.update("server.url", String(args.url ?? ""), vscode.ConfigurationTarget.Global);
          await config.update("server.username", String(args.username ?? ""), vscode.ConfigurationTarget.Global);
          const password = typeof args.password === "string" ? args.password : "";
          if (password) await deps.context.secrets.store(PASSWORD_KEY, password);
        } else {
          await config.update("binaryPath", String(args.binary ?? ""), vscode.ConfigurationTarget.Global);
        }
        return true;
      }
      case "reconnect": {
        await vscode.commands.executeCommand("opencode.reconnect");
        return true;
      }
      case "restartServer": {
        await vscode.commands.executeCommand("opencode.restartServer");
        return true;
      }
      case "openSettingsJson": {
        await vscode.commands.executeCommand("workbench.action.openSettingsJson");
        return true;
      }
      case "openShell": {
        const id = String(args.id ?? "");
        if (!id) throw new Error("id is required");
        await deps.terminals.showShell(id, typeof args.name === "string" ? args.name : undefined);
        return true;
      }
      case "openPty": {
        const id = String(args.id ?? "");
        if (!id) throw new Error("id is required");
        deps.terminals.attach(id, typeof args.name === "string" ? args.name : id, false);
        return true;
      }
      case "promptText": {
        // Let the webview ask the user for a piece of input (used by the Providers page for API keys)
        // 让 webview 能向用户要一段输入（Providers 页连 API key 用）
        const value = await vscode.window.showInputBox({
          title: typeof args.title === "string" ? args.title : undefined,
          prompt: typeof args.prompt === "string" ? args.prompt : undefined,
          password: Boolean(args.password),
          ignoreFocusOut: true,
        });
        return value;
      }
      case "setModelDefault": {
        // Upstream writes the opencode config file; here the user directory is left untouched and only a hint is shown
        // 上游会写 opencode 配置文件；这里暂不改用户目录，只提示
        throw new Error("Setting the default model isn't wired up in this build yet (it would rewrite your opencode config).");
      }

      // ---------------- session helpers ----------------
      // ---------------- 会话辅助 ----------------
      case "exportSession": {
        const client = await deps.connection.ready();
        const sessionID = String(args.sessionID ?? this.state.sessionID ?? "");
        if (!sessionID) throw new Error("no active session");
        const data: any = await client.experimental.session.export({ sessionID });
        const target = await vscode.window.showSaveDialog({
          title: "Export OpenCode session",
          defaultUri: vscode.Uri.file(path.join(deps.workspace.get(), `opencode-session-${sessionID.slice(0, 8)}.json`)),
          filters: { JSON: ["json"] },
        });
        if (!target) return false;
        await fs.writeFile(target.fsPath, JSON.stringify(data?.data ?? data, null, 2), "utf8");
        void vscode.window.showInformationMessage(`Session exported to ${path.basename(target.fsPath)}`);
        return true;
      }
      case "importSession": {
        const client = await deps.connection.ready();
        const picked = await vscode.window.showOpenDialog({ filters: { JSON: ["json"] }, canSelectMany: false });
        if (!picked?.length) return false;
        const raw = await fs.readFile(picked[0].fsPath, "utf8");
        const data = JSON.parse(raw);
        const created: any = await client.experimental.session.import({
          data,
          location: { directory: deps.workspace.get() },
        } as any);
        const id = created?.data?.id ?? created?.id;
        if (id) deps.manager.openSession(String(id), this.surface === "panel");
        return id ?? true;
      }
      case "log": {
        log.info(`[webview] ${String(args.message ?? "")}`);
        return true;
      }
      case "notify": {
        const text = String(args.message ?? "");
        if (args.kind === "error") void vscode.window.showErrorMessage(text);
        else void vscode.window.showInformationMessage(text);
        return true;
      }
      case "attachSelection": {
        const attachment = selectionAttachment((file) => deps.workspace.relative(file));
        if (attachment) this.post({ type: "command", command: { name: "attachment", attachment } });
        return Boolean(attachment);
      }
      case "attachFile": {
        const picked = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: "Attach" });
        const attachments = (picked ?? []).map((uri) => fileAttachment(uri, (file) => deps.workspace.relative(file)));
        if (attachments.length) this.post({ type: "command", command: { name: "attachments", attachments } });
        return attachments.length;
      }
      case "attachImage": {
        // Images only: the Attach images button of the upstream toolbar
        // 只挑图片：上游工具栏的「Attach images」按钮
        const picked = await vscode.window.showOpenDialog({
          canSelectMany: true,
          openLabel: "Attach",
          filters: { Images: ["png", "jpg", "jpeg", "gif", "webp", "bmp"] },
        });
        const attachments = (picked ?? []).map((uri) => fileAttachment(uri, (file) => deps.workspace.relative(file)));
        if (attachments.length) this.post({ type: "command", command: { name: "attachments", attachments } });
        return attachments.length;
      }
      case "setModel": {
        const model = args.model as ModelRefLike | undefined;
        deps.lastChoice.setDraft({ model });
        return true;
      }
      case "setAgent": {
        deps.lastChoice.setDraft({ agent: args.agent });
        return true;
      }
      case "closePanel": {
        if (this.surface === "panel") (this.host as vscode.WebviewPanel).dispose();
        return true;
      }
      case "openInTab": {
        const id = String(args.sessionID ?? this.session ?? "");
        if (id) await vscode.commands.executeCommand("opencode.openSessionInTab", id);
        return true;
      }
      case "moveToSidebar": {
        // Move to side panel in the editor tab: bring the session back to the sidebar keeping front-end state
        // 编辑器标签页里的「Move to side panel」：把当前会话搬回侧边栏（保留前端状态）
        const id = String(args.sessionID ?? this.session ?? "");
        if (id) await vscode.commands.executeCommand("opencode.moveToSidebar", id);
        return true;
      }
      default:
        throw new Error(`Unknown host method: ${method}`);
    }
  }

  // ---------------------------------------------------------------- called by the manager
  // ---------------------------------------------------------------- 供管理器调用

  /** Front-end state changed (the manager forwards it to the status bar) */
  /** 前端状态变化（由管理器转发给状态栏） */
  get reportedState(): ReportedState {
    return this.state;
  }

  get session(): string | undefined {
    return this.state.sessionID ?? this.sessionID;
  }

  /** Collect a snapshot of the UI state, used when migrating between containers */
  /** 把界面状态快照取回，用于跨容器迁移 */
  async collectState(): Promise<ReportedState | undefined> {
    if (!this.ready) return this.state;
    const id = ++this.messageID;
    try {
      return (await this.request(id, { type: "command", command: { name: "collectState" } })) as ReportedState;
    } catch {
      return this.state;
    }
  }

  /**
   * Host-initiated reverse request: rides the command channel with a requestID, the front end answers with
   * result
   */
  /** 宿主发起的反向请求：借 command 通道带上 requestID，前端用 result 回包 */
  private request(id: number, message: HostMessage): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("webview did not respond in time"));
      }, RPC_TIMEOUT);
      this.pending.set(id, { resolve, reject, timer });
      const isCommand = message.type === "command";
      void this.webview.postMessage(isCommand ? { ...message, command: { ...message.command, requestID: id } } : message);
    });
  }

  /** Lets the manager push a command (for example focus the composer) */
  /** 供管理器主动下发命令（例如 focus 输入框） */
  command(name: string, extra: Record<string, unknown> = {}): void {
    this.post({ type: "command", command: { name, ...extra } });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(new Error("webview disposed"));
      this.pending.delete(id);
    }
    for (const disposable of this.disposables) disposable.dispose();
  }
}

// ==================================================================== manager
// ==================================================================== 管理器

/**
 * Session view management (upstream `Ve`):
 * - registers the sidebar webview view
 * - manages editor tab instances (one session per tab)
 * - migrates state between the two
 */
/**
 * 会话视图管理（对应上游 `Ve` 类）：
 *   - 注册侧边栏 webview 视图
 *   - 管理编辑器标签页实例（每个标签页一个会话）
 *   - 在两者之间迁移状态
 */
export class ChatViews implements vscode.WebviewViewProvider, vscode.Disposable {
  static readonly viewType = "opencode.chat";
  static readonly panelType = "opencode.panel";

  private sidebar: WebviewController | undefined;
  private sidebarView: vscode.WebviewView | undefined;
  private pendingSession: { sessionID?: string; restore?: ReportedState } | undefined;
  private panels = new Map<string, { controller: WebviewController; panel: vscode.WebviewPanel; sessionID?: string }>();
  private readonly disposables: vscode.Disposable[] = [];
  private onStateListener: ((controller: WebviewController, state: ReportedState) => void) | undefined;

  constructor(
    private readonly deps: Omit<HostDeps, "manager">,
    private readonly context: vscode.ExtensionContext,
  ) {
    this.disposables.push(
      vscode.window.registerWebviewViewProvider(ChatViews.viewType, this, { webviewOptions: { retainContextWhenHidden: true } }),
    );
  }

  onState(listener: (controller: WebviewController, state: ReportedState) => void): void {
    this.onStateListener = listener;
  }

  private hostDeps(): HostDeps {
    return { ...this.deps, manager: this };
  }

  // ------------------------------------------------------------ sidebar
  // ------------------------------------------------------------ 侧边栏

  resolveWebviewView(view: vscode.WebviewView): void {
    this.sidebarView = view;
    const controller = new WebviewController(
      this.hostDeps(),
      "sidebar",
      view.webview,
      view,
      this.pendingSession ?? {},
    );
    this.pendingSession = undefined;
    this.sidebar = controller;
    this.disposables.push(
      controller,
      view.onDidChangeVisibility(() => controller.setVisible(view.visible)),
      view.onDidDispose(() => {
        if (this.sidebar === controller) this.sidebar = undefined;
      }),
    );
  }

  /** Show a session in the sidebar (used by Open in Sidebar) */
  /** 侧边栏显示某个会话（用于「在侧边栏打开」） */
  async showSidebar(sessionID?: string): Promise<void> {
    if (!this.sidebar && this.sidebarView) this.resolveWebviewView(this.sidebarView);
    this.pendingSession = { sessionID };
    await vscode.commands.executeCommand(`${ChatViews.viewType}.focus`);
    this.sidebar?.command("openSession", { sessionID });
  }

  // ------------------------------------------------------------ tabs
  // ------------------------------------------------------------ 标签页

  openInTab(options: { sessionID?: string; restore?: ReportedState } = {}): WebviewController {
    const key = options.sessionID ?? `new-${Date.now()}`;
    const existing = this.panels.get(key);
    if (existing) {
      existing.panel.reveal();
      return existing.controller;
    }

    const panel = vscode.window.createWebviewPanel(
      ChatViews.panelType,
      options.sessionID ? "OpenCode" : "OpenCode (new session)",
      vscode.ViewColumn.Active,
      { enableScripts: true, retainContextWhenHidden: true, enableFindWidget: true },
    );
    const controller = new WebviewController(this.hostDeps(), "panel", panel.webview, panel, options);
    this.panels.set(key, { controller, panel, sessionID: options.sessionID });
    this.disposables.push(
      controller,
      panel.onDidDispose(() => {
        this.panels.delete(key);
        controller.dispose();
      }),
    );
    return controller;
  }

  /** Open (or focus) the given session; inTab=false puts it in the sidebar */
  /** 打开（或聚焦）指定会话；inTab=false 表示放到侧边栏 */
  openSession(sessionID: string, inTab = true): void {
    if (inTab) {
      this.openInTab({ sessionID });
    } else {
      void this.showSidebar(sessionID);
    }
  }

  /** Move a tab session into the sidebar, keeping front-end state */
  /** 把某个标签页会话移动到侧边栏（保留前端状态） */
  async moveToSidebar(sessionID: string): Promise<void> {
    const entry = [...this.panels.entries()].find(([, value]) => value.sessionID === sessionID);
    if (!entry) {
      await this.showSidebar(sessionID);
      return;
    }
    const [key, value] = entry;
    const restore = await value.controller.collectState();
    this.panels.delete(key);
    value.panel.dispose();
    await this.showSidebar(sessionID);
    this.sidebar?.command("restore", { state: restore });
  }

  /** The currently active (visible) controller */
  /** 当前活跃（可见）的控制器 */
  active(): WebviewController | undefined {
    for (const entry of this.panels.values()) if (entry.panel.active) return entry.controller;
    return this.sidebar;
  }

  /** Whether any webview is visible (used by notify-only-when-hidden) */
  /** 是否存在可见的 webview（用于「只在隐藏时通知」） */
  anyVisible(): boolean {
    for (const entry of this.panels.values()) if (entry.panel.visible) return true;
    return Boolean(this.sidebarView?.visible);
  }

  // ------------------------------------------------------------ broadcast
  // ------------------------------------------------------------ 广播

  private controllers(): WebviewController[] {
    const list = [...this.panels.values()].map((entry) => entry.controller);
    if (this.sidebar) list.push(this.sidebar);
    return list;
  }

  broadcast(message: HostMessage): void {
    for (const controller of this.controllers()) controller.post(message);
  }

  /** Push new settings when a setting changes */
  /** 设置项变化时推送新设置 */
  pushSettings(): void {
    this.broadcast({ type: "settings", settings: currentSettings() });
  }

  /** Connection state changed */
  /** 连接状态变化 */
  pushConnection(state: ConnectionState): void {
    this.broadcast({ type: "connection", state });
  }

  /** Directory list changed (multi-root workspace) */
  /** 目录列表变化（多根工作区） */
  pushDirectories(directories: string[]): void {
    this.broadcast({ type: "directories", directories });
  }

  reportState(controller: WebviewController, state: ReportedState): void {
    this.onStateListener?.(controller, state);
    // Keep the tab title and key in sync (the sessionID only exists after creation)
    // 同步标签页标题与 key（新建会话后才知道 sessionID）
    for (const [key, entry] of [...this.panels.entries()]) {
      if (entry.controller !== controller) continue;
      if (state.sessionID && entry.sessionID !== state.sessionID) {
        entry.sessionID = state.sessionID;
        this.panels.delete(key);
        this.panels.set(state.sessionID, entry);
      }
      const title = state.title?.trim();
      entry.panel.title = title ? `OpenCode: ${title}` : "OpenCode";
    }
  }

  dispose(): void {
    for (const entry of this.panels.values()) {
      entry.controller.dispose();
      entry.panel.dispose();
    }
    this.panels.clear();
    this.sidebar?.dispose();
    for (const disposable of this.disposables) disposable.dispose();
  }
}
