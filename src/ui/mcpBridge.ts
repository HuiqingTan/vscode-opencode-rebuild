/**
 * IDE MCP bridge (upstream `_e`).
 *
 * Purpose: let the agent use information only VS Code has - diagnostics, open files, current selection,
 * symbol outline, go to definition/references, hover type info.
 *
 * How: the extension is an MCP **server** (not a client):
 * 1. connect over WebSocket to `{server}/api/experimental/client-mcp?name=<name>&location[directory]=...`
 * 2. answer the minimal MCP JSON-RPC set: initialize / ping / tools/list / tools/call
 * 3. tools surface to the model as `<mcpName>_<tool>`, mcpName comes from opencode.ide.mcpName
 *
 * Safety: every path argument must stay inside the current working directory (realpath checked, so symlinks
 * cannot escape).
 */
/**
 * IDE MCP 桥（对应上游 `_e` 类）。
 *
 * 作用：让 agent 能用 VS Code 才能提供的信息——诊断、打开的文件、当前选区、
 * 符号大纲、跳转定义/引用、hover 类型信息。
 *
 * 实现方式：扩展是一个 MCP **服务端**（不是客户端），
 *   1. 用 WebSocket 连到 `{server}/api/experimental/client-mcp?name=<name>&location[directory]=...`
 *   2. 响应 MCP 的最小 JSON-RPC 方法集：initialize / ping / tools/list / tools/call
 *   3. 工具名在模型侧呈现为 `<mcpName>_<tool>`，其中 mcpName 来自 opencode.ide.mcpName
 *
 * 安全：所有路径参数都必须落在当前工作目录内（含 realpath 校验，防符号链接逃逸）。
 */
import * as vscode from "vscode";
import * as fs from "node:fs";
import * as path from "node:path";
import { errorMessage, log } from "../core/logger";
import { getSetting } from "../core/config";
import type { WorkspaceScope } from "../core/workspace";
import type { Connection } from "../opencode/connection";

const META_SESSION = "ai.opencode/sessionID";
const PROTOCOL_VERSION = "2025-11-25";
const RECONNECT_DELAY = 500;
const RECONNECT_MAX = 10_000;

export type BridgeStatus = "off" | "connecting" | "connected" | "disconnected";

interface ToolContext {
  sessionID?: string;
}

interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  handler(args: Record<string, any>, ctx: ToolContext): Promise<unknown> | unknown;
}

/** Resolve a workspace-relative path to an absolute one; throws when it escapes or does not exist */
/** 把工作区内的相对路径解析为绝对路径；越界或不存在则抛错 */
export function resolveInside(root: string, candidate: string, platform = process.platform): string | undefined {
  const p = platform === "win32" ? path.win32 : path.posix;
  const base = p.resolve(root);
  const target = p.resolve(base, candidate);
  const rel = p.relative(base, target);
  if (rel === ".." || rel.startsWith(".." + p.sep) || p.isAbsolute(rel)) return undefined;
  return target;
}

export class McpBridge implements vscode.Disposable {
  private socketClient: { close(): Promise<void> } | undefined;
  private key = "";
  private generation = 0;
  private statusValue: BridgeStatus = "off";
  private name = "vscode";
  private calls = 0;
  private readonly emitter = new vscode.EventEmitter<BridgeStatus>();
  readonly onDidChangeStatus = this.emitter.event;

  constructor(
    private readonly connection: Connection,
    private readonly workspace: WorkspaceScope,
  ) {}

  get status(): BridgeStatus {
    return this.statusValue;
  }

  get serverName(): string {
    return this.name;
  }

  get callCount(): number {
    return this.calls;
  }

  private setStatus(status: BridgeStatus): void {
    if (status === this.statusValue) return;
    this.statusValue = status;
    this.emitter.fire(status);
  }

