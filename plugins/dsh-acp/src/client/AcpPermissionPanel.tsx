/**
 * Composer-takeover permission panel for ACP `session/request_permission`.
 *
 * Preserves the agent's native option vocabulary (`allow_once`, `allow_always`,
 * `reject_once`, `reject_always`, etc.) without fabricating unsupported modes.
 */

import { useCallback, useEffect, useState } from "react";
import type { AcpPendingPermission, AcpPermissionOutcome } from "../shared.ts";

export class PendingAcpPermissionInteraction {
  constructor(
    readonly sessionId: string,
    readonly permission: AcpPendingPermission,
    readonly submit: (outcome: AcpPermissionOutcome) => Promise<void>,
  ) {}
}

export interface AcpPermissionPanelProps {
  readonly matched: PendingAcpPermissionInteraction;
}

export function AcpPermissionPanel({ matched }: AcpPermissionPanelProps) {
  const { permission, submit } = matched;
  const [submitting, setSubmitting] = useState(false);

  const choose = useCallback(
    async (outcome: AcpPermissionOutcome) => {
      if (submitting) return;
      setSubmitting(true);
      try {
        await submit(outcome);
      } finally {
        setSubmitting(false);
      }
    },
    [submit, submitting],
  );

  const primaryAllow =
    permission.options.find((opt) => opt.kind === "allow_once") ??
    permission.options.find((opt) => opt.kind.startsWith("allow"));
  const primaryReject =
    permission.options.find((opt) => opt.kind === "reject_once") ??
    permission.options.find((opt) => opt.kind.startsWith("reject"));

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        void choose(
          primaryReject !== undefined
            ? { outcome: "selected", optionId: primaryReject.optionId }
            : { outcome: "cancelled" },
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [choose, primaryReject]);

  const detail = permission.command ?? permission.path;

  return (
    <div className="dsh-acp-perm-card" role="dialog" aria-label={permission.title}>
      <div className="dsh-acp-perm-header">
        <span className="dsh-acp-perm-title">{permission.title}</span>
        {permission.kind !== undefined && (
          <span className="dsh-acp-perm-kind">{permission.kind}</span>
        )}
      </div>
      {detail !== undefined && <div className="dsh-acp-perm-detail">{detail}</div>}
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
        {permission.options.length === 0 && (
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
