import { test, expect } from "bun:test";
import { WorkspaceTabs, identity } from "../src/client/store.ts";
const a = { id: "a", path: "/a" },
  b = { id: "b", path: "/b" };
const session = (key: string) => ({ kind: "session", key, title: key, params: { sessionId: key } });
const file = (key: string, root = "/a") => ({
  kind: "file",
  key,
  title: key,
  params: { root, path: `${root}/${key}`, pinned: "0" },
});
function fixture() {
  const values = new Map<string, string>();
  const events: string[] = [];
  const create = () => {
    const wb = new WorkspaceTabs(() => events.push("home"), {
      getItem: (key) => values.get(key) ?? null,
      setItem: (k, v) => {
        values.set(k, v);
      },
    });
    for (const kind of ["session", "file"])
      wb.registerProvider({
        kind,
        renderPane: (r) => r.key,
        activate: (r) => {
          events.push("activate " + identity(r));
        },
        close: (r) => {
          events.push("close " + identity(r));
        },
      });
    return wb;
  };
  const wb = create();
  wb.follow(a, session("1"), true, new Set(["1", "2"]));
  return { wb, create, events, values };
}
test("DSH navigation is observed without issuing duplicate navigation and preserves the chat target", () => {
  const { wb, events } = fixture();
  expect(events).toEqual([]);
  wb.follow(a, session("2"), false, new Set(["1", "2"]));
  wb.open(file("2"), { preview: true });
  wb.open(file("2"), { preview: true });
  expect(wb.getTabs().length).toBe(3);
  expect(wb.getTargetSessionId()).toBe("2");
  wb.close(session("1"));
  expect(wb.getActive()?.kind).toBe("file");
  wb.close(file("2"));
  expect(wb.getActive()).toEqual(session("2"));
  wb.close(session("2"));
  expect(events.at(-1)).toBe("home");
  wb.reopen();
  expect(wb.getActive()).toEqual(session("2"));
});
test("preview replacement, pinning, reordering and lazy restoration survive reload", () => {
  const { wb, create } = fixture();
  const first = file("first"),
    second = file("second");
  wb.open(first, { preview: true });
  wb.open(second, { preview: true });
  wb.pin(second);
  wb.open(file("third"), { preview: true });
  wb.move(identity(second), identity(session("1")));
  const restored = create();
  restored.follow(a, session("1"), true, new Set(["1"]));
  expect(restored.getTabs().map((r) => r.key)).toEqual(["second", "1", "third"]);
  expect(restored.isPreview(second)).toBe(false);
  expect(restored.getActive()?.key).toBe("third");
});
test("an empty workspace has no conversation target and isolates history and file views", () => {
  const { wb } = fixture();
  wb.open(file("one"));
  wb.browse(b);
  expect(wb.getTargetSessionId()).toBeNull();
  expect(wb.getActive()).toBeNull();
  wb.open(file("two", "/b"));
  wb.follow(a, session("1"), true, new Set(["1"]));
  expect(wb.getActive()?.key).toBe("one");
  wb.browse(b);
  expect(wb.getActive()?.key).toBe("two");
  expect(wb.getTargetSessionId()).toBeNull();
});
test("a stale provider failure cannot replace a newer tab", async () => {
  const { wb, events } = fixture();
  let reject!: (reason: string) => void;
  wb.registerProvider({
    kind: "slow",
    activate: () =>
      new Promise<void>((_, fail) => {
        reject = fail;
      }),
  });
  wb.open({ ...file("slow"), kind: "slow" });
  wb.activate(session("1"));
  reject("stale");
  await Promise.resolve();
  expect(wb.error).toBe("");
  expect(events.at(-1)).toBe("activate " + identity(session("1")));
});
test("missing provider is recoverable, and archived sessions cannot be reopened", () => {
  const { wb, events } = fixture();
  wb.open({ ...file("x"), kind: "other" });
  expect(events.at(-1)).toBe("home");
  wb.registerProvider({
    kind: "other",
    activate: () => {
      events.push("restored");
    },
  });
  expect(wb.error).toBe("");
  expect(events.at(-1)).toBe("restored");
  wb.close(session("1"));
  wb.reconcile(new Set());
  expect(wb.canReopen).toBe(false);
  expect(wb.getTargetSessionId()).toBeNull();
});
test("ignore malformed storage, foreign file roots and session references", () => {
  const { values, create } = fixture();
  const key = [...values.keys()][0]!;
  for (const value of [
    "{",
    JSON.stringify({ tabs: [null, {}, session("foreign"), file("wrong", "/b")] }),
  ]) {
    values.set(key, value);
    const wb = create();
    wb.follow(a, session("1"), true, new Set(["1"]));
    expect(wb.getTabs()).toEqual([session("1")]);
  }
});

test("split pins previews, preserves chat routing and restores both selections by root", () => {
  const { wb, create, events } = fixture();
  const first = file("x"),
    second = file("y");
  wb.open(first, { preview: true });
  wb.split(first, "down");
  wb.resize(0.63);
  expect(wb.getActive()).toEqual(session("1"));
  expect(first.params.pinned).toBe("1");
  const count = events.length;
  wb.openSide(second);
  wb.selectSide(first);
  expect(events).toHaveLength(count);
  expect(wb.getTargetSessionId()).toBe("1");
  wb.browse(b);
  expect(wb.getSideActive()).toBeNull();
  for (const store of [wb, create()]) {
    store.follow(a, session("1"), true, new Set(["1"]));
    expect(store.getSideTabs()).toEqual([first, second]);
    expect(store.getSideActive()).toEqual(first);
    expect(store.getMainTabs()).toEqual([session("1")]);
    expect(store.direction).toBe("down");
    expect(store.ratio).toBe(0.63);
  }
});

