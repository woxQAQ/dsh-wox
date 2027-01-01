import { expect, test } from "bun:test";
import { catalog, type Checkout } from "../src/client/catalog.ts";

const main = {
  workspaceId: "z",
  path: "/repo",
  title: "Project",
  sessionIds: ["owner", "nested", "prefix", "gone", "shared"],
};
const linked = {
  workspaceId: "a",
  path: "/repo/.trees/task",
  title: "Task",
  sessionIds: ["other", "shared", "loading"],
};
const rows = (workspaceId: string): Checkout[] => [
  { workspaceId, path: linked.path, root: main.path, main: false, branch: "feature/task" },
  { workspaceId, path: main.path, root: main.path, main: true, branch: "master" },
  { workspaceId, path: "/elsewhere", root: main.path, main: false, branch: "" },
];
const sessions = {
  owner: { cwd: "/repo/src" },
  nested: { cwd: "/repo/.trees/task/src" },
  prefix: { cwd: "/repo/.trees/task-other" },
  other: { cwd: "/elsewhere/subfolder" },
  shared: { cwd: linked.path },
};

test("one project per repository, one workspace per checkout, longest boundary assigns each session once", () => {
  const all = catalog([main, linked], sessions, ["gone"], [...rows("z"), ...rows("a")]);
  expect(all.map((w) => w.path)).toEqual([main.path, linked.path, "/elsewhere"]);
  expect(all.map((w) => w.registrationId)).toEqual(["z", "a", undefined]);
  expect(all.map((w) => w.sessionIds)).toEqual([
    ["owner", "prefix"],
    ["nested", "shared", "loading"],
    ["other"],
  ]);
  expect(
    all.every((w) => w.id === "z" && w.projectTitle === "Project" && w.projectPath === main.path),
  ).toBe(true);
  expect(all[1]?.branch).toBe("feature/task");
  expect(all[2]?.branch).toBe("");
  expect(all[2]).not.toHaveProperty("registrationId");
});

test("a registration at a linked checkout also exposes its siblings, including empty detached worktrees", () => {
  const single = catalog([linked], {}, [], rows("a"));
  expect(single.map((w) => w.sessionIds)).toEqual([[], linked.sessionIds, []]);
  expect(
    single.every((w) => w.id === "a" && w.projectPath === linked.path && w.root === main.path),
  ).toBe(true);
  // DSH can notify the client of the new linked registration before git discovery refreshes.
  const fresh = catalog([linked, main], {}, [], rows("z"));
  expect(fresh.map((w) => w.id)).toEqual(["z", "z", "z"]);
  expect(fresh[1]?.registrationId).toBe("a");
});

test("removed registrations and moved paths do not leak stale checkouts into the non-Git fallback", () => {
  const moved = { ...main, path: "/repo/subfolder", sessionIds: ["one", "archived"] };
  const unrelated = { workspaceId: "b", path: "/tmp", sessionIds: [] };
  const result = catalog([moved, unrelated], {}, ["archived"], [...rows("z"), ...rows("removed")]);
  expect(result.map((w) => [w.id, w.path, w.projectTitle, w.sessionIds])).toEqual([
    ["z", "/repo/subfolder", "Project", ["one"]],
    ["b", "/tmp", "tmp", []],
  ]);
  expect(catalog([], sessions, [], rows("z"))).toEqual([]);
});

test("host path comparisons handle trailing separators and Windows drive letters without converting command paths", () => {
  const host = {
    workspaceId: "win",
    path: "C:\\Src\\repo\\",
    sessionIds: ["win-task", "win-main"],
  };
  const checkouts = [
    { workspaceId: "win", root: "C:/Src/repo", path: "C:/Src/repo", main: true, branch: "main" },
    {
      workspaceId: "win",
      root: "C:/Src/repo",
      path: "C:/Src/repo/.trees/task",
      main: false,
      branch: "topic",
    },
  ];
  const all = catalog(
    [host],
    { "win-task": { cwd: "c:\\src\\repo\\.trees\\task\\lib" } },
    [],
    checkouts,
  );
  expect(all.map((w) => w.sessionIds)).toEqual([["win-main"], ["win-task"]]);
  expect(all[1]?.path).toBe("C:/Src/repo/.trees/task");
});
