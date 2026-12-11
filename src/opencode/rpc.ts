/**
 * RPC forwarding layer between the webview and the OpenCode server.
 *
 * Upstream 1.4.3 rules (see `rn` / `an` in analysis/raw/1.4.3/extension.pretty.js):
 * 1. the method name must be a dotted identifier such as `a.b.c`
 * 2. anything matching the deny list (`an`) fails immediately: server.pair/connect, debug.*, event.*,
 * experimental.persistentPty.(shutdown|handoff)
 * 3. the name must match one of the allowed patterns (`rn`), otherwise it is rejected
 * 4. resolve segment by segment over own properties and require a function at the end
 * (so prototype-chain methods cannot be hijacked)
 * 5. never route AsyncIterable results (event streams / log streams) through RPC
 * 6. for secret-bearing methods (model/provider/config/integration/credential/agent prefixes)
 * replace credential-like fields with `****`
 *
 * This project adds one thing: it injects `location: { directory }` automatically so the
 * front end never has to assemble the working directory itself (`message.*` needs no location).
 */
/**
 * Webview -> OpenCode 服务端的 RPC 转发层。
 *
 * 上游 1.4.3 的规则（见 analysis/raw/1.4.3/extension.pretty.js 里的 `rn` / `an`）：
 *   1. 方法名必须是 `a.b.c` 这种点分标识符
 *   2. 命中拒绝清单（`an`）直接报错：server.pair/connect、debug.*、event.*、
 *      experimental.persistentPty.(shutdown|handoff)
 *   3. 必须命中允许清单（`rn`）里某一条正则，否则一律拒绝
 *   4. 沿自有属性逐段解析，最终必须是函数（防止原型链上的方法被顺走）
 *   5. 返回值若是 AsyncIterable（事件流 / 日志流）不许走 RPC
 *   6. 含密方法（model/provider/config/integration/credential/agent 开头）的返回值
 *      要把密钥类字段替换成 `••••`
 *
 * 本项目额外做了一件事：自动注入 `location: { directory }`，
 * 这样前端不用每次自己拼工作目录（`message.*` 不需要 location）。
 */
import type { OpenCodeClient } from "@opencode/client";
import { currentSettings } from "../core/config";

/**
 * Methods the webview is allowed to call (whitelist).
 * This list mirrors upstream 1.4.3 item by item; any new method must be registered here too.
 */
/**
 * 允许从 webview 调用的方法（白名单）。
 * 这份清单与上游 1.4.3 逐条对齐，新增方法必须同时在这里登记。
 */
const ALLOWED: RegExp[] = [
  /^agent\.list$/,
  /^command\.list$/,
  /^config\.get$/,
  /^credential\.(list|activate|remove)$/,
  /^experimental\.mcp\.(add|connect|disconnect|remove)$/,
  /^experimental\.automation\.(list|create|pause|resume|run|delete)$/,
  /^experimental\.job\.(list|cancel)$/,
  // Added in 1.4.3: context usage and raw prompt inspection
  // 1.4.3 新增：上下文占用与原始 prompt 查看
  /^experimental\.session\.(export|import|stats|contextUsage|contextRaw)$/,
  /^experimental\.usage\.limits$/,
  /^file\.find$/,
  /^form\.list$/,
  /^integration\.list$/,
  /^integration\.connect\.key$/,
  /^integration\.command\.(connect|status|cancel)$/,
  /^integration\.oauth\.(connect|status|complete|cancel)$/,
  /^location\.(get|reload)$/,
  /^mcp\.(list|connect|disconnect|resource\.catalog)$/,
  /^message\.list$/,
  /^model\.(list|default)$/,
  /^permission\.list$/,
  /^permission\.reply$/,
  /^permission\.request\.list$/,
  /^permission\.saved\.(list|remove)$/,
  /^provider\.list$/,
  /^pty\.(list|remove|connect\.token|update)$/,
  /^session\.(list|active|get|create|remove|update|fork|prompt|shell|command|interrupt|background|compact|view|generate|switchAgent|switchModel)$/,
  /^session\.revert\.(stage|clear|commit)$/,
  /^session\.form\.(list|reply|cancel)$/,
  /^session\.inbox\.(list|cancel|update)$/,
  /^shell\.(list|remove|output)$/,
  /^skill\.list$/,
  /^worktree\.(list|create|remove)$/,
  /^vcs\.(get|status)$/,
];

/**
 * Explicitly denied methods.
 * Even when whitelisted these must never be reachable from the webview: pairing/connect, debug, persistent PTY
 * handoff, raw event streams.
 */
/**
 * 明确拒绝的方法。
 * 这些即使出现在白名单里也不许走 webview：配对/连接、调试、持久 PTY 交接、裸事件流。
 */