  /** Reconnect only when the connection parameters changed (server URL / directory / switch / name) */
  /** 连接参数变化（服务地址 / 目录 / 开关 / 名称）时才重建连接 */
  async refresh(): Promise<void> {
    const enabled = getSetting("ide.enableMcpBridge", true);
    const name = (getSetting("ide.mcpName", "vscode") || "vscode").replace(/[^a-zA-Z0-9_-]/g, "_");
    const endpoint = this.connection.state.url;
    const key =
      enabled && endpoint && this.connection.state.status === "connected"
        ? `${endpoint}|${name}|${this.workspace.get()}`
        : "";

    if (key === this.key) return;
    const generation = ++this.generation;
    await this.close();
    if (generation !== this.generation) return;

    this.key = key;
    this.name = name;
    if (!key || !endpoint) {
      this.setStatus("off");
      return;
    }

    try {
      this.socketClient = startClient({
        url: endpoint,
        name,
        directory: this.workspace.get(),
        // The WebSocket handshake bypasses the SDK, so the Basic header must be added by hand, otherwise
        // /api/experimental/client-mcp keeps returning 401
        // WebSocket 握手不经过 SDK，必须手动带 Basic 头，否则 /api/experimental/client-mcp 一直 401
        headers: this.connection.authHeaders,
        tools: this.tools(),
        onStatus: (status) => {
          if (this.socketClient) this.setStatus(status);
        },
      });
      log.info(`IDE MCP bridge "${name}" attached`);
    } catch (error) {
      log.warn(`IDE MCP bridge failed: ${errorMessage(error)}`);
      this.setStatus("disconnected");
    }
  }

  async close(): Promise<void> {
    const client = this.socketClient;
    this.socketClient = undefined;
    await client?.close().catch(() => {});
  }

  private abs(value: unknown): vscode.Uri {
    if (typeof value !== "string" || !value) throw new Error("path is required");
    const root = this.workspace.get();
    const resolved = resolveInside(root, value);
    if (!resolved) throw new Error("path is outside the workspace");
    // Existing files go through realpath as well, so a symlink cannot point outside the workspace
    // 已存在的文件还要过一次 realpath，防止符号链接指到工作区外
    if (fs.existsSync(resolved)) {
      const real = resolveInside(fs.realpathSync.native(root), fs.realpathSync.native(resolved));
      if (real === undefined) throw new Error("path is outside the workspace");
    }
    return vscode.Uri.file(resolved);
  }

  private rel(uri: vscode.Uri): string {
    return this.workspace.relative(uri.fsPath);
  }

  private position(args: Record<string, unknown>): vscode.Position {
    return new vscode.Position(
      Math.max(0, Number(args.line ?? 1) - 1),
      Math.max(0, Number(args.character ?? 1) - 1),
    );
  }

  private formatLocation(item: vscode.Location | vscode.LocationLink): string {
    const uri = "targetUri" in item ? item.targetUri : item.uri;
    const range = "targetRange" in item ? item.targetRange : item.range;
    return `${this.rel(uri)}:${range.start.line + 1}:${range.start.character + 1}`;
  }

