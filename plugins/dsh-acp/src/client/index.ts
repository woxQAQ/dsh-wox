/**
 * Browser half of `dsh-acp`:
 * - Mounts `AcpComposerControls` into `conversation.input.right` so ACP sessions
 *   present dynamic `configOptions` (model, reasoning, mode, etc.) while
 *   ordinary DSH sessions remain untouched.
 * - Bridges pending ACP `session/request_permission` prompts into DSH's native
 *   `uiSession.registerPendingInteraction` + `conversation.composer` takeover.
 * - Registers `AcpToolView` into `tool.call.toolview` (`key: 'acp_tool'`).
 */

import type { Context as ClientContext } from "@deepseek-ai/cordis";
import { ACP_TOOL_NAME, acpAgentIdFromPreset } from "../shared.ts";
import { AcpComposerControls } from "./AcpComposerControls.tsx";
import { AcpPermissionPanel, PendingAcpPermissionInteraction } from "./AcpPermissionPanel.tsx";
import { AcpSessionClientStore, type AcpClientTransport } from "./store.ts";
import { AcpToolView } from "./AcpToolView.tsx";
import { connectWorkbench } from "./workbench.ts";

export const name = "acp";
export const inject = ["slots", "uiSession", "sessions"];

interface SessionList {
  getSnapshot(): {
    byId: Record<
      string,
      {
        running: boolean;
        retainedBy: { mainView?: number; workbenchPane?: number };
        projectionValues?: { acpRuntime?: string | null; agentPreset?: string | null };
      }
    >;
  };
  subscribe(listener: () => void): () => void;
}

export function apply(ctx: ClientContext): void {
  // These are same-origin HTTP routes, not ConnectionHandle RPC endpoints.
  const transport: AcpClientTransport = {
    fetch: (input, init) => globalThis.fetch(input.replace(/^\//, ""), init),
  };

  // This project also compiles the Host, where `sessions` means SessionStore.
  const { list } = ctx.get("sessions") as unknown as { list: SessionList };
  const stores = new Map<string, { agent: string; store: AcpSessionClientStore }>();
  const listeners = new Set<() => void>();
  ctx.inject(["workbench", "uiWorkspace", "sessions"], (child) => {
    child.effect(() => connectWorkbench(child, transport), "dsh-acp: workbench launchers");
  });
  const pendingRemovers = new Map<string, { requestId: string; remove: () => void }>();

  const uiSession = ctx.get("uiSession") as
    | {
        registerPendingInteraction?: <T>(
          priority: () => number,
        ) => (interaction: T, onDelegate: () => Promise<void>) => () => void;
      }
    | undefined;
  const publishPending = uiSession?.registerPendingInteraction?.<PendingAcpPermissionInteraction>(
    () => 1,
  );

  const syncPermissionInteraction = (store: AcpSessionClientStore): void => {
    if (publishPending === undefined) return;
    const snap = store.getSnapshot();
    const first = snap.pendingPermissions[0];
    const current = pendingRemovers.get(store.sessionId);

    if (first === undefined) {
      if (current !== undefined) {
        pendingRemovers.delete(store.sessionId);
        current.remove();
      }
      return;
    }
    if (current !== undefined && current.requestId === first.requestId) return;
    if (current !== undefined) {
      pendingRemovers.delete(store.sessionId);
      current.remove();
    }
    const interaction = new PendingAcpPermissionInteraction(store.sessionId, first, (outcome) =>
      store.answerPermission(first.requestId, outcome),
    );
    const remove = publishPending(interaction, async () => {
      await store
        .answerPermission(first.requestId, { outcome: "cancelled" })
        .catch(() => undefined);
    });
    pendingRemovers.set(store.sessionId, { requestId: first.requestId, remove });
  };

  // The composer can unmount while a permission request takes over, or while
  // another tab is focused. Keep running ACP sessions observable independently.
  const reconcile = () => {
    const desired = new Map<string, string>();
    for (const [id, row] of Object.entries(list.getSnapshot().byId)) {
      if (!row.running && !row.retainedBy.mainView && !row.retainedBy.workbenchPane) continue;
      const values = row.projectionValues;
      const agent = values?.acpRuntime ?? acpAgentIdFromPreset(values?.agentPreset);
      if (agent) desired.set(id, agent);
    }
    let changed = false;
    for (const [id, entry] of stores) {
      if (desired.get(id) === entry.agent) continue;
      stores.delete(id);
      entry.store.dispose();
      const previous = pendingRemovers.get(id);
      pendingRemovers.delete(id);
      previous?.remove();
      changed = true;
    }
    for (const [id, agent] of desired) {
      if (stores.has(id)) continue;
      const store = new AcpSessionClientStore(id, transport, agent);
      stores.set(id, { agent, store });
      store.subscribe(() => syncPermissionInteraction(store));
      changed = true;
    }
    if (changed) for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  const slots = ctx.get("slots") as {
    inject(name: string, factory: () => () => void): () => void;
    register(meta: Record<string, unknown>, component: unknown): () => void;
  };

  ctx.effect(() => {
    const unsubscribe = list.subscribe(reconcile);
    reconcile();
    return () => {
      unsubscribe();
      listeners.clear();
      for (const entry of pendingRemovers.values()) entry.remove();
      pendingRemovers.clear();
      for (const { store } of stores.values()) store.dispose();
      stores.clear();
    };
  }, "dsh-acp: follow active and running ACP sessions");

  ctx.effect(
    () =>
      slots.inject("conversation.input.right", () =>
        slots.register(
          {
            name: "conversation.input.right",
            id: "dsh-acp-controls",
            order: 50,
            inject: (sessionId: string) => ({
              subscribe,
              getStore: () => stores.get(sessionId)?.store,
            }),
          },
          AcpComposerControls,
        ),
      ),
    "dsh-acp: composer controls",
  );

  ctx.effect(
    () =>
      slots.inject("conversation.composer", () =>
        slots.register(
          {
            name: "conversation.composer",
            priority: 2,
            select: ({ pendingInteraction }: { pendingInteraction?: unknown }) =>
              pendingInteraction instanceof PendingAcpPermissionInteraction
                ? pendingInteraction
                : null,
          },
          AcpPermissionPanel,
        ),
      ),
    "dsh-acp: permission composer takeover",
  );

  ctx.effect(
    () =>
      slots.inject("tool.call.toolview", () =>
        slots.register(
          {
            name: "tool.call.toolview",
            key: ACP_TOOL_NAME,
          },
          AcpToolView,
        ),
      ),
    "dsh-acp: tool view",
  );
}
