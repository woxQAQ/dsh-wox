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
