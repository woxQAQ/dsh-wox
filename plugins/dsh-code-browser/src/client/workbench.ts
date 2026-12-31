import type { Workbench, WorkbenchResource, WorkspaceRef } from "../../../_shared/workbench.ts";
import type { CodeBrowserStore, OpenEditorTab } from "./state.ts";

function fileKey(root: string, path: string): string {
  return JSON.stringify([root, path]);
}

/** The workbench owns tab membership. Only the current root retains loaded documents. */
export function bindFileTabs(store: CodeBrowserStore, workbench: Workbench, showPanel: () => void) {
  const views = new Map<string, Pick<OpenEditorTab, "cursor" | "scrollTop">>();
  let workspace: WorkspaceRef | null = null;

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
    if (next?.id === workspace?.id && next?.path === workspace?.path) return;
    if (workspace) {
      for (const { path, cursor, scrollTop } of store.getSnapshot().tabs) {
        views.set(fileKey(workspace.path, path), { cursor, scrollTop });
      }
    }
    workspace = next;
    if (!next) {
      store.setFileNavigation(undefined);
      return;
    }
    void store.setRoot(next.path, false);
    store.setFileNavigation({
      opened: publish,
      savedView(path) {
        const key = fileKey(next.path, path);
        const view = views.get(key);
        views.delete(key);
        const tab = workbench.getTabs().find((item) => item.kind === "file" && item.key === key);
        return { ...view, pinned: tab?.params.pinned === "1" };
      },
    });
    // Transfer standalone tabs if the workbench was loaded after the explorer.
    for (const tab of store.getSnapshot().tabs) publish(tab, undefined, true);
  }

  syncWorkspace();
  const unsubscribe = workbench.subscribe(syncWorkspace);
  const unregister = workbench.registerProvider({
    kind: "file",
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
      if (path && workspace?.path === root) store.closeTab(path);
    },
    pin({ params: { root, path } }) {
      if (path && workspace?.path === root) store.pinTab(path);
    },
  });
  return () => {
    unsubscribe();
    unregister();
    store.setFileNavigation(undefined);
  };
}
