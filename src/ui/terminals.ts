/**
 * Terminal integration (upstream `re`/`oe`):
 * 1. openTui() runs the `opencode` TUI in a VS Code terminal
 * 2. newPty()/attach() attach to a server-side PTY - the terminal really runs inside the opencode
 * server process and is bridged over WebSocket, so closing VS Code does not kill it (attach reconnects)
 * 3. showShell() follows the output of a background shell task (polls shell.output)
 *
 * PTY protocol (reverse-engineered from dist/extension.js):
 * token = POST /api/pty/{ptyID}/connect-token (SDK: pty.connect.token, with the x-opencode-ticket header)
 * ws = {base}/api/pty/{id}/connect?location[directory]=&ticket=
 * send: plain text (keystrokes)
 * receive: string (raw output) or ArrayBuffer; a leading 0 byte means a control frame and must be skipped
 * size: pty.update({ ptyID, size: { rows, cols } })
 */
/**
 * 终端集成（对应上游 `re`/`oe` 类）：
 *   1. openTui()      在 VS Code 终端里跑 `opencode` TUI
 *   2. newPty()/attach() 连接「服务端 PTY」——终端实际跑在 opencode server 进程里，
 *      通过 WebSocket 双向转发，关掉 VS Code 也不会杀掉进程（可用 attach 重连）
 *   3. showShell()    跟踪一个后台 shell 任务的输出（轮询 shell.output）
 *
 * PTY 协议（逆向 dist/extension.js 得到）：
 *   token = POST /api/pty/{ptyID}/connect-token（SDK: pty.connect.token，带 x-opencode-ticket 头）
 *   ws    = {base}/api/pty/{id}/connect?location[directory]=&ticket=
 *   发送：纯文本（键盘输入）
 *   接收：字符串（直接输出）或 ArrayBuffer；若首字节为 0 表示控制帧，需要跳过
 *   尺寸：pty.update({ ptyID, size: { rows, cols } })
 */
import * as vscode from "vscode";
import type { OpenCodeClient } from "@opencode/client";
import { errorMessage, log } from "../core/logger";
import type { Connection } from "../opencode/connection";

/** Maximum time to follow a background shell (30 minutes) */
/** 跟踪后台 shell 输出的最长时间（30 分钟） */
const SHELL_FOLLOW_TIMEOUT = 30 * 60 * 1000;

interface AttachedTerminal {
  terminal: vscode.Terminal;
  cleanup: () => void;
}

