import { expect, it, mock } from "bun:test";
import type { TabProvider, Workbench, WorkbenchResource } from "../../_shared/workbench.ts";
import { CodeBrowserStore } from "../src/client/state.ts";
import { bindFileTabs } from "../src/client/workbench.ts";

function setup(lsp?: Promise<Response>, workspaceId?: string) {
  let root = "/a";
  let listener: (() => void) | undefined;
  let provider: TabProvider | undefined;
  let active: WorkbenchResource | null = null;
  const side = new Set<string>();
  let selected: WorkbenchResource | null = null;
  const resources = new Map<string, WorkbenchResource>();
  const show = mock(() => {});
  const requests: string[] = [];
  const store = new CodeBrowserStore({
    initialRoot: null,
    doFetch: async (input, init) => {
      if (lsp && init?.method === "POST") return lsp;
      const params = new URL(input, "http://localhost").searchParams;
      const path = params.get("path")!;
      requests.push(path);
      return Response.json({ path, kind: "binary", name: path.split("/").pop() });
    },
  });
  const workbench: Workbench = {
    getWorkspace: () => ({ id: workspaceId ?? root, path: root }),
    getTargetSessionId: () => null,
    getTabs: () => [...resources.values()].filter((item) => item.params.root === root),
    getActive: () => active,
    getSideTabs: () => workbench.getTabs().filter((t) => side.has(t.key)),
    getSideActive: () => (selected?.params.root === root ? selected : null),
    openSide(item) {
      selected = resources.get(item.key) ?? item;
      resources.set(item.key, selected);
      side.add(item.key);
      listener?.();
    },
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
      side.delete(item.key);
      if (selected?.key === item.key) selected = workbench.getSideTabs!()[0] ?? null;
      active = item;
      listener?.();
      void provider?.activate(item);
    },
    close(item) {
      resources.delete(item.key);
      side.delete(item.key);
      if (selected?.key === item.key) selected = workbench.getSideTabs!()[0] ?? null;
      provider?.close?.(item);
      listener?.();
    },
  };
  const detach = bindFileTabs(store, workbench, show, (pane) => pane);
  return {
    pane: (id?: string) =>
      provider?.renderPane?.(workbench.getSideActive!(id)!, {}, id) as CodeBrowserStore,
    multiplePanes() {
      const owners = new Map<string, string>();
      const chosen = new Map<string, string>();
      workbench.getSideIds = () => [...new Set(owners.values())];
      workbench.getSideTabs = (id) =>
        workbench.getTabs().filter((t) => owners.has(t.key) && (!id || owners.get(t.key) === id));
      workbench.getSideActive = (id = workbench.getSideIds!()[0]) => {
        if (!id) return null;
        const tabs = workbench.getSideTabs!(id);
        return tabs.find((t) => t.key === chosen.get(id)) ?? tabs[0] ?? null;
      };
      workbench.openSide = (item, id) => {
        if (!id) throw new Error("expected a pane id");
        owners.set(item.key, id);
        resources.set(item.key, item);
        chosen.set(id, item.key);
        listener?.();
      };
    },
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

it("isolates file views and the explorer root across worktrees sharing an id", async () => {
  const { store, workbench, switchRoot, detach, pane } = setup(undefined, "same-workspace");
  await store.openFile("/a/file", { pinned: true, line: 12 });
  const tab = workbench.getActive()!;
  workbench.openSide!(tab);
  const first = pane();
  switchRoot("/b");
  expect(first.getSnapshot().tabs).toHaveLength(0);
  expect(store.getSnapshot()).toMatchObject({ root: "/b", activeTabPath: null, sharedTabs: true });
  await store.openFile("/b/file", { pinned: true, line: 17 });
  expect(workbench.getActive()?.params.root).toBe("/b");
  switchRoot("/a");
  expect(store.getSnapshot().root).toBe("/a");
  expect(pane().getSnapshot().tabs[0]).toMatchObject({ path: "/a/file", cursor: { line: 12 } });
  detach();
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

it("keeps split navigation, focus and view state independent while reusing existing targets", async () => {
  const { store, workbench, pane, show, switchRoot, detach } = setup();
  await store.openFile("/a/left", { pinned: true, line: 10 });
  store.updateTabScroll("/a/left", 99);
  const split = workbench.getActive()!;
  await store.openFile("/a/main", { pinned: true });
  expect(store.scopedShortcuts()).toBe(false);
  workbench.openSide!(split);
  const side = pane();
  expect(side).not.toBe(store);
  expect(side.scopedShortcuts()).toBe(true);
  expect(store.scopedShortcuts()).toBe(true);
  expect(side.getSnapshot().tabs[0]).toMatchObject({ cursor: { line: 10 }, scrollTop: 99 });
  const range = { start: { line: 42, character: 2 }, end: { line: 42, character: 3 } };
  side.jumpToRange("/a/new", range);
  expect(workbench.getSideActive!()?.params.path).toBe("/a/new");
  expect(side.takeSourceJump("/a/new")).toBe(42);
  expect(store.getSnapshot().activeTabPath).toBe("/a/main");
  side.navigateBack();
  expect(workbench.getSideActive!()).toBe(split);
  side.jumpToRange("/a/main", range);
  expect(store.takeSourceJump("/a/main")).toBe(42);
  expect(side.getSnapshot().activeTabPath).toBe("/a/left");
  store.jumpToRange("/a/new", range);
  expect(side.takeSourceJump("/a/new")).toBe(42);
  expect(show).toHaveBeenCalledTimes(2);
  side.updateTabScroll("/a/new", 255);
  switchRoot("/b");
  expect(side.getSnapshot().tabs).toHaveLength(0);
  switchRoot("/a");
  expect(pane()).not.toBe(side);
  expect(pane().getSnapshot().tabs[0]).toMatchObject({ scrollTop: 255, cursor: range.start });
  workbench.open(workbench.getSideActive!()!);
  expect(store.getSnapshot().tabs[0]).toMatchObject({
    path: "/a/new",
    scrollTop: 255,
    cursor: range.start,
  });
  workbench.close(split);
  expect(store.scopedShortcuts()).toBe(false);
  detach();
});

it("routes jumps to the owning pane and preserves coordinates when moving between two side panes", async () => {
  const { store, workbench, pane, multiplePanes, switchRoot, detach } = setup();
  multiplePanes();
  await store.openFile("/a/first", { pinned: true });
  const first = workbench.getActive()!;
  await store.openFile("/a/second", { pinned: true });
  const second = workbench.getActive()!;
  await store.openFile("/a/main", { pinned: true });
  workbench.openSide!(first, "right");
  workbench.openSide!(second, "below");
  const right = pane("right"),
    below = pane("below");
  expect(right).not.toBe(below);
  const range = { start: { line: 33, character: 5 }, end: { line: 33, character: 9 } };
  below.jumpToRange("/a/third", range);
  expect(workbench.getSideActive!("below")?.params.path).toBe("/a/third");
  right.jumpToRange("/a/second", range);
  expect(workbench.getSideActive!("below")).toBe(second);
  expect(below.takeSourceJump("/a/second")).toBe(33);
  expect(right.getSnapshot().activeTabPath).toBe("/a/first");
  expect(right.getSnapshot().tabs).toHaveLength(1);
  store.jumpToRange("/a/third", range);
  expect(below.takeSourceJump("/a/third")).toBe(33);
  expect(store.getSnapshot().activeTabPath).toBe("/a/main");
  below.updateTabScroll("/a/second", 220);
  workbench.openSide!(second, "right");
  expect(pane("right")).toBe(right);
  expect(right.getSnapshot().tabs.find((t) => t.path === "/a/second")).toMatchObject({
    cursor: range.start,
    scrollTop: 220,
  });
  expect(below.getSnapshot().tabs).toHaveLength(1);
  workbench.close(workbench.getSideActive!("below")!);
  expect(below.getSnapshot().tabs).toHaveLength(0);
  expect(right.getSnapshot().activeTabPath).toBe("/a/second");
  switchRoot("/b");
  expect(right.getSnapshot().tabs).toHaveLength(0);
  switchRoot("/a");
  expect(pane("right")).not.toBe(right);
  expect(pane("right").getSnapshot().tabs[0]).toMatchObject({
    path: "/a/second",
    cursor: range.start,
    scrollTop: 220,
  });
  detach();
});

it("ignores a late definition after the split changes tabs or closes", async () => {
  for (const close of [true, false]) {
    let resolve!: (value: Response) => void;
    const { store, workbench, pane, show, detach } = setup(new Promise((done) => (resolve = done)));
    await store.openFile("/a/one", { pinned: true });
    const one = workbench.getActive()!;
    await store.openFile("/a/main", { pinned: true });
    workbench.openSide!(one);
    const pos = { line: 1, character: 1 };
    const request = pane().runLocationNavigation(
      "definition",
      one.params.path!,
      pos,
      "foo",
      "missing",
    );
    if (close) workbench.close(one);
    else await pane().openFile("/a/two", { pinned: true });
    resolve(
      Response.json({
        action: "definition",
        locations: [{ path: "/a/late", range: { start: pos, end: pos } }],
      }),
    );
    await request;
    expect(workbench.getTabs().some((t) => t.params.path === "/a/late")).toBe(false);
    expect(show).toHaveBeenCalledTimes(2);
    detach();
  }
});
