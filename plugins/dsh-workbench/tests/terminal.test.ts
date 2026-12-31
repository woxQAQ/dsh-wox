import { expect, test } from "bun:test";
import { WorkspaceTabs } from "../src/client/store.ts";
import { setupTerminal } from "../src/client/terminal.ts";

const ws = { id: "project", path: "/project" };
function fixture(deferred = false) {
  const tabs = new WorkspaceTabs(() => {});
  const session = { kind: "session", key: "s1", title: "A", params: {} };
  tabs.follow(ws, session, false, new Set(["s1", "s2"]));
  const inventory = [
    { sessionId: "outside", id: "local", kind: "terminal", contentId: "outside" },
    { sessionId: "s2", id: "local", kind: "terminal", contentId: "existing" },
  ];
  const calls: string[] = [];
  const subscribe = () => () => {};
  let mounted: string | undefined;
  let active: string | undefined;
  let effect: () => void;
  const listeners = new Set<() => void>();
  const right = {
    mounted: {
      getSnapshot: () => mounted,
      subscribe(fn: () => void) {
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    openTabs: { getSnapshot: () => inventory, subscribe },
    retain: async () => () => {},
    openTabIn(sessionId: string) {
      calls.push(`create:${sessionId}`);
      inventory.push({ sessionId, id: "created", kind: "terminal", contentId: "new" });
      return "created";
    },
    tabsIn: (sessionId: string) => inventory.filter((t) => t.sessionId === sessionId),
    focus(id: string) {
      active = id;
      calls.push(`focus:${mounted}:${id}`);
    },
    active: () => inventory.find((t) => t.sessionId === mounted && t.id === active),
    isExpanded: () => true,
    toggleExpanded: () => calls.push("collapse"),
  };
  const ctx = {
    inject(_: string[], apply: (context: unknown) => void) {
      apply(this);
      return { dispose: () => effect() };
    },
    effect(fn: () => () => void) {
      effect = fn();
    },
    locale: { register: () => () => {}, bind: () => (key: string) => key, subscribe },
    sidebarRight: right,
    sidebarRightTabs: { get: () => ({ title: () => "Terminal" }), subscribe },
    workspaces: {
      list: {
        getSnapshot: () => ({
          items: [{ workspaceId: ws.id, sessionIds: ["s1", "s2"] }],
          archivedSessionIds: [],
        }),
        subscribe,
      },
    },
    uiWorkspace: {
      openSession(id: string) {
        const show = () => {
          mounted = id;
          for (const listener of listeners) listener();
        };
        if (deferred) queueMicrotask(show);
        else show();
      },
    },
  };
  const dispose = setupTerminal(ctx as never, tabs);
  return { tabs, calls, dispose, inventory, session };
}

test("launch, close and reopen only one native terminal", async () => {
  const { tabs, calls, dispose } = fixture();
  await tabs.launchers.get("terminal.new")!.create(ws);
  expect(calls).toEqual(["create:s1", "focus:s1:created"]);
  const tab = tabs.getActive()!;
  expect(tab.params).toEqual({ sessionId: "s1", contentId: "new" });
  tabs.close(tab);
  expect(calls.at(-1)).toBe("collapse");
  tabs.reopen();
  await Promise.resolve();
  expect(calls).toEqual(["create:s1", "focus:s1:created", "collapse", "focus:s1:created"]);
  dispose();
  expect(tabs.launchers.size).toBe(0);
});

test("reveal an existing tab by content and owner and never respawn a missing process", async () => {
  const { tabs, calls, inventory, dispose } = fixture();
  expect(tabs.launchers.size).toBe(2);
  const existing = [...tabs.launchers.values()].find((l) => l.id.startsWith("terminal:"))!;
  await existing.create(ws);
  expect(calls).toEqual(["focus:s2:local"]);
  inventory.pop();
  tabs.activate(tabs.getActive()!);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(tabs.error).toBe("missing");
  expect(calls).toEqual(["focus:s2:local"]);
  dispose();
});

test("waits for the session surface when navigating from a file panel", async () => {
  const { tabs, calls, dispose } = fixture(true);
  await tabs.launchers.get("terminal.new")!.create(ws);
  await new Promise((resolve) => setImmediate(resolve));
  expect(calls).toEqual(["create:s1", "focus:s1:created"]);
  dispose();
});

test("switching workspace during retention cancels creation", async () => {
  const { tabs, calls, dispose, session } = fixture();
  const pending = tabs.launchers.get("terminal.new")!.create(ws);
  tabs.follow({ id: "other", path: "/other" }, { ...session, key: "s3" }, false, new Set(["s3"]));
  await pending;
  expect(calls).toEqual([]);
  expect(tabs.launchers.size).toBe(1);
  dispose();
});
