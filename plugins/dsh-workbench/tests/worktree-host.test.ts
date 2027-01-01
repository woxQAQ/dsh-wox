import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import { apply } from "../src/index.ts";
import { listWorktrees, parseCheckouts } from "../src/host/worktrees.ts";

const hasGit = Bun.which("git") !== null;

test("Git output preserves unusual names, distinguishes detached HEAD and ignores stale entries", () => {
  const root = join(tmpdir(), "new\nline branch");
  const sibling = join(tmpdir(), "detached");
  const pruned = join(tmpdir(), "removed");
  expect(
    parseCheckouts(
      `worktree ${root}\0HEAD abc\0branch refs/heads/main\0\0worktree ${sibling}\0HEAD abc\0detached\0locked maintenance\0\0worktree ${pruned}\0HEAD abc\0prunable gitdir file points to non-existent location\0\0`,
    ),
  ).toEqual([
    { path: root, root, branch: "main", main: true },
    { path: sibling, root, branch: "", main: false },
  ]);
  expect(parseCheckouts("worktree relative\0HEAD abc\0\0")).toEqual([]);
});

test.skipIf(!hasGit)(
  "list only registered checkout roots and preserve native project associations",
  async () => {
    const base = await realpath(tmpdir());
    const temp = await mkdtemp(join(base, "wb-git-"));
    const root = join(temp, "project with spaces");
    const sibling = join(temp, "topic");
    const subdir = join(root, "subdirectory");
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: temp,
          GIT_CONFIG_NOSYSTEM: "1",
          SystemRoot: process.env.SystemRoot,
        },
        stdio: "pipe",
      });
    try {
      await mkdir(subdir, { recursive: true });
      git("init", "-b", "main");
      git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--allow-empty",
        "-m",
        "base",
      );
      git("worktree", "add", "-b", "feature/topic", sibling);
      const rows = await listWorktrees(
        [
          { workspaceId: "first", path: root },
          { workspaceId: "second", path: sibling },
          { workspaceId: "third", path: root },
          { workspaceId: "subdir", path: subdir },
          { workspaceId: "plain", path: temp },
          { workspaceId: "gone", path: join(temp, "does-not-exist") },
        ],
        new AbortController().signal,
      );
      expect(rows).toEqual(
        ["first", "second", "third"].flatMap((workspaceId) => [
          { workspaceId, root, path: root, branch: "main", main: true },
          { workspaceId, root, path: sibling, branch: "feature/topic", main: false },
        ]),
      );
      await expect(
        listWorktrees([{ workspaceId: "first", path: root }], AbortSignal.abort()),
      ).rejects.toThrow();
    } finally {
      if (dirname(temp) === base && basename(temp).startsWith("wb-git-"))
        await rm(temp, { recursive: true, force: true });
    }
  },
);

test("authenticated route accepts only GET, rejects query paths and unregisters on disposal", async () => {
  const ctx = new Context();
  let route:
    | { path: string; methods: string[]; fetch: (request: Request) => Promise<Response> }
    | undefined;
  let calls = 0;
  ctx.reflect.provide("connection", {
    fetch: {
      register(entry: typeof route) {
        route = entry;
        return () => {
          route = undefined;
        };
      },
    },
  } as never);
  ctx.reflect.provide("workspaceRegistry", {
    list: () => {
      calls++;
      return [{ id: "x", defaultEnvironmentId: "env" }];
    },
    environments: {
      mainDirectory: (id: string) => {
        expect(id).toBe("env");
        return "invalid";
      },
    },
  } as never);
  try {
    apply(ctx);
    await new Promise<void>((done) => setImmediate(done));
    expect(route?.path).toBe("/api/workbench.worktrees");
    expect(route?.methods).toEqual(["GET"]);
    const url = `http://localhost${route!.path}`;
    expect((await route!.fetch(new Request(url + "?root=/tmp"))).status).toBe(400);
    expect(calls).toBe(0);
    const response = await route!.fetch(new Request(url));
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ items: [] });
    expect(calls).toBe(1);
  } finally {
    await ctx.fiber.dispose();
  }
  expect(route).toBeUndefined();
});
