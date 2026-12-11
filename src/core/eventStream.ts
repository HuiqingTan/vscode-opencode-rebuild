/**
 * Event stream bridge (upstream `Ae` class).
 *
 * The OpenCode server pushes `session.*`, `permission.*`, `mcp.status.changed` and friends over SSE.
 * This class is responsible for:
 * 1. subscribing and forwarding events to internal listeners (webview controller, status bar, automation)
 * 2. reconnecting with exponential backoff (500ms -> 15s) and announcing a successful reconnect so the front
 * end can resync
 * 3. an idle watchdog: 60s without any frame (heartbeats included) means the connection is dead, abort and
 * reconnect
 * 4. two failed reconnects in a row -> mark the connection as error and let the user hit reconnect
 */
/**
 * 事件流桥（对应上游 `Ae` 类）。
 *
 * OpenCode 服务端通过 SSE 推送 `session.*`、`permission.*`、`mcp.status.changed` 等事件。
 * 这个类负责：
 *   1. 订阅事件并转发给扩展内部监听者（webview 控制器、状态栏、自动化模块）
 *   2. 断线重连：指数退避（500ms → 15s），并把重连成功通知出去（前端据此做全量 resync）
 *   3. 空闲看门狗：60s 没有任何帧（含心跳）就判定连接已死，主动 abort 重连
 *   4. 连续两次重连失败 -> 把 connection 标记为 error，让用户点「重连」
 */
import * as vscode from "vscode";
import { errorMessage, log } from "./logger";
import type { Connection } from "../opencode/connection";

export interface ServerEvent {
  type: string;
  data?: any;
  created?: number;
}

const IDLE_TIMEOUT = 60_000;

export class EventStream implements vscode.Disposable {
  private readonly eventEmitter = new vscode.EventEmitter<ServerEvent>();
  private readonly reconnectEmitter = new vscode.EventEmitter<void>();
  readonly onEvent = this.eventEmitter.event;
  readonly onDidReconnect = this.reconnectEmitter.event;

  private abort: AbortController | undefined;
  private running = false;
  private disposed = false;
  /** Incremented on every restart so the old loop exits on its own */
  /** 每次 restart 递增，用于让旧循环自然退出 */
  private generation = 0;
  private resyncOnConnect = false;

  constructor(private readonly connection: Connection) {}

  start(): void {
    if (this.running || this.disposed) return;
    this.running = true;
    void this.loop();
  }

  /**
   * After a successful reconnect force a full resync in the front end (needed after config hot reload and
   * service restarts)
   */
  /** 重连成功后强制前端做一次全量 resync（配置热重载、服务重启后必用） */
  restart(): void {
    this.generation++;
    this.abort?.abort();
    this.running = false;
    this.resyncOnConnect = true;
    this.start();
  }

  private async loop(): Promise<void> {
    const generation = this.generation;
    let delay = 500;
    let first = true;
    let failures = 0;

    while (!this.disposed && generation === this.generation) {
      const controller = new AbortController();
      this.abort = controller;
      let idle = false;
      let lastActivity = Date.now();
      let watchdog: NodeJS.Timeout | undefined;

      try {
        const client = await this.connection.ready();
        let connected = false;
        lastActivity = Date.now();
        watchdog = setInterval(() => {
          if (Date.now() - lastActivity > IDLE_TIMEOUT) {
            idle = true;
            controller.abort();
          }
        }, 10_000);

        for await (const event of client.event.subscribe({
          signal: controller.signal,
          onActivity: () => (lastActivity = Date.now()),
        })) {
          if (!connected) {
            connected = true;
            delay = 500;
            failures = 0;
            // The first connection needs no resync; a reconnect does
            // 首次连接不需要 resync；断线重连需要
            if (!first || this.resyncOnConnect) this.reconnectEmitter.fire();
            first = false;
            this.resyncOnConnect = false;
          }
          try {
            this.eventEmitter.fire(event as ServerEvent);
          } catch (error) {
            log.error(`event listener failed: ${errorMessage(error)}`);
          }
        }
        if (idle) throw new Error("event stream went idle");
        log.warn("event stream ended; reconnecting");
      } catch (error) {
        if (this.disposed || (controller.signal.aborted && !idle)) return;
        log.warn(`event stream error: ${errorMessage(error)}`);
      } finally {
        if (watchdog) clearInterval(watchdog);
      }

      if (this.disposed || generation !== this.generation) return;

      failures++;
      if (failures >= 2 && this.connection.state.status === "connected") {
        this.connection.markLost("Lost connection to the OpenCode server");
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 15_000);
      if (this.disposed || generation !== this.generation) return;

      // Connection already in error and not waiting on the user: reconnect automatically
      // 连接已经进入 error 且不是「需要用户操作」的情况，就自动重连
      if (this.connection.state.status === "error" && !this.connection.needsUserAction) {
        await this.connection.reconnect().catch(() => {});
      }
    }
  }

  dispose(): void {
    this.disposed = true;
    this.abort?.abort();
    this.eventEmitter.dispose();
    this.reconnectEmitter.dispose();
  }
}
