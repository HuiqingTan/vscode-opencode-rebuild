/** Lightweight toast list (the toast list of the upstream webview). */
/** 轻量 Toast（对应上游 webview 的 toast 列表）。 */
import { dismissToast } from "../store";
import type { Toast } from "../types";
import { classNames } from "../utils";

export function Toasts({ toasts }: { toasts: Toast[] }) {
  if (toasts.length === 0) return null;
  return (
    <div className="toasts">
      {toasts.map((toast) => (
        <div key={toast.id} className={classNames("toast", toast.kind)}>
          <span className={classNames("codicon", toast.kind === "error" ? "codicon-error" : toast.kind === "success" ? "codicon-pass" : "codicon-info")} />
          <span className="toast-text">{toast.text}</span>
          <button type="button" className="chip-close" onClick={() => dismissToast(toast.id)}>
            <span className="codicon codicon-close" />
          </button>
        </div>
      ))}
    </div>
  );
}
