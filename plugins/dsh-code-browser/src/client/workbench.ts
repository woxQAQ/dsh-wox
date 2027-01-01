import type { Workbench, WorkbenchResource, WorkspaceRef } from "../../../_shared/workbench.ts";
import type { CodeBrowserStore, FileNavigation, OpenEditorTab } from "./state.ts";

function fileKey(root: string, path: string): string {
  return JSON.stringify([root, path]);
}

export function sameWorkspace(a: WorkspaceRef | null, b: WorkspaceRef | null) {
  return a?.id === b?.id && a?.path === b?.path;
}

/** The workbench owns tab membership. Only the current root retains loaded documents. */
export function bindFileTabs(
  store: CodeBrowserStore,
  workbench: Workbench,
  showPanel: () => void,
  render?: (pane: CodeBrowserStore, workspace: WorkspaceRef) => unknown,
) {
  const views = new Map<string, Pick<OpenEditorTab, "cursor" | "scrollTop">>();
  let workspace: WorkspaceRef | null = null;
  // The two-column workbench exposes a single, unnamed side pane.
  type PaneId = string | undefined;
  type Pane = { editor: CodeBrowserStore; selected: string | undefined };
  const panes = new Map<PaneId, Pane>();
  const owners = new Map<string, { id: PaneId; resource: WorkbenchResource }>();

  function remember(root: string, { path, cursor, scrollTop }: OpenEditorTab) {
    views.set(fileKey(root, path), { cursor, scrollTop });
  }

  function savedView(path: string) {
    if (!workspace) return {};
    const key = fileKey(workspace.path, path);
    const view = views.get(key);
    views.delete(key);
    const tab = workbench.getTabs().find((item) => item.kind === "file" && item.key === key);
    return { ...view, pinned: tab?.params.pinned === "1" };
  }

  const redirectSide: NonNullable<FileNavigation["redirect"]> = (path, range) => {
    const target = owners.get(path);
    if (!target || !workbench.openSide) return false;
    workbench.openSide(target.resource, target.id);
    const pane = panes.get(target.id);
    if (range && pane?.selected === target.resource.key) pane.editor.jumpToRange(path, range);
    return true;
  };

  function createPane(root: string, id: PaneId): Pane {
    const side = store.createPane(root);
    const pane: Pane = { editor: side, selected: undefined };
    side.setFileNavigation({
      scopedShortcuts: () => true,
      savedView,
      redirect(path, range) {
        if (panes.get(id) !== pane || !pane.selected) return true;
        const owner = owners.get(path);
        if (owner) return owner.id !== id && redirectSide(path, range);
        const key = fileKey(root, path);
        // Follow an existing main tab in place, without duplicating its document.
        if (!workbench.getTabs().some((t) => t.kind === "file" && t.key === key)) return false;
        const active = workbench.getActive()?.key === key;
        if (!active || range) {
          void store.openFile(path, {
            pinned: true,
            fromWorkbench: active,
            ...(range && { range }),
          });
        }
        return true;
      },
      opened(tab, previousPath) {
        if (panes.get(id) !== pane || !pane.selected) return;
        const key = fileKey(root, tab.path);
        if (key === pane.selected) return;
        const previous =
          previousPath &&
          workbench
            .getSideTabs?.(id)
            .find((t) => t.kind === "file" && t.key === fileKey(root, previousPath));
        if (previousPath && (!previous || previous.key !== pane.selected)) return;
        workbench.openSide?.(
          {
            kind: "file",
            key,
            title: tab.name,
            params: { root, path: tab.path, pinned: "1" },
          },
          id,
        );
        if (previous) workbench.close(previous);
      },
    });
    return pane;
  }

  function syncPanes() {
    if (!workspace || !render || !workbench.openSide) return;
    const root = workspace.path;
    owners.clear();
    const occupied = new Set<PaneId>();
    for (const id of workbench.getSideIds?.() ?? [undefined]) {
      for (const resource of workbench.getSideTabs?.(id) ?? []) {
        if (resource.kind !== "file" || resource.params.root !== root || !resource.params.path)
          continue;
        owners.set(resource.params.path, { id, resource });
        occupied.add(id);
      }
    }
    // Save all outgoing coordinates before restoring any incoming files. This
    // also handles swaps and moves from a later pane to an earlier one.
    for (const tab of store.getSnapshot().tabs) {
      if (!owners.has(tab.path)) continue;
      remember(root, tab);
      if (store.getSnapshot().activeTabPath === tab.path) store.cancelLocationNavigation();
      store.closeTab(tab.path);
    }
    for (const [id, { editor }] of panes) {
      for (const tab of editor.getSnapshot().tabs) {
        const owner = owners.get(tab.path);
        if (owner && owner.id === id) continue;
        remember(root, tab);
        editor.closeTab(tab.path);
      }
      if (!occupied.has(id)) {
        panes.delete(id);
        editor.dispose();
      }
    }
    for (const id of occupied) {
      const active = workbench.getSideActive?.(id);
      const path =
        active?.kind === "file" && active.params.root === root ? active.params.path : undefined;
      let pane = panes.get(id);
      if (pane?.selected && (pane.selected !== active?.key || !path)) {
        pane.editor.cancelLocationNavigation();
        pane.editor.closePicker();
        pane.selected = undefined;
      }
      if (!path || owners.get(path)?.resource.key !== active?.key) continue;
      if (!pane) {
        pane = createPane(root, id);
        panes.set(id, pane);
      }
      pane.selected = active?.key;
      const { editor } = pane;
      if (editor.getSnapshot().tabs.some((t) => t.path === path)) editor.selectTab(path);
      else void editor.openFile(path, { pinned: true, fromWorkbench: true });
    }
  }

  function publish(tab: OpenEditorTab, previousPath?: string, background = false) {
    if (!workspace) return;
    const root = workspace.path;
    const key = fileKey(root, tab.path);
    const existing = workbench.getTabs().find((item) => item.kind === "file" && item.key === key);
    if (existing && background) return;
    const pinned = tab.pinned || existing?.params.pinned === "1";
    if (pinned && !tab.pinned) store.pinTab(tab.path);
    const resource: WorkbenchResource = {
      kind: "file",
      key,
      title: tab.name,
      params: { root, path: tab.path, pinned: pinned ? "1" : "0" },
    };
    // A symlink may resolve after the user has switched to another view.
    const previous =
      previousPath &&
      workbench
        .getTabs()
        .find((item) => item.kind === "file" && item.key === fileKey(root, previousPath));
    if (previous) background = workbench.getActive()?.key !== previous.key;
    workbench.open(resource, { preview: !pinned, background });
    if (previous) workbench.close(previous);
  }

  function syncWorkspace() {
    const next = workbench.getWorkspace();
    if (sameWorkspace(next, workspace)) return syncPanes();
    if (workspace) {
      for (const tab of store.getSnapshot().tabs) remember(workspace.path, tab);
      for (const { editor } of panes.values()) {
        for (const tab of editor.getSnapshot().tabs) remember(workspace.path, tab);
        editor.dispose();
      }
      panes.clear();
      owners.clear();
    }
    workspace = next;
    if (!next) {
      store.setFileNavigation(undefined);
      return;
    }
    void store.setRoot(next.path, false);
    store.setFileNavigation({
      redirect: redirectSide,
      opened: publish,
      savedView,
      scopedShortcuts: () => !!workbench.getSideActive?.(),
    });
    syncPanes();
    // Transfer standalone tabs if the workbench was loaded after the explorer.
    for (const tab of store.getSnapshot().tabs) publish(tab, undefined, true);
  }

  syncWorkspace();
  const unsubscribe = workbench.subscribe(syncWorkspace);
  const unregister = workbench.registerProvider({
    kind: "file",
    ...(render &&
      workbench.openSide && {
        renderPane(resource: WorkbenchResource, _runtime: unknown, id?: string) {
          const pane = panes.get(id ?? owners.get(resource.params.path ?? "")?.id);
          return pane &&
            workspace &&
            pane.selected === resource.key &&
            resource.params.root === workspace.path
            ? render(pane.editor, workspace)
            : null;
        },
      }),
    activate({ params: { root, path, pinned } }) {
      syncWorkspace();
      if (!path || !workspace || root !== workspace.path) return;
      const tab = store.getSnapshot().tabs.find((entry) => entry.path === path);
      if (tab) {
        store.selectTab(path);
        if (pinned === "1" && !tab.pinned) store.pinTab(path);
      } else {
        void store.openFile(path, { pinned: pinned !== "0", fromWorkbench: true });
      }
      showPanel();
    },
    close({ key, params: { root, path } }) {
      views.delete(key);
      if (path && workspace?.path === root) {
        store.closeTab(path);
        for (const { editor } of panes.values()) editor.closeTab(path);
      }
    },
    pin({ params: { root, path } }) {
      if (path && workspace?.path === root) store.pinTab(path);
    },
  });
  return () => {
    unsubscribe();
    for (const { editor } of panes.values()) editor.dispose();
    panes.clear();
    owners.clear();
    unregister();
    store.setFileNavigation(undefined);
  };
}