  private tools(): McpTool[] {
    const text = (value: unknown) => ({
      content: [{ type: "text" as const, text: String(value || "(empty)") }],
    });
    const wrap = <A extends Record<string, any>>(fn: (args: A) => Promise<unknown> | unknown) =>
      async (args: A) => {
        this.calls++;
        try {
          return text(await fn(args ?? ({} as A)));
        } catch (error) {
          return { content: [{ type: "text" as const, text: errorMessage(error) }], isError: true };
        }
      };

    const positionSchema = {
      type: "object",
      properties: {
        path: { type: "string", description: "File path, absolute or relative to the workspace" },
        line: { type: "number", description: "1-based line" },
        character: { type: "number", description: "1-based column" },
      },
      required: ["path", "line", "character"],
    };

    return [
      {
        name: "get_diagnostics",
        description:
          "Get VS Code diagnostics (errors, warnings from language servers and linters). Optionally limit to one file.",
        inputSchema: {
          type: "object",
          properties: { path: { type: "string", description: "Optional file path; omit for the whole workspace" } },
        },
        handler: wrap((args: { path?: string }) => {
          const uri = args.path ? this.abs(args.path) : undefined;
          return formatDiagnostics(uri, 500) || "No diagnostics.";
        }),
      },
      {
        name: "get_open_editors",
        description: "List the files currently open in VS Code editor tabs, marking the active and unsaved ones.",
        inputSchema: { type: "object", properties: {} },
        handler: wrap(() => {
          const active = vscode.window.activeTextEditor?.document.uri.toString();
          const rows: string[] = [];
          for (const group of vscode.window.tabGroups.all) {
            for (const tab of group.tabs) {
              const input = tab.input;
              if (input instanceof vscode.TabInputText) {
                const flags = [input.uri.toString() === active ? "active" : "", tab.isDirty ? "unsaved" : ""].filter(Boolean);
                rows.push(`${this.rel(input.uri)}${flags.length ? ` (${flags.join(", ")})` : ""}`);
              }
            }
          }
          return rows.join("\n") || "No open editors.";
        }),
      },
      {
        name: "get_selection",
        description: "Get the active editor's file, cursor position and currently selected text.",
        inputSchema: { type: "object", properties: {} },
        handler: wrap(() => {
          const editor = vscode.window.activeTextEditor;
          if (!editor) return "No active editor.";
          const selection = editor.selection;
          const location = `${this.rel(editor.document.uri)}:${selection.start.line + 1}:${selection.start.character + 1}-${selection.end.line + 1}:${selection.end.character + 1}`;
          return selection.isEmpty ? `${location}\n(no selection)` : `${location}\n${editor.document.getText(selection)}`;
        }),
      },
      {
        name: "open_file",
        description: "Open a file in the VS Code editor for the user, optionally revealing a line range.",
        inputSchema: {
          type: "object",
          properties: {
            path: { type: "string" },
            line: { type: "number", description: "1-based start line" },
            endLine: { type: "number", description: "1-based end line" },
          },
          required: ["path"],
        },
        handler: wrap(async (args: { path: string; line?: number; endLine?: number }) => {
          const uri = this.abs(args.path);
          const document = await vscode.workspace.openTextDocument(uri);
          const start = Math.max(0, Number(args.line ?? 1) - 1);
          const end = Math.max(start, Number(args.endLine ?? args.line ?? 1) - 1);
          const range = new vscode.Range(start, 0, end, document.lineAt(Math.min(end, document.lineCount - 1)).text.length);
          await vscode.window.showTextDocument(document, { selection: args.line ? range : undefined, preview: false });
          return `Opened ${this.rel(uri)}`;
        }),
      },
      {
        name: "workspace_symbols",
        description: "Search workspace symbols (classes, functions, variables) by name using the language servers.",
        inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
        handler: wrap(async (args: { query?: string }) => {
          const symbols =
            (await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
              "vscode.executeWorkspaceSymbolProvider",
              String(args.query ?? ""),
            )) ?? [];
          return (
            symbols
              .slice(0, 200)
              .map(
                (symbol) =>
                  `${vscode.SymbolKind[symbol.kind]} ${symbol.name}${symbol.containerName ? ` (${symbol.containerName})` : ""} — ${this.formatLocation(symbol.location)}`,
              )
              .join("\n") || "No symbols found."
          );
        }),
      },
      {
        name: "document_symbols",
        description: "Get the symbol outline of a file.",
        inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
        handler: wrap(async (args: { path: string }) => {
          const uri = this.abs(args.path);
          const symbols =
            (await vscode.commands.executeCommand<Array<vscode.DocumentSymbol | vscode.SymbolInformation>>(
              "vscode.executeDocumentSymbolProvider",
              uri,
            )) ?? [];
          const rows: string[] = [];
          const walk = (items: Array<vscode.DocumentSymbol | vscode.SymbolInformation>, depth: number) => {
            for (const item of items) {
              const range = "range" in item ? item.range : item.location.range;
              rows.push(`${"  ".repeat(depth)}${vscode.SymbolKind[item.kind]} ${item.name} :${range.start.line + 1}-${range.end.line + 1}`);
              if ("children" in item && item.children?.length) walk(item.children, depth + 1);
            }
          };
          walk(symbols, 0);
          return rows.join("\n") || "No symbols.";
        }),
      },
      {
        name: "go_to_definition",
        description: "Find the definition of the symbol at a position.",
        inputSchema: positionSchema,
        handler: wrap(async (args: Record<string, unknown>) => {
          const items =
            (await vscode.commands.executeCommand<Array<vscode.Location | vscode.LocationLink>>(
              "vscode.executeDefinitionProvider",
              this.abs(args.path),
              this.position(args),
            )) ?? [];
          return items.map((item) => this.formatLocation(item)).join("\n") || "No definition found.";
        }),
      },
      {
        name: "find_references",
        description: "Find all references to the symbol at a position.",
        inputSchema: positionSchema,
        handler: wrap(async (args: Record<string, unknown>) => {
          const items =
            (await vscode.commands.executeCommand<vscode.Location[]>(
              "vscode.executeReferenceProvider",
              this.abs(args.path),
              this.position(args),
            )) ?? [];
          return items.slice(0, 500).map((item) => this.formatLocation(item)).join("\n") || "No references found.";
        }),
      },
      {
        name: "hover",
        description: "Get type information and documentation for the symbol at a position.",
        inputSchema: positionSchema,
        handler: wrap(async (args: Record<string, unknown>) => {
          const hovers =
            (await vscode.commands.executeCommand<vscode.Hover[]>(
              "vscode.executeHoverProvider",
              this.abs(args.path),
              this.position(args),
            )) ?? [];
          const parts = hovers.flatMap((hover) =>
            hover.contents.map((content) => (typeof content === "string" ? content : "value" in content ? content.value : "")),
          );
          return parts.filter(Boolean).join("\n---\n") || "No hover information.";
        }),
      },
    ];
  }

  dispose(): void {
    this.generation++;
    void this.close();
    this.emitter.dispose();
  }
}

