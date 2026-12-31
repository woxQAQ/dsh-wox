/**
 * Composer-takeover permission panel for ACP `session/request_permission`.
 *
 * Preserves the agent's native option vocabulary (`allow_once`, `allow_always`,
 * `reject_once`, `reject_always`, etc.) without fabricating unsupported modes.
 */

import { useCallback, useState } from "react";
import type { AcpPendingPermission, AcpPermissionOutcome } from "../shared.ts";

export class PendingAcpPermissionInteraction {
  readonly kind = "acp.permission";
  readonly key: string;
  constructor(
    readonly sessionId: string,
    readonly permission: AcpPendingPermission,
    readonly submit: (outcome: AcpPermissionOutcome) => Promise<void>,
  ) {
    this.key = JSON.stringify([this.kind, sessionId, permission.requestId]);
  }
}

export interface AcpPermissionPanelProps {
  readonly matched: PendingAcpPermissionInteraction;
}

export function dismissPermission(options: AcpPendingPermission["options"]): AcpPermissionOutcome {
  const once = options.find((opt) => opt.kind === "reject_once");
  return once ? { outcome: "selected", optionId: once.optionId } : { outcome: "cancelled" };
}

export function AcpPermissionPanel({ matched }: AcpPermissionPanelProps) {
  return <PermissionRequest key={matched.key} matched={matched} />;
}

function PermissionRequest({ matched }: AcpPermissionPanelProps) {
  const { permission, submit } = matched;
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  const choose = useCallback(
    async (outcome: AcpPermissionOutcome) => {
      if (submitting) return;
      setError("");
      setSubmitting(true);
      try {
        await submit(outcome);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        setSubmitting(false);
      }
    },
    [submit, submitting],
  );

  const primaryAllow = permission.options.find((opt) => opt.kind === "allow_once");

  const detail = permission.command ?? permission.path;

  return (
    <div
      className="dsh-acp-perm-card"
      role="dialog"
      aria-label={permission.title}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing)
          return;
        event.preventDefault();
        event.stopPropagation();
        void choose(dismissPermission(permission.options));
      }}
    >
      <div className="dsh-acp-perm-header">
        <span className="dsh-acp-perm-title">{permission.title}</span>
        {permission.kind !== undefined && (
          <span className="dsh-acp-perm-kind">{permission.kind}</span>
        )}
      </div>
      {detail !== undefined && <div className="dsh-acp-perm-detail">{detail}</div>}
      {error && (
        <div role="alert" className="dsh-acp-perm-detail">
          {error}
        </div>
      )}
      <div className="dsh-acp-perm-actions">
        {permission.options.map((opt) => {
          const isPrimary = primaryAllow?.optionId === opt.optionId;
          const isDanger = opt.kind.startsWith("reject");
          return (
            <button
              key={opt.optionId}
              type="button"
              className="dsh-acp-perm-btn"
              data-primary={isPrimary ? "true" : undefined}
              data-danger={isDanger ? "true" : undefined}
              disabled={submitting}
              onClick={() => {
                void choose({ outcome: "selected", optionId: opt.optionId });
              }}
            >
              {opt.name}
            </button>
          );
        })}
        {dismissPermission(permission.options).outcome === "cancelled" && (
          <button
            type="button"
            className="dsh-acp-perm-btn"
            data-danger="true"
            disabled={submitting}
            onClick={() => {
              void choose({ outcome: "cancelled" });
            }}
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
