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
import { ACP_TOOL_NAME } from "../shared.ts";
import { AcpComposerControls } from "./AcpComposerControls.tsx";
import { AcpPermissionPanel, PendingAcpPermissionInteraction } from "./AcpPermissionPanel.tsx";
import { AcpSessionClientStore, type AcpClientTransport } from "./store.ts";
import { AcpToolView } from "./AcpToolView.tsx";
import { connectWorkbench } from "./workbench.ts";

export const name = "acp";
export const inject = ["connection", "slots", "uiSession"];

export function apply(ctx: ClientContext): void {
  const connection = ctx.get("connection") as
    | { fetch?: (input: string, init?: RequestInit) => Promise<Response> }
    | undefined;
  const transport: AcpClientTransport = {
    fetch: (input, init) =>
      typeof connection?.fetch === "function"
        ? connection.fetch(input, init)
        : globalThis.fetch(input, init),
  };

  const stores = new Map<string, AcpSessionClientStore>();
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

  const getStore = (sessionId: string): AcpSessionClientStore => {
    let store = stores.get(sessionId);
    if (store === undefined) {
      store = new AcpSessionClientStore(sessionId, transport);
      store.subscribe(() => syncPermissionInteraction(store!));
      stores.set(sessionId, store);
    }
    return store;
  };

  const slots = ctx.get("slots") as {
    inject(name: string, factory: () => () => void): () => void;
    register(meta: Record<string, unknown>, component: unknown): () => void;
  };

  ctx.effect(() => () => {
    for (const entry of pendingRemovers.values()) entry.remove();
    pendingRemovers.clear();
    for (const store of stores.values()) store.dispose();
    stores.clear();
  });

  ctx.effect(
    () =>
      slots.inject("conversation.input.right", () =>
        slots.register(
          {
            name: "conversation.input.right",
            id: "dsh-acp-controls",
            order: 50,
            inject: (sessionId: string) => ({ store: getStore(sessionId) }),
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
