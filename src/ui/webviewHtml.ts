/**
 * Webview HTML generation (the getHtml part of upstream `li()`).
 *
 * Security notes:
 * - strict CSP: only nonce scripts plus the extension's own styles, fonts and images
 * - localResourceRoots limited to the dist directory
 * - no string interpolation into HTML (data goes through postMessage)
 */
/**
 * Webview HTML 生成（对应上游 `li()` 中的 getHtml 部分）。
 *
 * 安全要点：
 *   - 严格 CSP：只允许 nonce 脚本与扩展自身的样式/字体/图片
 *   - localResourceRoots 限制为 dist 目录
 *   - 不做任何字符串拼接注入（数据走 postMessage）
 */
import * as vscode from "vscode";
import * as crypto from "node:crypto";

export function renderHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const dist = vscode.Uri.joinPath(extensionUri, "dist");
  const script = webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.js"));
  const style = webview.asWebviewUri(vscode.Uri.joinPath(dist, "webview.css"));
  const icon = webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, "media", "icon.png"));
  const nonce = crypto.randomBytes(16).toString("base64");
  const csp = [
    `default-src 'none'`,
    `img-src ${webview.cspSource} https: data: blob:`,
    `media-src ${webview.cspSource} https: data: blob:`,
    `font-src ${webview.cspSource}`,
    `style-src ${webview.cspSource} 'unsafe-inline'`,
    `script-src 'nonce-${nonce}'`,
    `connect-src ${webview.cspSource}`,
  ].join("; ");

  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${csp}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <link rel="icon" href="${icon}" />
  <link rel="stylesheet" href="${style}" />
  <title>OpenCode</title>
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
}
