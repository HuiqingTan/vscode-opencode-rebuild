/**
 * Markdown rendering (the markdown plus code highlighting piece of the upstream webview).
 *
 * - marked parses, highlight.js colours code
 * - DOMPurify guards against XSS (model output is untrusted)
 * - links always go through the host openExternal, so the webview never navigates
 * - code blocks carry a copy button in the top right
 */
/**
 * Markdown 渲染（对应上游 webview 里的 markdown + 代码高亮组件）。
 *
 * - marked 负责解析，highlight.js 负责代码着色
 * - DOMPurify 兜底 XSS（模型输出不可信）
 * - 链接一律走宿主 openExternal，避免 webview 内导航
 * - 代码块右上角带复制按钮
 */
import { memo, useEffect, useMemo, useRef } from "react";
import { marked } from "marked";
import hljs from "highlight.js/lib/common";
import DOMPurify from "dompurify";
import { hostCall } from "../host";

const renderer = new marked.Renderer();

/**
 * Upstream regex deciding whether a piece of inline code is a file path (webview.pretty.js L28405 `GI`).
 * A match renders as a clickable file link, otherwise it stays plain inline code.
 */
/**
 * 上游用来判断「反引号里这段是不是文件路径」的正则（webview.pretty.js L28405 `GI`）。
 * 命中就渲染成可点的文件链接，否则保持普通行内代码。
 */
