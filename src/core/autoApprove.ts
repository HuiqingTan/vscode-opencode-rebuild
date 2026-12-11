/**
 * Session-scoped auto approve (upstream `he` class).
 *
 * Two levels of control:
 * - global switch opencode.autoApprove (a setting)
 * - per-session temporary switch (in-memory Set, toggled by /auto and friends)
 * Only ask-type permission requests (permission.asked) are auto approved, and only for sessions owned by this
 * extension.
 */
/**
 * 会话级自动批准（对应上游 `he` 类）。
 *
 * 两档控制：
 *   - 全局开关 opencode.autoApprove（配置项）
 *   - 单个会话的临时开关（内存里的 Set，供 /auto 之类的前端按钮切换）
 * 只有「问询类」权限请求（permission.asked）会被自动放行，且只对属于本扩展的会话生效。
 */
import { log } from "./logger";

export class AutoApproveRegistry {
  private readonly enabled = new Set<string>();

  isOn(sessionID: string): boolean {
    return this.enabled.has(sessionID);
  }

  set(sessionID: string, on: boolean): void {
    if (on) this.enabled.add(sessionID);
    else this.enabled.delete(sessionID);
    log.info(`auto-approve ${on ? "enabled" : "disabled"} for ${sessionID}`);
  }

  clear(): void {
    this.enabled.clear();
  }
}