/** Format diagnostics (workspace or single file), at most limit entries */
/** 诊断信息格式化（工作区或单文件），最多 limit 条 */
export function formatDiagnostics(uri: vscode.Uri | undefined, limit: number): string {
  const entries: Array<[vscode.Uri, vscode.Diagnostic[]]> = uri
    ? [[uri, vscode.languages.getDiagnostics(uri)]]
    : vscode.languages.getDiagnostics();
  const rows: string[] = [];
  for (const [file, diagnostics] of entries) {
    for (const diagnostic of diagnostics) {
      if (diagnostic.severity > vscode.DiagnosticSeverity.Information) continue;
      const severity =
        diagnostic.severity === vscode.DiagnosticSeverity.Error
          ? "error"
          : diagnostic.severity === vscode.DiagnosticSeverity.Warning
            ? "warning"
            : "info";
      rows.push(
        `${vscode.workspace.asRelativePath(file)}:${diagnostic.range.start.line + 1}:${diagnostic.range.start.character + 1} ${severity}: ${diagnostic.message}`,
      );
      if (rows.length >= limit) return rows.join("\n");
    }
  }
  return rows.join("\n");
}

interface ClientOptions {
  url: string;
  name: string;
  directory: string;
  headers?: Record<string, string>;
  tools: McpTool[];
  onStatus: (status: BridgeStatus) => void;
}

/**
 * Minimal MCP over WebSocket client:
 * handles only the JSON-RPC requests the server sends (initialize / ping / tools/list / tools/call).
 */
/**
 * 极简 MCP over WebSocket 客户端：
 * 只处理服务端发来的 JSON-RPC 请求（initialize / ping / tools/list / tools/call）。
 */
