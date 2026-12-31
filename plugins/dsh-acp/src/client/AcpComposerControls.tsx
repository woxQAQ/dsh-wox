/**
 * Capability-driven composer controls for ACP sessions.
 *
 * Registered into `conversation.input.right`. Renders nothing for ordinary DSH
 * sessions; for ACP sessions, displays the agent status badge and dynamic
 * `AcpOptionDescriptor` selectors (model, reasoning, mode, custom options).
 */

import { useCallback, useState, useSyncExternalStore } from "react";
import type { AcpOptionDescriptor } from "../shared.ts";
import type { AcpSessionClientStore } from "./store.ts";

export interface AcpComposerControlsProps {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getStore: () => AcpSessionClientStore | undefined;
}

const ROLE_ORDER: Record<AcpOptionDescriptor["role"], number> = {
  mode: 0,
  model: 1,
  reasoning: 2,
  other: 3,
};

export function AcpComposerControls({ subscribe, getStore }: AcpComposerControlsProps) {
  const store = useSyncExternalStore(subscribe, getStore, getStore);
  if (!store) return null;
  return <AgentControls key={JSON.stringify([store.sessionId, store.agentId])} store={store} />;
}

function AgentControls({ store }: { store: AcpSessionClientStore }) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  const onChange = useCallback(
    async (configId: string, value: string) => {
      setBusyId(configId);
      setError("");
      try {
        await store.setOption(configId, value);
      } catch (reason) {
        setError(reason instanceof Error ? reason.message : String(reason));
      } finally {
        setBusyId((cur) => (cur === configId ? null : cur));
      }
    },
    [store],
  );

  const sortedOptions = [...snapshot.options]
    .filter((opt) => opt.options.length > 0)
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role]);

  return (
    <div className="dsh-acp-controls" data-acp-composer-controls="true">
      <span
        className="dsh-acp-badge"
        title={error || snapshot.error || `${snapshot.agentName ?? store.agentId} (ACP)`}
      >
        <span className="dsh-acp-dot" data-connected={snapshot.connected ? "true" : "false"} />
        <span>{snapshot.agentName ?? store.agentId}</span>
      </span>
      {(error || snapshot.error) && (
        <details className="dsh-acp-error">
          <summary>
            <span role="alert">{error || snapshot.error}</span>
          </summary>
          <span>{error || snapshot.error}</span>
        </details>
      )}
      {sortedOptions.map((opt) => (
        <select
          key={opt.id}
          className="dsh-acp-select"
          aria-label={opt.name}
          title={opt.name}
          value={opt.currentValue ?? opt.options[0]?.value ?? ""}
          disabled={busyId !== null}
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
