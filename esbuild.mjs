// Build script: same shape as the upstream extension, esbuild emits two bundles
// dist/extension.js - extension host (Node, CJS, external: vscode)
// dist/webview.js - React front end for the sidebar / tabs (browser IIFE)
// dist/webview.css - front-end styles (produced from the CSS imported by the webview entry)
// 构建脚本：与上游插件一致，用 esbuild 打包出两个产物
//   dist/extension.js  —— 扩展宿主（Node，CJS，external: vscode）
//   dist/webview.js    —— 侧边栏/标签页里的 React 前端（浏览器 IIFE）
//   dist/webview.css   —— 前端样式（由 webview 入口 import 的 css 产出）
import * as esbuild from "esbuild";
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";

const production = process.argv.includes("--production");
const watch = process.argv.includes("--watch");

/** Extension host build config */
/** 扩展宿主构建配置 */
const hostConfig = {
  entryPoints: ["src/extension.ts"],
  bundle: true,
  outfile: "dist/extension.js",
  platform: "node",
  format: "cjs",
  target: "node20",
  sourcemap: production ? false : "linked",
  minify: production,
  // vscode is injected by the host and must stay external
  // vscode 由宿主注入，不能打包
  external: ["vscode"],
  logLevel: "info",
};

/** Webview build config */
/** Webview 构建配置 */
const webviewConfig = {
  entryPoints: ["webview/src/main.tsx"],
  bundle: true,
  outfile: "dist/webview.js",
  platform: "browser",
  format: "iife",
  target: "es2022",
  jsx: "automatic",
  sourcemap: production ? false : "linked",
  minify: production,
  loader: { ".ttf": "file", ".woff": "file", ".woff2": "file", ".svg": "file" },
  assetNames: "[name]-[hash]",
  logLevel: "info",
};

async function copyStatic() {
  await mkdir("dist", { recursive: true });
  // codicon font (used in the webview as <i class="codicon codicon-xxx">)
  // codicon 字体（webview 里用 <i class="codicon codicon-xxx">）
  const font = "node_modules/@vscode/codicons/dist/codicon.ttf";
  if (existsSync(font)) await copyFile(font, "dist/codicon.ttf");
  // If esbuild emits a hashed font file, mirror it to a fixed name so the CSS can reference it
  // 若 esbuild 生成了带 hash 的字体，则同步成固定名，方便 CSS 引用
  const css = await readFile("dist/webview.css", "utf8").catch(() => "");
  if (css.includes('url("./codicon')) {
    // esbuild already rewrites the URL inline, leave it untouched
    // esbuild 已内联改写，保持原样即可
  }
}

async function run() {
  if (watch) {
    const ctxHost = await esbuild.context(hostConfig);
    const ctxWeb = await esbuild.context(webviewConfig);
    await Promise.all([ctxHost.watch(), ctxWeb.watch()]);
    console.log("[watch] 监听中，修改源码会自动重新构建…");
    return;
  }
  await Promise.all([esbuild.build(hostConfig), esbuild.build(webviewConfig)]);
  await copyStatic();
  console.log("[build] 完成：dist/extension.js + dist/webview.js + dist/webview.css");
}

run().catch((error) => {
  console.error(error);
  process.exit(1);
});
