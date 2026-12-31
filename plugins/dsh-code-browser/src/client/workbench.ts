import type { Workbench, WorkbenchResource, WorkspaceRef } from "../../../_shared/workbench.ts";
import type { CodeBrowserStore, OpenEditorTab } from "./state.ts";

function fileKey(root: string, path: string): string {
  return JSON.stringify([root, path]);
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
  let pane: CodeBrowserStore | undefined;
  let selected: string | undefined;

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

  function createPane(root: string) {
    const side = store.createPane(root);
    side.setFileNavigation({
      scopedShortcuts: () => true,
      savedView,
      redirect(path, range) {
        if (side !== pane || !selected) return true;
        const key = fileKey(root, path);
        if (workbench.getSideTabs?.().some((t) => t.kind === "file" && t.key === key)) return false;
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
        if (side !== pane || !selected) return;
        const key = fileKey(root, tab.path);
        if (key === selected) return;
        const previous =
          previousPath &&
          workbench
            .getSideTabs?.()
            .find((t) => t.kind === "file" && t.key === fileKey(root, previousPath));
        if (previousPath && (!previous || previous.key !== selected)) return;
        workbench.openSide?.({
          kind: "file",
          key,
          title: tab.name,
          params: { root, path: tab.path, pinned: "1" },
        });
        if (previous) workbench.close(previous);
      },
    });
    return side;
  }

  function syncPane() {
    if (!workspace || !render || !workbench.openSide) return;
    const root = workspace.path;
    const files = new Set(
      workbench
        .getSideTabs?.()
        .filter((t) => t.kind === "file" && t.params.root === root)
        .map((t) => t.params.path),
    );
    // Transfer only view coordinates. Pending reads still belong to the old editor.
    for (const tab of store.getSnapshot().tabs) {
      if (!files.has(tab.path)) continue;
      remember(root, tab);
      if (store.getSnapshot().activeTabPath === tab.path) store.cancelLocationNavigation();
      store.closeTab(tab.path);
    }
    for (const tab of pane?.getSnapshot().tabs ?? []) {
      if (files.has(tab.path)) continue;
      remember(root, tab);
      pane?.closeTab(tab.path);
    }
    const active = workbench.getSideActive?.();
    const path =
      active?.kind === "file" && active.params.root === root ? active.params.path : undefined;
    if (selected && (selected !== active?.key || !path)) {
      pane?.cancelLocationNavigation();
      pane?.closePicker();
    }
    selected = path ? active?.key : undefined;
    if (!files.size) {
      pane?.dispose();
      pane = undefined;
    }
    if (!path || !files.has(path)) return;
    pane ??= createPane(root);
    if (pane.getSnapshot().tabs.some((t) => t.path === path)) pane.selectTab(path);
    else void pane.openFile(path, { pinned: true, fromWorkbench: true });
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
    if (next?.id === workspace?.id && next?.path === workspace?.path) return syncPane();
    if (workspace) {
      for (const tab of store.getSnapshot().tabs) remember(workspace.path, tab);
      for (const tab of pane?.getSnapshot().tabs ?? []) remember(workspace.path, tab);
      pane?.dispose();
      pane = undefined;
      selected = undefined;
    }
    workspace = next;
    if (!next) {
      store.setFileNavigation(undefined);
      return;
    }
    void store.setRoot(next.path, false);
    store.setFileNavigation({
      redirect(path, range) {
        const target = workbench
          .getSideTabs?.()
          .find((t) => t.kind === "file" && t.params.path === path);
        if (!target || !workbench.openSide || !render) return false;
        workbench.openSide(target);
        if (range) pane?.jumpToRange(path, range);
        return true;
      },
      opened: publish,
      savedView,
      scopedShortcuts: () => !!workbench.getSideActive?.(),
    });
    syncPane();
    // Transfer standalone tabs if the workbench was loaded after the explorer.
    for (const tab of store.getSnapshot().tabs) publish(tab, undefined, true);
  }

  syncWorkspace();
  const unsubscribe = workbench.subscribe(syncWorkspace);
  const unregister = workbench.registerProvider({
    kind: "file",
    ...(render &&
      workbench.openSide && {
        renderPane(resource: WorkbenchResource) {
          return pane &&
            workspace &&
            selected === resource.key &&
            resource.params.root === workspace.path
            ? render(pane, workspace)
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
        pane?.closeTab(path);
      }
    },
    pin({ params: { root, path } }) {
      if (path && workspace?.path === root) store.pinTab(path);
    },
  });
  return () => {
    unsubscribe();
    pane?.dispose();
    unregister();
    store.setFileNavigation(undefined);
  };
}