const PATH_RE =
  /^(?:[A-Za-z]:[\\/]|\.{0,2}\/|~\/)?[\w.@()[\] -]+(?:[\\/][\w.@()[\] -]+)*\.[A-Za-z0-9]{1,10}(?::(\d+)(?:[-:](\d+))?)?$|^(?:[A-Za-z]:[\\/]|\/)[^\s:*?"<>|]+(?::(\d+))?$/;

/**
 * Turn a link into a disk path (upstream `FI`):
 * `file:///C:/x/a.ts` -> `C:/x/a.ts`; `http:` / `mailto:` / `vscode:` and friends return null (opened
 * externally).
 */
/**
 * 把链接地址还原成磁盘路径（对应上游 `FI`）：
 * `file:///C:/x/a.ts` → `C:/x/a.ts`；`http:` / `mailto:` / `vscode:` 之类返回 null（交给外部打开）。
 */
function toLocalPath(href: string): string | null {
  const text = (href ?? "").trim();
  if (!text) return null;
  if (/^file:\/\//i.test(text)) {
    const raw = text.replace(/^file:\/\//i, "");
    try {
      return decodeURIComponent(raw).replace(/^\/([A-Za-z]:)/, "$1");
    } catch {
      return raw;
    }
  }
  // anything with a scheme is not a local file
  // 带协议的不是本地文件
  if (/^[a-z][a-z0-9+.-]*:/i.test(text)) return null;
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/**
 * Whether a piece of inline code counts as a file path.
 * Upstream tests `GI.test(t) && /[\\/.]/.test(t)`, but that also treats a slash command like `/hello` as an
 * absolute path. One rule is tightened here: a leading `/` with no further `/` or `.` (a bare `/command`) is
 * not a path.
 */
/**
 * 是否把这段行内代码当成文件路径。
 * 上游的判断是 `GI.test(t) && /[\\/.]/.test(t)`，但它会把 `/hello` 这种斜杠命令也认成绝对路径；
 * 这里收紧一条：`/` 开头且后面再没有 `/` 或 `.` 的（即纯 `/命令`）不算路径。
 */
function looksLikePath(content: string): boolean {
  if (content.length >= 260 || !/[\\/.]/.test(content) || !PATH_RE.test(content)) return false;
  if (/^\/(?!.*[./])/.test(content)) return false;
  return true;
}

/**
 * Inline code: when recognised as a path it carries data-path and the host openFile jumps to it (supports
 * `a.ts:12`)
 */
/** 行内代码：识别成路径时套上 data-path，点击由宿主 openFile 定位（支持 `a.ts:12`） */
renderer.codespan = ({ text }) => {
  const content = String(text ?? "");
  const html = escapeHtml(content);
  if (looksLikePath(content)) {
    return `<a class="file-link" data-path="${escapeHtml(content)}" title="${escapeHtml(content)}"><code>${html}</code></a>`;
  }
  return `<code>${html}</code>`;
};

// code blocks: language label plus copy button
// 代码块：带语言标签与复制按钮
renderer.code = ({ text, lang }) => {
  const language = (lang || "").trim().split(/\s+/)[0];
  let html = "";
  if (language && hljs.getLanguage(language)) {
    try {
      html = hljs.highlight(text, { language }).value;
    } catch {
      html = escapeHtml(text);
    }
  } else {
    html = escapeHtml(text);
  }
  return `<div class="code-block"><div class="code-head"><span>${escapeHtml(language || "text")}</span><button class="code-copy" type="button" title="Copy">Copy</button></div><pre><code class="hljs">${html}</code></pre></div>`;
};

// links: add noopener, mark them external, and give `file:` links a disk path tooltip
// 链接：加上 noopener，并标记为外部；`file:` 链接补上磁盘路径做 tooltip
renderer.link = ({ href, title, text }) => {
  const raw = href ?? "";
  const local = /^file:\/\//i.test(raw) ? toLocalPath(raw) : null;
  const tip = title || local || "";
  return `<a href="${escapeHtml(raw)}" data-href="${escapeHtml(raw)}"${tip ? ` title="${escapeHtml(tip)}"` : ""} rel="noopener noreferrer">${text}</a>`;
};

marked.setOptions({ gfm: true, breaks: true, renderer });

function escapeHtml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** `src/a.ts:12` / `C:/x/a.ts:12-14` -> let the host open it (upstream `iu`) */
/** `src/a.ts:12` / `C:/x/a.ts:12-14` → 交给宿主定位打开（对应上游 `iu`） */
function openAt(value: string): void {
  const match = /^(.*?)(?::(\d+)(?:[-:](\d+))?)?$/.exec(value);
  const file = (match?.[1] ?? value).trim();
  if (!file) return;
  const line = match?.[2] ? Number(match[2]) : undefined;
  void hostCall("openFile", line ? { path: file, line } : { path: file });
}

interface Props {
  text: string;
  className?: string;
}

export const Markdown = memo(function Markdown({ text, className }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => {
    if (!text) return "";
    try {
      const parsed = marked.parse(text, { async: false }) as string;
      return DOMPurify.sanitize(parsed, { ADD_ATTR: ["target", "data-href", "data-path"], USE_PROFILES: { html: true } });
    } catch {
      return `<p>${escapeHtml(text)}</p>`;
    }
  }, [text]);

  // event delegation: open links externally, open file paths, copy code
  // 事件委托：链接外开、文件路径打开、代码复制
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement;

      // 1) code block button
      // 1) 代码块按钮
      const copy = target.closest(".code-copy");
      if (copy) {
        const block = copy.closest(".code-block");
        const code = block?.querySelector("code")?.textContent ?? "";
        void navigator.clipboard.writeText(code);
        copy.textContent = "Copied";
        window.setTimeout(() => (copy.textContent = "Copy"), 1200);
        return;
      }

      // 2) file path inside inline code (may carry :line:column)
      // 2) 行内代码里的文件路径（可能带 :行:列）
      const pathEl = target.closest("[data-path]") as HTMLElement | null;
      const dataPath = pathEl?.getAttribute("data-path");
      if (dataPath) {
        event.preventDefault();
        openAt(dataPath);
        return;
      }

      // 3) ordinary links: http(s)/mailto go to the system browser, everything else opens as a local file
      // 3) 普通链接：http(s)/mailto 走系统浏览器，其余按本地文件打开
      const link = target.closest("a");
      if (!link) return;
      event.preventDefault();
      const href = link.getAttribute("data-href") ?? link.getAttribute("href") ?? "";
      if (/^(https?|mailto):/i.test(href)) {
        void hostCall("openExternal", { url: href });
        return;
      }
      const local = toLocalPath(href);
      if (local) openAt(local);
    };
    node.addEventListener("click", onClick);
    return () => node.removeEventListener("click", onClick);
  }, []);

  return <div ref={ref} className={`markdown ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: html }} />;
});