function startClient(options: ClientOptions): { close(): Promise<void> } {
  const state = { disposed: false, delay: RECONNECT_DELAY, socket: undefined as WebSocket | undefined, timer: undefined as NodeJS.Timeout | undefined };

  const connect = () => {
    if (state.disposed) return;
    // Node's built-in (undici) WebSocket accepts init as the second argument, which allows custom headers;
    // the standard lib.dom WebSocket type has no such overload, hence the assertion
    // Node 内置（undici）WebSocket 的第二个参数可以传 init，支持自定义请求头；
    // 标准 lib.dom 的 WebSocket 类型里没有这个重载，这里断言一下
    const Ctor = WebSocket as unknown as new (url: string, init?: { headers?: Record<string, string> }) => WebSocket;
    const socket = options.headers && Object.keys(options.headers).length ? new Ctor(bridgeUrl(options), { headers: options.headers }) : new WebSocket(bridgeUrl(options));
    state.socket = socket;
    options.onStatus("connecting");

    socket.addEventListener("open", () => options.onStatus("connected"));
    socket.addEventListener("close", (event: any) => {
      if (state.socket === socket) state.socket = undefined;
      if (state.disposed) return;
      options.onStatus("disconnected");
      // 401/403 means the credentials are wrong, retrying is pointless, so log the reason
      // 401/403 说明认证没带对，重试也是白费，直接把原因写进日志
      if (event?.code === 1006 || event?.code === 1008 || event?.code === 1011) {
        log.warn(`IDE MCP bridge socket closed (code=${event?.code}${event?.reason ? `, ${event.reason}` : ""})`);
      }
      state.timer = setTimeout(connect, state.delay);
      state.delay = Math.min(state.delay * 2, RECONNECT_MAX);
    });
    socket.addEventListener("message", (event) => {
      if (state.disposed || typeof event.data !== "string") return;
      const message = parseJson(event.data);
      if (!message) return;
      if (message.method === "notifications/initialized") state.delay = RECONNECT_DELAY;
      if ((typeof message.id !== "string" && typeof message.id !== "number") || typeof message.method !== "string") return;
      dispatch(options, message.method, message.params).then((reply) =>
        send(socket, { jsonrpc: "2.0", id: message.id, ...reply }),
      );
    });
  };

  connect();
  return {
    async close() {
      state.disposed = true;
      if (state.timer) clearTimeout(state.timer);
      state.socket?.close(1000);
    },
  };
}

async function dispatch(options: ClientOptions, method: string, params: any): Promise<Record<string, unknown>> {
  switch (method) {
    case "initialize":
      return {
        result: {
          protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: options.name, version: "1.0.0" },
        },
      };
    case "ping":
      return { result: {} };
    case "tools/list":
      return {
        result: {
          tools: options.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: { type: "object", ...tool.inputSchema },
          })),
        },
      };
    case "tools/call": {
      const tool = options.tools.find((candidate) => candidate.name === params?.name);
      if (!tool) return { error: { code: -32602, message: `Unknown tool: ${String(params?.name)}` } };
      const sessionID = params?._meta?.[META_SESSION];
      try {
        const result = await tool.handler(params?.arguments ?? {}, {
          sessionID: typeof sessionID === "string" ? sessionID : undefined,
        });
        return { result };
      } catch (error) {
        return {
          result: {
            content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
            isError: true,
          },
        };
      }
    }
  }
  return { error: { code: -32601, message: `Method not found: ${method}` } };
}

function send(socket: WebSocket, payload: unknown): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
}

function parseJson(text: string): any {
  try {
    const value = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Build the MCP endpoint: {base}/api/experimental/client-mcp?name=&location[directory]= */
/** 拼接 MCP 端点：{base}/api/experimental/client-mcp?name=&location[directory]= */
function bridgeUrl(options: ClientOptions): string {
  const base = new URL(options.url);
  if (!base.pathname.endsWith("/")) base.pathname += "/";
  const url = new URL("api/experimental/client-mcp", base);
  url.search = base.search;
  url.searchParams.set("location[directory]", options.directory);
  url.searchParams.set("name", options.name);
  url.protocol = url.protocol === "https:" || url.protocol === "wss:" ? "wss:" : "ws:";
  return url.toString();
}
