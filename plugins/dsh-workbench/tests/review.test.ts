import { test, expect } from "bun:test";
import type { Context } from "@deepseek-ai/cordis";
import { statusSource, setupReview, reviewFile, prLink } from "../src/client/Review.tsx";
import { WorkspaceTabs } from "../src/client/store.ts";
import type { TreeWorkspace } from "../src/client/catalog.ts";
const a: TreeWorkspace = {
  id: "p",
  path: "/repo",
  root: "/repo",
  branch: "main",
  main: true,
  git: true,
  sessionIds: [],
  projectTitle: "Repo",
  projectPath: "/repo",
};
const b = { ...a, path: "/other", branch: "feature", main: false };

test("review checks PR on demand and discards PR information when Git switches branches", async () => {
  const source = statusSource(b);
  const original = globalThis.fetch;
  const calls: unknown[] = [];
  const pr = { url: "https://github.com/a/b/pull/9", number: 9, title: "PR", state: "OPEN" };
  let data = { branch: "feature", changes: [], files: 0, added: 0, deleted: 0 };
  globalThis.fetch = (async (_: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    calls.push(body);
    return Response.json(body.pr ? { ...data, pr } : data);
  }) as typeof fetch;
  try {
    await source.refresh();
    expect(calls).toEqual([{ workspaceId: "p", path: "/other", pr: false }]);
    expect(source.snapshot().checked).toBe(false);
    await source.refresh(true);
    expect(source.snapshot().data?.pr).toEqual(pr);
    await source.refresh();
    expect(source.snapshot().data?.pr).toEqual(pr);
    data = { ...data, branch: "new" };
    await source.refresh();
    expect(source.snapshot().checked).toBe(false);
    expect(source.snapshot().data?.pr).toBeUndefined();
  } finally {
    globalThis.fetch = original;
    source.dispose();
  }
});

test("late status results cannot overwrite a newer PR result or revive disposed views", async () => {
  const source = statusSource(a),
    original = globalThis.fetch;
  const replies: ((r: Response) => void)[] = [];
  globalThis.fetch = (() =>
    new Promise<Response>((resolve) => replies.push(resolve))) as typeof fetch;
  try {
    const old = source.refresh();
    const current = source.refresh(true);
    expect(replies.length).toBe(2);
    replies[1]!(Response.json({ branch: "new", changes: [] }));
    await current;
    replies[0]!(Response.json({ branch: "old", changes: [] }));
    await old;
    expect(source.snapshot().data?.branch).toBe("new");
    const failed = source.refresh();
    replies[2]!(new Response(null, { status: 500 }));
    await failed;
    expect(source.snapshot().failed).toBe(true);
    const late = source.refresh();
    source.dispose();
    replies[3]!(Response.json({ branch: "late", changes: [] }));
    await late;
    expect(source.snapshot().data?.branch).toBe("new");
  } finally {
    globalThis.fetch = original;
    source.dispose();
  }
});

test("review waits for target checkout, respects existing split and cancels stale selections", async () => {
  const wb = new WorkspaceTabs(() => {});
  const panels: string[] = [];
  const effects: (() => void)[] = [];
  const ctx = {
    effect: (run: () => () => void) => effects.push(run()),
    slots: { inject: () => () => {} },
    layout: { selectPanel: (panel: string) => panels.push(panel) },
  } as unknown as Context;
  const review = setupReview(ctx, wb, (k) => k);
  try {
    wb.browse(a);
    review.open(b, (w) => wb.browse(w));
    await Promise.resolve();
    const tab = wb.getActive()!;
    expect(tab.kind).toBe("review");
    expect(tab.key).toBe(JSON.stringify([b.id, b.path]));
    expect(panels.at(-1)).toBe("workbench.review");
    wb.open({ kind: "file", key: "some", params: {}, title: "other" });
    wb.split(tab, "right", "main");
    review.open(b, () => {
      throw Error();
    });
    expect(wb.getSideActive()?.key).toBe(tab.key);
    expect(wb.getActive()?.kind).toBe("file");
    review.open(a, (w) => wb.browse(w));
    wb.browse(b);
    await Promise.resolve();
    wb.browse(a);
    expect(wb.getTabs()).toHaveLength(0);
    review.open(b, () => {});
    wb.browse({ ...a, path: "/sibling" });
    await Promise.resolve();
    expect(wb.getTabs()).toHaveLength(0);
  } finally {
    for (const stop of effects.reverse()) stop();
  }
});

test("file jumps are checkout-relative and external links require a GitHub PR", () => {
  expect(reviewFile("C:\\src", "lib/a.ts")?.params.path).toBe("C:\\src\\lib\\a.ts");
  expect(reviewFile("/src", "lib/a.ts")?.params.path).toBe("/src/lib/a.ts");
  for (const path of ["/tmp", "../other", "a/../b", "a\\b", "c:/x"])
    expect(reviewFile("/src", path)).toBeUndefined();
  expect(prLink("https://github.com/a/b/pull/9")).toBe("https://github.com/a/b/pull/9");
  for (const url of [
    "https://github.com@x.com/a/b/pull/4",
    "https://github.com/a/b",
    "javascript:alert(1)",
  ])
    expect(prLink(url)).toBeUndefined();
});
