import { useMemo, useSyncExternalStore } from "react";
import type { Context } from "@deepseek-ai/cordis";
import type { MainPanelId } from "@deepseek-ai/dsh-client-ui-layout/client";
import type { PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import type { Workbench } from "../../../../_shared/workbench.ts";
import { pathPartsOf, resolveWorkspacePath } from "../paths.ts";
import { sessionTransport, type ForgeChangesTabDeps } from "./ForgeChangesTab.tsx";
import { ForgeChangesView } from "./ForgeChangesView.tsx";

const PANEL = "dsh-diff-fast.local" as MainPanelId;
const SOURCE = { kind: "local" } as const;

/** Resolve the session once at launch. A later change of chat target must never redirect Git writes. */
export function registerWorkbenchDiff(ctx: Context, deps: ForgeChangesTabDeps): void {
  const workbench = ctx.get("workbench" as never) as Workbench | undefined;
  if (!workbench) return;
  const subscribe = (listener: () => void) => workbench.subscribe(listener);
  const active = () => workbench.getActive();
  const sideActive = () => workbench.getSideActive?.() ?? null;

  const LocalChanges = ({
    useSessions,
    paneKey,
  }: Pick<PropsRuntime<"main">, "useSessions"> & { paneKey?: string }) => {
    const selected = paneKey === undefined ? active : sideActive;
    const resource = useSyncExternalStore(subscribe, selected);
    const workspace = workbench.getWorkspace();
    const owner = resource?.params.sessionId as SessionId | undefined;
    const cwd = useSessions((state) => owner && state.byId[owner]?.cwd);
    const transport = useMemo(() => {
      if (
        !owner ||
        !workspace ||
        !resource ||
        resource.kind !== "diff" ||
        (paneKey !== undefined && resource.key !== paneKey) ||
        resource.params.workspaceId !== workspace.id ||
        cwd !== workspace.path
      )
        return null;
      return sessionTransport(deps, owner, (path, worktree) => {
        const current = workbench.getWorkspace();
        const tab = selected();
        if (
          current?.id !== workspace.id ||
          current.path !== workspace.path ||
          tab?.kind !== "diff" ||
          tab.key !== resource.key
        )
          return;
        const absolute = resolveWorkspacePath(worktree ?? cwd, path);
        workbench.open({
          kind: "file",
          key: JSON.stringify([workspace.path, absolute]),
          title: pathPartsOf(absolute).name,
          params: { root: workspace.path, path: absolute, pinned: "1" },
        });
      });
    }, [owner, cwd, workspace, resource, paneKey, selected]);
    if (!transport)
      return <div className="dsh-diff-status">{deps.translate("status.missing")}</div>;

    return (
      <ForgeChangesView
        key={owner}
        source={SOURCE}
        initialScope="uncommitted"
        transport={transport}
        storageKey={`dsh.diff-fast.viewed.v1.local.${owner}`}
        dataVariant="forge"
        getConfig={deps.getConfig}
        subscribeConfig={deps.subscribeConfig}
        translate={deps.translate}
      />
    );
  };

  ctx.effect(
    () =>
      ctx.slots.inject("main", () =>
        ctx.slots.register({ name: "main", key: PANEL }, LocalChanges),
      ),
    "dsh-diff-fast: main panel",
  );
  ctx.effect(
    () =>
      workbench.registerProvider({
        kind: "diff",
        renderPane: (resource, runtime) => (
          <LocalChanges
            key={resource.key}
            paneKey={resource.key}
            useSessions={(runtime as PropsRuntime<"shell.overlay">).useSessions}
          />
        ),
        activate: () => {
          ctx.layout.selectPanel(PANEL);
        },
      }),
    "dsh-diff-fast: workspace diff",
  );
  ctx.effect(
    () =>
      workbench.registerLauncher({
        id: PANEL,
        group: "tools",
        title: deps.translate("forge.localTitle"),
        create: (workspace) => {
          if (workspace.id !== workbench.getWorkspace()?.id) return;
          const sessionId = workbench.getTargetSessionId();
          if (!sessionId) throw new Error(deps.translate("forge.sessionRequired"));
          workbench.open({
            kind: "diff",
            key: JSON.stringify([workspace.id, sessionId, "local"]),
            title: deps.translate("forge.localTitle"),
            params: { workspaceId: workspace.id, sessionId },
          });
        },
      }),
    "dsh-diff-fast: local changes launcher",
  );
}
