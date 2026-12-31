import { expect, it, mock } from "bun:test";
import type { TabProvider, Workbench, WorkbenchResource } from "../../_shared/workbench.ts";
import { CodeBrowserStore } from "../src/client/state.ts";
import { bindFileTabs } from "../src/client/workbench.ts";

function setup() {
  let root = "/a";
  let listener: (() => void) | undefined;
  let provider: TabProvider | undefined;
  let active: WorkbenchResource | null = null;
  const resources = new Map<string, WorkbenchResource>();
  const show = mock(() => {});
  const requests: string[] = [];
  const store = new CodeBrowserStore({
    initialRoot: null,
    doFetch: async (input) => {
      const params = new URL(input, "http://localhost").searchParams;
      const path = params.get("path")!;
      requests.push(path);
      return Response.json({ path, kind: "binary", name: path.split("/").pop() });
    },
  });
  const workbench: Workbench = {
    getWorkspace: () => ({ id: root, path: root }),
    getTabs: () => [...resources.values()].filter((item) => item.params.root === root),
    getActive: () => active,
    subscribe(callback) {
      listener = callback;
      return () => {
        listener = undefined;
      };
    },
    registerProvider(item) {
      provider = item;
      return () => {
        provider = undefined;
      };
    },
    registerLauncher: () => () => {},
    registerSessionLabel: () => () => {},
    open(item, options) {
      if (options?.preview) {
        for (const prev of workbench.getTabs()) {
          if (prev.key !== item.key && prev.params.pinned === "0") workbench.close(prev);
        }
      }
      resources.set(item.key, item);
      if (options?.background) return;
      active = item;
      void provider?.activate(item);
    },
    close(item) {
      resources.delete(item.key);
      provider?.close?.(item);
    },
  };
  const detach = bindFileTabs(store, workbench, show);
  return {
    store,
    workbench,
    show,
    requests,
    detach,
    switchRoot(path: string) {
      root = path;
      listener?.();
    },
    pin(item: WorkbenchResource) {
      item.params.pinned = "1";
      provider?.pin?.(item);
    },
  };
}

it("reopens a selected file from a session, pins previews, and shares tab close", async () => {
  const { store, workbench, show, pin, requests } = setup();
  await store.openFile("/a/first");
  await store.openFile("/a/second");
  expect(workbench.getTabs().map((item) => item.title)).toEqual(["second"]);
  const second = workbench.getTabs()[0]!;
  pin(second);
  await store.openFile("/a/third");
  expect(workbench.getTabs()).toHaveLength(2);
  workbench.open(second);
  expect(store.getSnapshot().activeTabPath).toBe("/a/second");
  await store.openFile("/a/second");
  expect(show).toHaveBeenCalledTimes(5);
  expect(requests).toEqual(["/a/first", "/a/second", "/a/third"]);
  workbench.close(second);
  expect(store.getSnapshot().tabs.map((tab) => tab.path)).toEqual(["/a/third"]);
});

it("loads workspace files lazily and restores cursor and scroll without leaking the old document", async () => {
  const { store, workbench, requests, switchRoot, show } = setup();
  await store.openFile("/a/index.ts", { pinned: true, line: 11 });
  store.updateTabScroll("/a/index.ts", 144);
  const first = workbench.getTabs()[0]!;
  switchRoot("/b");
  expect(store.getSnapshot().tabs).toHaveLength(0);
  await store.openFile("/b/index.ts");
  switchRoot("/a");
  expect(requests).toHaveLength(2);
  workbench.open(first);
  expect(requests).toEqual(["/a/index.ts", "/b/index.ts", "/a/index.ts"]);
  expect(show).toHaveBeenCalledTimes(3);
  expect(store.getSnapshot().tabs[0]).toMatchObject({
    path: "/a/index.ts",
    pinned: true,
    cursor: { line: 11 },
    scrollTop: 144,
  });
});

it("returns to standalone navigation when workbench is unloaded", async () => {
  const { store, workbench, detach, switchRoot } = setup();
  expect(store.getSnapshot().sharedTabs).toBe(true);
  detach();
  switchRoot("/b");
  await store.openFile("/a/file");
  expect(store.getSnapshot()).toMatchObject({
    sharedTabs: false,
    root: "/a",
    activeTabPath: "/a/file",
  });
  expect(workbench.getTabs()).toHaveLength(0);
});
