/**
 * Permission request card (the PermissionPrompt of the upstream webview).
 *
 * When a sensitive operation is needed the server emits permission.asked; the front end shows action +
 * resources
 * and the three buttons map to decision = once / always / reject.
 */
/**
 * 权限请求卡片（对应上游 webview 的 PermissionPrompt）。
 *
 * 服务端在需要执行敏感操作时发 permission.asked，
 * 前端把 action + resources 展示出来，三个按钮分别对应
 * decision = once / always / reject。
 */
import type { PermissionRequest } from "../types";
import { replyPermission } from "../actions";

interface Props {
  requests: PermissionRequest[];
}

export function PermissionPrompt({ requests }: Props) {
  if (requests.length === 0) return null;
  return (
    <div className="permissions">
      {requests.map((request) => (
        <div key={request.id} className="permission">
          <div className="permission-head">
            <span className="codicon codicon-shield" />
            <span className="permission-title">{request.action || "Permission required"}</span>
          </div>
          {request.details ? <div className="permission-detail">{request.details}</div> : null}
          {request.resources?.length ? (
            <div className="permission-resources">
              {request.resources.slice(0, 6).map((resource) => (
                <code key={resource}>{resource}</code>
              ))}
              {request.resources.length > 6 ? <span className="permission-more">+{request.resources.length - 6} more</span> : null}
            </div>
          ) : null}
          <div className="permission-actions">
            <button type="button" className="button primary" onClick={() => void replyPermission(request.id, "once")}>
              Allow once
            </button>
            <button type="button" className="button" onClick={() => void replyPermission(request.id, "always")}>
              Always allow
            </button>
            <button type="button" className="button ghost" onClick={() => void replyPermission(request.id, "reject")}>
              Reject
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
