/**
 * Last choice memory (upstream `qe` class, globalState key = opencode.lastChoice).
 *
 * Why it exists: when a session is created the server has no idea which model/agent the user picked last.
 * The extension stores the last used model / agent per working directory in globalState and
 * hands it back when a new session starts, so the experience stays continuous.
 * It also records the user's MCP intent (connect / disconnect) and re-applies it after a reconnect.
 */
/**
 * 「上次选择」记忆（对应上游 `qe` 类，globalState key = opencode.lastChoice）。
 *
 * 为什么需要它：新建会话时服务端并不知道用户上次选了哪个模型/agent，
 * 扩展把每个工作目录下最后使用过的 model / agent 记在 globalState 里，
 * 新建会话时由前端带回，保证体验连续。
 * 同时记录 MCP 服务器的「用户意图」（想连/想断），重连后自动重新应用。
 */
import * as vscode from "vscode";
import type { OpenCodeClient } from "@opencode/client";
import { errorMessage, log } from "./logger";
import type { ModelRefLike } from "../protocol";
import type { WorkspaceScope } from "./workspace";
import type { Connection } from "../opencode/connection";

const STATE_KEY = "opencode.lastChoice";
const MAX_DIRECTORIES = 50;

interface DirectoryChoice {
  model?: ModelRefLike;
  agent?: string;
  mcp?: Record<string, "connect" | "disconnect">;
}

type Store = Record<string, DirectoryChoice>;

/** Validate the model reference coming from the front end so junk never reaches globalState */
/** 校验前端传上来的模型引用，避免脏数据写进 globalState */
function normalizeModel(value: unknown): ModelRefLike | undefined {
  if (!value || typeof value !== "object") return undefined;
  const model = value as Record<string, unknown>;
  if (typeof model.id !== "string" || typeof model.providerID !== "string") return undefined;
  return {
    id: model.id,
    providerID: model.providerID,
    ...(typeof model.variant === "string" ? { variant: model.variant } : {}),
  };
}

export class LastChoice implements vscode.Disposable {
  private store: Store = {};
  private readonly draftEmitter = new vscode.EventEmitter<{ model?: ModelRefLike; agent?: string }>();
  readonly onDidChangeDraft = this.draftEmitter.event;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly workspace: WorkspaceScope,
    private readonly connection: Connection,
  ) {
    const stored = context.globalState.get<Store>(STATE_KEY);
    if (stored && typeof stored === "object") this.store = stored;

    this.subscriptions = [
      // Re-apply MCP intent once connected
      // 连上服务后重新应用 MCP 意图
      connection.onDidChange((state) => {
        if (state.status === "connected") void this.reapplyMcp();
      }),
      workspace.onDidChange(() => {
        if (connection.state.status === "connected") void this.reapplyMcp();
      }),
      this.draftEmitter,
    ];
  }

  private get record(): DirectoryChoice {
    return this.store[this.workspace.get()] ?? {};
  }

  private update(patch: DirectoryChoice): void {
    const directory = this.workspace.get();
    const { [directory]: previous, ...rest } = this.store;
    const keys = Object.keys(rest);
    // Keep only the most recent MAX_DIRECTORIES directories so globalState cannot grow forever
    // 只保留最近 MAX_DIRECTORIES 个目录，防止 globalState 无限增长
    for (const key of keys.slice(0, Math.max(0, keys.length - (MAX_DIRECTORIES - 1)))) delete rest[key];
    this.store = { ...rest, [directory]: { ...previous, ...patch } };
    void this.context.globalState.update(STATE_KEY, this.store).then(undefined, (error) => {
      log.warn(`failed to persist last choice: ${errorMessage(error)}`);
    });
  }

  /** Called when the front end switches model/agent in the draft state before a session exists */
  /** 前端在「尚未创建会话」的草稿态切换模型/agent 时调用 */
  setDraft(draft: { model?: unknown; agent?: unknown }): void {
    const patch: DirectoryChoice = {};
    const model = normalizeModel(draft.model);
    if (model && JSON.stringify(model) !== JSON.stringify(this.record.model)) patch.model = model;
    const agent = typeof draft.agent === "string" && draft.agent ? draft.agent : undefined;
    if (agent && agent !== this.record.agent) patch.agent = agent;
    if (Object.keys(patch).length === 0) return;
    this.update(patch);
    this.draftEmitter.fire(this.getDraft());
  }

  getDraft(): { model?: ModelRefLike; agent?: string } {
    return { model: this.record.model, agent: this.record.agent };
  }

  rememberMcp(server: string, intent: "connect" | "disconnect"): void {
    if (this.record.mcp?.[server] === intent) return;
    this.update({ mcp: { ...this.record.mcp, [server]: intent } });
  }

  /** Re-send the user's previous MCP connect intent after a reconnect or a directory switch */
  /** 重连 / 切换目录后，把用户之前的 MCP 连接意图重新下发 */
  private async reapplyMcp(): Promise<void> {
    const client: OpenCodeClient | undefined = this.connection.client;
    const directory = this.workspace.get();
    const intents = this.record.mcp;
    if (!client || !intents) return;
    try {
      const current = await client.mcp.list({ location: { directory } });
      const status = new Map(current.data.map((server) => [server.name, server.status.status]));
      for (const [name, intent] of Object.entries(intents)) {
        if (!status.has(name)) continue;
        const connected = status.get(name) === "connected";
        if (intent === "connect" && !connected) {
          await client.mcp.connect({ server: name, location: { directory } }).catch((error) => {
            log.debug(`re-apply mcp connect ${name}: ${errorMessage(error)}`);
          });
        } else if (intent === "disconnect" && connected) {
          await client.mcp.disconnect({ server: name, location: { directory } }).catch((error) => {
            log.debug(`re-apply mcp disconnect ${name}: ${errorMessage(error)}`);
          });
        }
      }
    } catch (error) {
      log.debug(`re-apply mcp intents: ${errorMessage(error)}`);
    }
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
  }
}
