import { expect, test } from "bun:test";
import { WorkspaceTabs } from "../src/client/store.ts";
import { setupTerminal } from "../src/client/terminal.ts";
import { terminalPanel } from "../src/client/terminal-panel.tsx";

const ws = { id: "project", path: "/project" };
function fixture(deferred = false, main = false) {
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
    openTabIn(sessionId: string, optionsKind: string, options: { openMode?: string }) {
      if (main) expect([optionsKind, options.openMode]).toEqual(["terminal", "background-lazy"]);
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
  const bindings = new Set(["s2:existing"]);
  const ctx = {
    webTerminals: {
      boundTerminal: (id: string, content: string) => bindings.has(`${id}:${content}`),
    },
    layout: { selectPanel: (id: string) => calls.push(`panel:${id}`) },
    slots: main
      ? {
          inject: (_: string, install: () => () => void) => install(),
          register:
            ({ key }: { key: string }) =>
            () =>
              calls.push(`dispose:${key}`),
          subscribe,
          entriesOfSlot: () => [
            {
              options: { key: "@deepseek-ai/dsh-client-ui-sidebar-terminal" },
              locale: "sidebarTerminal",
              component: () => null,
              inject: (session: string) => ({
                view: (id: string) => {
                  const tab = inventory.find(
                    (item) => item.id === id && item.sessionId === session,
                  )!;
                  bindings.add(`${session}:${tab.contentId}`);
                  calls.push(`view:${session}:${id}`);
                  return {};
                },
              }),
            },
          ],
        }
      : undefined,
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
          archivedSessionIds: [] as string[],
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
  return { tabs, calls, dispose, inventory, session, bindings, ctx };
}

function splitFixture() {
  const { tabs, calls, ctx, bindings, dispose } = fixture(false, true);
  const panel = terminalPanel(
    ctx as never,
    tabs,
    () => "missing",
    () => {},
    () => ["s2" as never],
  );
  const tab = {
    kind: "terminal",
    key: "existing",
    params: { sessionId: "s2", contentId: "existing" },
    title: "Terminal",
  };
  tabs.openSide(tab);
  const load = (signal = new AbortController().signal) => panel.loadSide(tab, signal);
  return {
    panel,
    tab,
    load,
    ctx,
    calls,
    tabs,
    bindings,
    dispose() {
      panel.dispose();
      dispose();
    },
  };
}

test("multiple panes retain independent terminals and only one may own a duplicated address", async () => {
  const { panel, tab, ctx, calls, tabs, bindings, dispose } = splitFixture();
  const other = { ...tab, key: "other", params: { ...tab.params, contentId: "other" } };
  const alias = { ...tab, key: "alias" };
  const panes = new Map([
    ["left", tab],
    ["right", other],
    ["duplicate", alias],
  ]);
  Object.assign(tabs, {
    getSideIds: () => [...panes.keys()],
    getSideActive: (id = "left") => panes.get(id) ?? null,
  });
  bindings.add("s2:other");
  ctx.sidebarRight.openTabs
    .getSnapshot()
    .push({ sessionId: "s2", id: "next", contentId: "other", kind: "terminal" });
  const signal = new AbortController().signal;
  const load = (id: string) => panel.loadSide(panes.get(id)!, signal, id);
  const [left, right, duplicate] = await Promise.all([
    load("left"),
    load("right"),
    load("duplicate"),
  ]);
  expect(left?.tabId).toBe("local");
  expect(right?.tabId).toBe("next");
  expect(right?.paneId).toBe("right");
  expect(duplicate).toBeUndefined();
  expect(calls).toEqual(["view:s2:local", "view:s2:next"]);
  const stale = load("right");
  panes.delete("right");
  expect(await stale).toBeUndefined();
  panes.delete("left");
  expect((await load("duplicate"))?.tabId).toBe("local");
  expect(calls).toHaveLength(3);
  dispose();
});

test("side terminal retains the original chat and yields to the native dock of its owner", async () => {
  const { load, ctx, calls, tabs, bindings, dispose } = splitFixture();
  ctx.uiWorkspace.openSession("s1");
  expect((await load())?.tabId).toBe("local");
  expect(tabs.getActive()?.key).toBe("s1");
  ctx.uiWorkspace.openSession("s2");
  expect(await load()).toBeUndefined();
  ctx.uiWorkspace.openSession("s1");
  bindings.clear();
  await expect(load()).rejects.toThrow("missing");
  expect(calls).toEqual(["view:s2:local"]);
  dispose();
});

test("side terminal rechecks dock ownership, cancellation and selection after retention", async () => {
  const { load, ctx, calls, tabs, dispose } = splitFixture();
  let releases = 0;
  ctx.sidebarRight.retain = async () => () => {
    releases++;
  };
  const request = new AbortController();
  const cancelled = load(request.signal);
  request.abort();
  expect(await cancelled).toBeUndefined();
  const conflict = load();
  ctx.uiWorkspace.openSession("s2");
  expect(await conflict).toBeUndefined();
  ctx.uiWorkspace.openSession("s1");
  const stale = load();
  tabs.close(tabs.getSideActive()!);
  expect(await stale).toBeUndefined();
  expect(releases).toBe(3);
  expect(calls).toEqual([]);
  dispose();
});

test("uses the native model in main and refuses to mint a new PTY when a saved binding is lost", async () => {
  const { tabs, calls, dispose, bindings } = fixture(false, true);
  await tabs.launchers.get("terminal.new")!.create(ws);
  expect(calls).toEqual(["create:s1", "view:s1:created", "panel:workbench.terminal"]);
  tabs.close(tabs.getActive()!);
  tabs.reopen();
  await Promise.resolve();
  expect(calls.slice(3)).toEqual(["view:s1:created", "panel:workbench.terminal"]);
  bindings.clear();
  tabs.activate(tabs.getActive()!);
  await new Promise((resolve) => setImmediate(resolve));
  expect(tabs.error).toBe("missing");
  expect(calls.length).toBe(5);
  dispose();
  expect(calls.at(-1)).toBe("dispose:workbench.terminal");
});

test("main terminal can belong to a second session without changing the chat target", async () => {
  const { tabs, calls, dispose } = fixture(false, true);
  await [...tabs.launchers.values()].find((l) => l.id.startsWith("terminal:"))!.create(ws);
  expect(calls).toEqual(["view:s2:local", "panel:workbench.terminal"]);
  expect(tabs.getTargetSessionId()).toBe("s1");
  dispose();
});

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

test("checkout sessions may span registrations, but archived sessions cannot launch", async () => {
  const { tabs, ctx, calls, dispose } = fixture(false, true);
  const checkout = { ...ws, path: "/checkout", sessionIds: ["s1", "s2", "outside"] };
  ctx.workspaces.list.getSnapshot = () => ({
    items: [
      { workspaceId: ws.id, sessionIds: ["s1"] },
      { workspaceId: "checkout", sessionIds: ["s2", "outside"] },
    ],
    archivedSessionIds: ["outside"],
  });
  tabs.getWorkspace = () => checkout;
  tabs.fail("");
  const existing = [...tabs.launchers.values()].filter((item) => item.id.startsWith("terminal:"));
  expect(existing).toHaveLength(1);
  await existing[0]!.create(checkout);
  expect(calls).toEqual(["view:s2:local", "panel:workbench.terminal"]);
  dispose();
});

test("terminal launchers and retained operations are isolated by checkout and membership", async () => {
  const { tabs, calls, dispose } = fixture(false, true);
  let checkout = { ...ws, sessionIds: ["s1", "s2"] };
  tabs.getWorkspace = () => checkout;
  const old = [...tabs.launchers.values()].find((item) => item.id.startsWith("terminal:"))!;
  const create = tabs.launchers.get("terminal.new")!;
  const pending = create.create(checkout);
  checkout = { ...checkout, path: "/other" };
  tabs.fail("");
  await pending;
  await old.create(ws);
  await expect(create.create(ws)).rejects.toThrow("session");
  expect(calls).toEqual([]);
  checkout = { ...checkout, sessionIds: ["s1"] };
  tabs.fail("");
  expect(tabs.launchers.size).toBe(1);
  checkout = { ...checkout, sessionIds: ["s2"] };
  tabs.fail("");
  expect(tabs.launchers.size).toBe(2);
  await expect(create.create(checkout)).rejects.toThrow("session");
  expect(calls).toEqual([]);
  dispose();
});
