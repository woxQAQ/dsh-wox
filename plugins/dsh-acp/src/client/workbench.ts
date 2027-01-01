import type { Context } from "@deepseek-ai/cordis";
import type { Workbench, WorkspaceRef } from "../../../_shared/workbench.ts";
import {
  ACP_AGENTS_PATH,
  ACP_CREATE_PATH,
  acpAgentIdFromPreset,
  type AcpAgentSummary,
} from "../shared.ts";
import type { AcpClientTransport } from "./store.ts";

interface SessionCatalog {
  refresh(): Promise<void>;
  list: {
    getSnapshot(): {
      byId: Record<
        string,
        {
          projectionValues?: { acpRuntime?: string | null; agentPreset?: string | null };
        }
      >;
    };
  };
}

/** Optional extension. An absent workbench leaves the legacy entry points intact. */
export function connectWorkbench(ctx: Context, transport: AcpClientTransport): () => void {
  const workbench = ctx.get("workbench") as Workbench;
  const sessions = ctx.get("sessions") as unknown as SessionCatalog;
  const navigation = ctx.get("uiWorkspace") as { openSession(id: string): void };
  const lifetime = new AbortController();
  const { signal } = lifetime;
  const entries = new Map<string, { name: string; dispose(): void }>();
  const launched = new Map<string, string>();

  const removeLabel = workbench.registerSessionLabel((id) => {
    const values = sessions.list.getSnapshot().byId[id]?.projectionValues;
    const agent =
      values?.acpRuntime ?? launched.get(id) ?? acpAgentIdFromPreset(values?.agentPreset);
    return agent ? (entries.get(agent)?.name ?? agent) : undefined;
  });

  async function launch(agentId: string, workspace: WorkspaceRef) {
    const { id, path, projectPath } = workspace;
    const current = () => {
      const active = workbench.getWorkspace();
      return !signal.aborted && active?.id === id && active.path === path;
    };
    if (!current()) return;
    // DSH attaches sessions by registered workspace ID. Sending the project ID
    // for another checkout would silently start the agent in the project root.
    if (!workbench.resolveWorkspaceId && projectPath !== undefined && path !== projectPath) {
      throw new Error("This workbench cannot register the selected worktree");
    }
    const workspaceId = workbench.resolveWorkspaceId
      ? await workbench.resolveWorkspaceId(workspace)
      : id;
    if (!current()) return;
    if (!workspaceId?.trim()) throw new Error("The selected worktree is not registered");
    const response = await transport.fetch(ACP_CREATE_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ agentId, workspaceId }),
      signal,
    });
    const result = (await response.json()) as { sessionId?: string; error?: string };
    if (!response.ok || !result.sessionId)
      throw new Error(result.error ?? `ACP ${response.status}`);
    if (signal.aborted) return;
    launched.set(result.sessionId, agentId);
    await sessions.refresh();
    if (current()) {
      navigation.openSession(result.sessionId);
    }
  }

  let generation = 0;
  async function refresh() {
    const current = ++generation;
    const response = await transport.fetch(ACP_AGENTS_PATH, { signal });
    if (!response.ok) throw new Error(`ACP ${response.status}`);
    const { agents } = (await response.json()) as { agents: AcpAgentSummary[] };
    if (signal.aborted || current !== generation) return;
    for (const [id, entry] of entries) {
      if (agents.some((agent) => agent.id === id && agent.name === entry.name)) continue;
      entry.dispose();
      entries.delete(id);
    }
    for (const { id, name } of agents) {
      if (entries.has(id)) continue;
      const dispose = workbench.registerLauncher({
        id: `acp:${id}`,
        title: name,
        group: "agents",
        create: (workspace) => launch(id, workspace),
      });
      entries.set(id, { name, dispose });
    }
  }
  const reload = () =>
    void refresh().catch((error) => {
      if (!signal.aborted) console.warn("ACP launcher refresh failed", error);
    });
  reload();
  globalThis.addEventListener?.("focus", reload);
  return () => {
    lifetime.abort();
    globalThis.removeEventListener?.("focus", reload);
    removeLabel();
    for (const entry of entries.values()) entry.dispose();
    entries.clear();
  };
}
