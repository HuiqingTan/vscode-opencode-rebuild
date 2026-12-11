/**
 * Webview entry point (the main entry of the upstream webview).
 * It only does three things: mount React, import styles and the icon font, report ready.
 */
/**
 * Webview 入口（对应上游 webview 的 main 入口）。
 * 只做三件事：挂载 React、引入样式与图标字体、上报 ready。
 */
import { createRoot } from "react-dom/client";
import { App } from "./components/App";
import "@vscode/codicons/dist/codicon.css";
import "./styles.css";

const container = document.getElementById("root");
if (container) {
  createRoot(container).render(<App />);
}