test("drag between panes, guard final main tab and promote selected side on close", () => {
  const { wb } = fixture();
  const first = file("first"),
    second = file("second");
  wb.openSide(first);
  wb.open(second);
  wb.move(identity(second), identity(first));
  expect(wb.getSideActive()).toBe(second);
  wb.move(identity(session("1")), identity(second));
  expect(wb.getMainTabs()).toEqual([session("1")]);
  wb.close(session("1"));
  expect(wb.getActive()).toBe(second);
  expect(wb.getSideActive()).toBe(first);
  wb.move(identity(first), identity(second));
  expect(wb.getActive()).toBe(first);
  expect(wb.getSideActive()).toBeNull();
  expect(wb.getTabs()).toHaveLength(2);
});

test("secondary sessions never activate the main composer and are removed on archive", () => {
  const { wb, events } = fixture();
  const s = session("2");
  wb.open(s, { background: true });
  wb.split(s);
  expect(wb.getTargetSessionId()).toBe("1");
  expect(events).toEqual([]);
  wb.reconcile(new Set(["1"]));
  expect(wb.getSideActive()).toBeNull();
  expect(wb.canReopen).toBe(false);
  wb.openSide(file("a"));
  wb.openSide(file("b"));
  wb.merge();
  expect(wb.getMainTabs()).toHaveLength(3);
  expect(wb.getSideTabs()).toEqual([]);
  expect(events).toEqual([]);
});

test("exchange a chat with its terminal in one update without closing either", () => {
  const { wb, events } = fixture();
  const terminal = { kind: "terminal", key: "t", params: { sessionId: "1" }, title: "Shell" };
  wb.registerProvider({
    kind: "terminal",
    renderPane: () => null,
    activate: () => {
      events.push("terminal");
    },
  });
  wb.openSide(terminal);
  const revision = wb.snapshot();
  wb.swapSessionAndTerminal();
  expect(wb.snapshot()).toBe(revision + 1);
  expect(wb.getSideActive()).toEqual(session("1"));
  expect(wb.getActive()).toBe(terminal);
  expect(wb.getTargetSessionId()).toBe("1");
  expect(events).toEqual(["terminal"]);
});

test("invalid split storage cannot hide the main tab or inject a layout value", () => {
  const { values, create } = fixture();
  const key = [...values.keys()][0]!;
  const s = session("1");
  values.set(
    key,
    JSON.stringify({
      tabs: [s],
      active: identity(s),
      target: "1",
      side: [identity(s), "stale"],
      sideActive: "stale",
      direction: "bad",
      ratio: "bad",
    }),
  );
  const store = create();
  store.follow(a, s, true, new Set(["1"]));
  expect(store.getMainTabs()).toEqual([s]);
  expect(store.getSideActive()).toBeNull();
  expect(store.direction).toBe("right");
  expect(store.ratio).toBe(0.5);
  store.openSide(file("pane"));
  store.resize(-1);
  expect(store.ratio).toBe(0.25);
  store.resize(1);
  expect(store.ratio).toBe(0.75);
});

test("nested panes restore, move between siblings and collapse only their empty branch", () => {
  const { wb, create } = fixture();
  const x = file("x"),
    y = file("y"),
    z = file("z");
  wb.openSide(x);
  const first = wb.getSideIds()[0]!;
  wb.open(y);
  wb.split(y, "down", first);
  const second = wb.getSideIds()[1]!;
  wb.openSide(z, second);
  const parent = wb.parent(first)!;
  wb.resizeNode(parent.id, 0.36);
  const reloaded = create();
  reloaded.follow(a, session("1"), true, new Set(["1"]));
  expect(reloaded.layout).toEqual(wb.layout);
  expect(reloaded.getSideActive(second)).toEqual(z);
  reloaded.move(identity(z), identity(x));
  expect(reloaded.getSideActive(second)).toEqual(y);
  expect(reloaded.getSideActive(first)).toEqual(z);
  reloaded.close(y);
  expect(reloaded.getSideIds()).toEqual([first]);
  reloaded.merge(first);
  expect(reloaded.getMainTabs()).toHaveLength(3);
});

test("history skips closed resources, discards forward branches and isolates sibling worktrees", () => {
  const { wb } = fixture();
  const x = file("x"),
    y = file("y");
  wb.open(x);
  wb.open(y);
  expect(wb.navigate(-1, false)).toBe(x);
  expect(wb.getActive()).toBe(y);
  wb.navigate(-1);
  expect(wb.getActive()).toBe(x);
  wb.navigate(1);
  expect(wb.getActive()).toBe(y);
  wb.close(x);
  wb.navigate(-1);
  expect(wb.getActive()).toEqual(session("1"));
  wb.openSide(file("new"));
  expect(wb.navigate(1, false)).toBeUndefined();
  wb.browse({ ...a, path: "/linked" });
  expect(wb.navigate(-1, false)).toBeUndefined();
  expect(wb.getTabs()).toHaveLength(0);
  wb.follow(a, session("1"), true, new Set(["1"]));
  expect(wb.getSideActive()?.key).toBe("new");
});

test("legacy two-pane layout migrates without losing active selection", () => {
  const { values, create } = fixture();
  const key = [...values.keys()][0]!;
  const s = session("1"),
    x = file("x");
  x.params.pinned = "1";
  values.set(
    key,
    JSON.stringify({
      tabs: [s, x],
      active: identity(s),
      target: "1",
      side: [identity(x)],
      sideActive: identity(x),
      direction: "down",
      ratio: 0.42,
    }),
  );
  const wb = create();
  wb.follow(a, s, true, new Set(["1"]));
  expect(wb.direction).toBe("down");
  expect(wb.ratio).toBe(0.42);
  expect(wb.getSideActive()).toEqual(x);
});