export class Terminals implements vscode.Disposable {
  private readonly attached = new Map<string, AttachedTerminal>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly connection: Connection,
    private readonly directory: () => string,
    private readonly binaryPath: () => Promise<string>,
  ) {
    this.disposables.push(
      vscode.window.onDidCloseTerminal((terminal) => {
        for (const [id, entry] of this.attached) {
          if (entry.terminal === terminal) {
            entry.cleanup();
            this.attached.delete(id);
          }
        }
      }),
    );
  }

  /** Open the interactive OpenCode TUI */
  /** 打开 OpenCode 的交互式 TUI */
  async openTui(args: string[] = []): Promise<void> {
    const binary = await this.binaryPath();
    const terminal = vscode.window.createTerminal({
      name: "OpenCode TUI",
      shellPath: binary,
      shellArgs: args,
      cwd: this.directory(),
      iconPath: new vscode.ThemeIcon("sparkle"),
      location: { viewColumn: vscode.ViewColumn.Beside },
    });
    terminal.show();
  }

  /** Create a new PTY on the server and attach to it */
  /** 在服务端创建一个新 PTY 并附着 */
  async newPty(options: { title?: string; command?: string; args?: string[] } = {}): Promise<void> {
    const client = await this.connection.ready();
    const directory = this.directory();
    const created = await client.pty.create({
      location: { directory },
      title: options.title,
      command: options.command,
      args: options.args,
    });
    this.attach(created.data.id, created.data.title || "OpenCode Terminal", true);
  }

  /** Pick an existing server-side terminal and attach to it */
  /** 选择并附着到一个已存在的服务端终端 */
  async pickAndAttach(): Promise<void> {
    const client = await this.connection.ready();
    const directory = this.directory();
    const terminals = await client.pty.list({ location: { directory } });
    if (terminals.data.length === 0) {
      const choice = await vscode.window.showInformationMessage("No server terminals are running.", "Create one");
      if (choice) await this.newPty();
      return;
    }
    const picked = await vscode.window.showQuickPick(
      terminals.data.map((pty) => ({
        label: pty.title || pty.command,
        description: `${pty.status}${pty.exitCode !== undefined ? ` (${pty.exitCode})` : ""} · pid ${pty.pid}`,
        detail: pty.cwd,
        id: pty.id,
      })),
      { title: "Attach to OpenCode server terminal" },
    );
    if (picked) this.attach(picked.id, picked.label, false);
  }

  /** Attach a server-side PTY as a VS Code terminal */
  /** 把一个服务端 PTY 附着成 VS Code 终端 */
  attach(ptyID: string, name: string, ownsProcess: boolean): vscode.Terminal {
    const writeEmitter = new vscode.EventEmitter<string>();
    const closeEmitter = new vscode.EventEmitter<void>();
    const directory = this.directory();
    const decoder = new TextDecoder();

    let socket: WebSocket | undefined;
    let closed = false;
    let dimensions: { rows: number; columns: number } | undefined;

    const resize = async (size: { rows: number; columns: number }) => {
      const client = await this.connection.ready();
      await client.pty.update({ ptyID, location: { directory }, size: { rows: size.rows, cols: size.columns } }).catch(() => {});
    };

    const connect = async () => {
      try {
        const client = await this.connection.ready();
        if (closed) return;

        const endpoint = this.connection.state.url;
        if (!endpoint) throw new Error("Not connected to an OpenCode server.");

        const token = await client.pty.connect.token({
          ptyID,
          location: { directory },
          "x-opencode-ticket": "1",
        } as any);
        if (closed) return;

        const url = new URL(`api/pty/${encodeURIComponent(ptyID)}/connect`, endpoint + "/");
        url.searchParams.set("location[directory]", directory);
        url.searchParams.set("ticket", token.data.ticket);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";

        socket = new WebSocket(url);
        socket.binaryType = "arraybuffer";
        socket.onmessage = (event: MessageEvent) => {
          if (typeof event.data === "string") {
            writeEmitter.fire(event.data);
            return;
          }
          const bytes = new Uint8Array(event.data as ArrayBuffer);
          // A leading 0 byte marks a control frame (size / heartbeat) and is not written to the terminal
          // 首字节 0 是控制帧（尺寸/心跳），不写入终端
          if (bytes[0] !== 0) writeEmitter.fire(decoder.decode(bytes, { stream: true }));
        };
        socket.onopen = () => {
          if (dimensions) void resize(dimensions);
        };
        socket.onclose = () => {
          if (closed) return;
          writeEmitter.fire(`\r\n\u001b[2m[OpenCode terminal disconnected]\u001b[0m\r\n`);
          closeEmitter.fire();
        };
      } catch (error) {
        writeEmitter.fire(`\r\n\u001b[31mFailed to attach: ${errorMessage(error)}\u001b[0m\r\n`);
        log.error(`pty attach failed: ${errorMessage(error)}`);
      }
    };

    const cleanup = () => {
      if (closed) return;
      closed = true;
      this.attached.delete(ptyID);
      socket?.close();
      if (ownsProcess) {
        // Terminals created by this window: closing the terminal deletes the server-side process
        // 由本窗口创建的终端：关掉终端时同步删除服务端进程
        void this.connection.ready()
          .then((client) => client.pty.remove({ ptyID, location: { directory } }))
          .catch(() => {});
      }
      writeEmitter.dispose();
      closeEmitter.dispose();
    };

    const pty: vscode.Pseudoterminal = {
      onDidWrite: writeEmitter.event,
      onDidClose: closeEmitter.event,
      open: (terminalDimensions) => {
        dimensions = terminalDimensions;
        void connect();
      },
      close: cleanup,
      handleInput: (data) => {
        if (socket?.readyState === WebSocket.OPEN) socket.send(data);
      },
      setDimensions: (size) => {
        dimensions = size;
        void resize(size);
      },
    };

    const terminal = vscode.window.createTerminal({
      name,
      pty,
      iconPath: new vscode.ThemeIcon("server-process"),
    });
    this.attached.set(ptyID, { terminal, cleanup });
    terminal.show();
    return terminal;
  }

  /** Follow the output of a background shell task (read-only) */
  /** 跟踪一个后台 shell 任务的输出（只读） */
  async showShell(id: string, name?: string): Promise<void> {
    const client = await this.connection.ready();
    const directory = this.directory();
    const writeEmitter = new vscode.EventEmitter<string>();
    let closed = false;

    const pty: vscode.Pseudoterminal = {
      onDidWrite: writeEmitter.event,
      open: () => {
        void (async () => {
          let cursor = 0;
          const started = Date.now();
          while (!closed) {
            try {
              const chunk = await client.shell.output({ id, location: { directory }, cursor });
              if (chunk.data.output) {
                writeEmitter.fire(chunk.data.output.replace(/\r?\n/g, "\r\n"));
              }
              cursor = chunk.data.cursor;
              const status = await client.shell.get({ id, location: { directory } } as any);
              const state = (status as any).data?.status ?? (status as any).status;
              if (state && state !== "running") {
                writeEmitter.fire(`\r\n\u001b[2m[${state}]\u001b[0m\r\n`);
                break;
              }
              if (Date.now() - started > SHELL_FOLLOW_TIMEOUT) {
                writeEmitter.fire(
                  `\r\n\u001b[33mStill running after 30 minutes — stopped following; open it in a terminal to keep watching.\u001b[0m\r\n`,
                );
                break;
              }
            } catch (error) {
              writeEmitter.fire(`\r\n\u001b[31m${errorMessage(error)}\u001b[0m\r\n`);
              break;
            }
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
        })();
      },
      close: () => {
        closed = true;
        writeEmitter.dispose();
      },
    };

    vscode.window.createTerminal({ name: name ?? `OpenCode: ${id}`, pty, iconPath: new vscode.ThemeIcon("terminal") }).show();
  }

  /** Used by the Open in Web UI command: build the browser URL */
  /** 供命令「Open in Web UI」使用：拼出浏览器地址 */
  webUrl(): string | undefined {
    return this.connection.state.url;
  }

  dispose(): void {
    for (const entry of this.attached.values()) entry.cleanup();
    this.attached.clear();
    for (const disposable of this.disposables) disposable.dispose();
  }
}

/** Lets callers (command registration) know whether a client connection is required first */
/** 供外部（命令注册）判断是否需要先连接客户端 */
export type TerminalClient = OpenCodeClient;
