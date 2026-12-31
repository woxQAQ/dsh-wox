/**
 * Capability-driven composer controls for ACP sessions.
 *
 * Registered into `conversation.input.right`. Renders nothing for ordinary DSH
 * sessions; for ACP sessions, displays the agent status badge and dynamic
 * `AcpOptionDescriptor` selectors (model, reasoning, mode, custom options).
 */

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { AcpOptionDescriptor } from "../shared.ts";
import type { AcpSessionClientStore } from "./store.ts";

export interface AcpComposerControlsProps {
  readonly store: AcpSessionClientStore;
  readonly useProjection?: (key: string) => unknown;
}

const ROLE_ORDER: Record<AcpOptionDescriptor["role"], number> = {
  mode: 0,
  model: 1,
  reasoning: 2,
  other: 3,
};

export function AcpComposerControls({ store, useProjection }: AcpComposerControlsProps) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const presetFromProjection = useProjection?.("agentPreset");
  const [busyId, setBusyId] = useState<string | null>(null);

  // Refresh ACP snapshot whenever the session switches preset (e.g. blank session switching into acp:*).
  useEffect(() => {
    void store.refresh();
  }, [store, presetFromProjection]);

  const onChange = useCallback(
    async (configId: string, value: string) => {
      setBusyId(configId);
      try {
        await store.setOption(configId, value);
      } finally {
        setBusyId((cur) => (cur === configId ? null : cur));
      }
    },
    [store],
  );

  if (!snapshot.isAcp) return null;

  const sortedOptions = [...snapshot.options]
    .filter((opt) => opt.options.length > 0)
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]);

  return (
    <div className="dsh-acp-controls" data-acp-composer-controls="true">
      <span
        className="dsh-acp-badge"
        title={snapshot.error ?? `${snapshot.agentName ?? snapshot.agentId ?? "ACP"} (ACP)`}
      >
        <span className="dsh-acp-dot" data-connected={snapshot.connected ? "true" : "false"} />
        <span>{snapshot.agentName ?? snapshot.agentId ?? "ACP"}</span>
      </span>
      {sortedOptions.map((opt) => (
        <select
          key={opt.id}
          className="dsh-acp-select"
          aria-label={opt.name}
          title={opt.name}
          value={opt.currentValue ?? opt.options[0]?.value ?? ""}
          disabled={busyId === opt.id}
          onChange={(event) => {
            void onChange(opt.id, event.target.value);
          }}
        >
          {opt.options.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.name}
            </option>
          ))}
        </select>
      ))}
    </div>
  );
}