const DENIED: RegExp[] = [
  /^server\.(pair|connect)$/,
  /^debug\./,
  /^experimental\.persistentPty\.(shutdown|handoff)$/,
  /^event\./,
];

/** Field names to mask in responses (mixed casing accepted) */
/** 返回值里需要打码的字段名（大小写混写都收） */
const SECRET_KEYS = new Set([
  "apiKey",
  "apikey",
  "api_key",
  "password",
  "secret",
  "token",
  "accessToken",
  "refreshToken",
  "access",
  "refresh",
]);

/** Secret-bearing methods: only these namespaces get masked responses, so ordinary text is never damaged */
/** 含密方法：只有这些命名空间的返回值需要打码，避免误伤普通文本 */
const SECRET_BEARING = /^(model|provider|config|integration|credential|agent)\b/;

const MASK = "••••";

export interface RpcContext {
  client: OpenCodeClient;
  directory: string;
}

/** Method name check: `a` / `a.b` / `a.b.c`, every segment starts with a letter */
/** 方法名校验：`a` / `a.b` / `a.b.c`，每段以字母开头 */
export function assertAllowed(method: string): void {
  if (!/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)*$/.test(method)) throw new Error(`Invalid method: ${method}`);
  if (DENIED.some((pattern) => pattern.test(method))) throw new Error(`Method not allowed from webview: ${method}`);
  if (!ALLOWED.some((pattern) => pattern.test(method))) throw new Error(`Method not allowed from webview: ${method}`);
}

/**
 * Deep redaction: replace credential fields and header values with dots.
 * Only secret-bearing methods go through it; depth is capped at 12 so a pathological response cannot blow the
 * stack.
 */
/**
 * 深度脱敏：把密钥字段和 headers 的值替换成圆点。
 * 只对含密方法生效，depth 上限 12 防止异常深的响应把栈打爆。
 */
export function redact(value: unknown, enabled: boolean, depth = 0): unknown {
  if (!enabled || depth > 12 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => redact(item, enabled, depth + 1));

  const out: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEYS.has(key) && typeof raw === "string") {
      out[key] = raw ? MASK : raw;
      continue;
    }
    if (key === "headers" && raw && typeof raw === "object") {
      // Custom headers often carry Authorization, so wipe every value of that object
      // 自定义 header 里经常塞 Authorization，整个对象的值都抹掉
      out[key] = Object.fromEntries(Object.keys(raw as Record<string, unknown>).map((name) => [name, MASK]));
      continue;
    }
    out[key] = redact(raw, enabled, depth + 1);
  }
  return out;
}

/** Resolve along own properties; `this` stays bound to the immediate parent */
/** 沿自有属性逐段解析，`this` 绑定到直接父对象 */
function resolve(client: OpenCodeClient, method: string): { owner: unknown; fn: (...args: any[]) => any } {
  let owner: any = client;
  let current: any = client;
  for (const segment of method.split(".")) {
    if (current === null || typeof current !== "object" || !Object.prototype.hasOwnProperty.call(current, segment)) {
      throw new Error(`Unknown method: ${method}`);
    }
    owner = current;
    current = current[segment];
  }
  if (typeof current !== "function") throw new Error(`Unknown method: ${method}`);
  return { owner, fn: current };
}

/**
 * Turn a front-end call into an SDK call.
 * @param method e.g. "session.list" / "experimental.session.contextUsage"
 * @param args argument object from the front end (may be empty)
 */
/**
 * 把前端的调用转换成 SDK 调用。
 * @param method 形如 "session.list" / "experimental.session.contextUsage"
 * @param args   前端传来的参数对象（可为空）
 */
export async function callApi(ctx: RpcContext, method: string, args: unknown): Promise<unknown> {
  assertAllowed(method);
  const { owner, fn } = resolve(ctx.client, method);

  const payload: Record<string, any> = { ...(args && typeof args === "object" ? (args as Record<string, any>) : {}) };
  // message.* carries its own path information and needs no location
  // message.* 自己带路径信息，不需要 location
  if (!payload.location && !method.startsWith("message.")) payload.location = { directory: ctx.directory };

  const result = await fn.call(owner, payload);

  // Streaming APIs (events, logs) cannot be packed into a single RPC reply
  // 流式接口（事件、日志）不能塞进单次 RPC 回包
  if (result && typeof result === "object" && Symbol.asyncIterator in (result as object)) {
    throw new Error(`Streaming method not supported over RPC: ${method}`);
  }

  return redact(result, SECRET_BEARING.test(method));
}

/** Runtime capability flags the front end needs (for example whether persistent pty is supported) */
/** 前端需要的运行期能力标记（例如是否支持 persistent pty） */
export function capabilities(): string[] {
  const caps: string[] = ["chat", "sessions", "diff", "permissions", "mcp", "pty", "settings", "skills", "context"];
  if (currentSettings().autoApprove) caps.push("autoApprove");
  return caps;
}
