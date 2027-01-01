import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile, access, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { branches, createTree, removeTree } from "../src/host/actions.ts";
import { listWorktrees } from "../src/host/worktrees.ts";
import { Context } from "@deepseek-ai/cordis";
import { apply } from "../src/index.ts";

const gitTest = test.skipIf(!Bun.which("git"));
const signal = new AbortController().signal;
async function fixture(run: (root: string, git: (...args: string[]) => string) => Promise<void>) {
  const base = await realpath(tmpdir());
  const temp = await mkdtemp(join(base, "dsh-worktree-actions-"));
  const root = join(temp, "my repo");
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        HOME: temp,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: "1",
      },
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  try {
    await mkdir(root);
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    await writeFile(join(root, "tracked"), "initial");
    await writeFile(join(root, ".gitignore"), "ignored\n");
    git("add", ".");
    git("commit", "-m", "initial");
    await run(root, git);
  } finally {
    if (
      dirname(temp) === base &&
      basename(temp).startsWith("dsh-worktree-actions-") &&
      (await realpath(temp)) === temp
    )
      await rm(temp, { recursive: true, force: true });
  }
}

gitTest(
  "host lifecycle resolves only registered projects, verifies confirmation and protects sessions",
  () =>
    fixture(async (root, git) => {
      const ctx = new Context();
      const routes = new Map<string, (request: Request) => Promise<Response>>();
      const projects = new Map([["p", root]]);
      const items: { cwd: string; projections?: { values: { workingDirectory: string } } }[] = [];
      ctx.reflect.provide("connection", {
        fetch: {
          register(route: { path: string; fetch: (request: Request) => Promise<Response> }) {
            routes.set(route.path, route.fetch);
            return () => {
              routes.delete(route.path);
            };
          },
        },
      } as never);
      ctx.reflect.provide("sessionController" as never, { list: async () => ({ items }) } as never);
      ctx.reflect.provide(
        "workspaceRegistry" as never,
        {
          list: () => [...projects.keys()].map((id) => ({ id, defaultEnvironmentId: id })),
          environments: { mainDirectory: (id: string) => projects.get(id) },
        } as never,
      );
      try {
        apply(ctx);
        await new Promise<void>((done) => setImmediate(done));
        const endpoint = "/api/workbench.worktrees.action";
        const call = (fields: object, type = "application/json") =>
          routes.get(endpoint)!(
            new Request("http://localhost" + endpoint, {
              method: "POST",
              headers: { "content-type": type },
              body: JSON.stringify({ workspaceId: "p", root, ...fields }),
            }),
          );
        expect((await call({ action: "branches" }, "text/plain")).status).toBe(403);
        expect((await call({ action: "branches", workspaceId: "unknown" })).status).toBe(404);
        expect((await call({ action: "branches", root: dirname(root) })).status).toBe(409);
        expect(await (await call({ action: "branches" })).json()).toEqual({
          branches: ["HEAD", "main"],
        });
        const branch = "topic/test";
        const response = await call({ action: "create", base: "main", branch });
        expect(response.status).toBe(201);
        const { path } = (await response.json()) as { path: string };
        expect(dirname(path)).toBe(dirname(root));
        expect(await realpath(path)).toBe(path);
        const remove = { action: "remove", branch, path, confirm: branch };
        expect((await call({ ...remove, confirm: "wrong" })).status).toBe(409);
        expect((await call({ ...remove, path: root })).status).toBe(409);
        items.push({ cwd: join(path, "src") });
        expect((await call(remove)).status).toBe(409);
        items.pop();
        items.push({ cwd: root, projections: { values: { workingDirectory: path } } });
        expect((await call(remove)).status).toBe(409);
        items.pop();
        projects.set("linked", path);
        expect((await call(remove)).status).toBe(409);
        projects.delete("linked");
        expect(await (await call(remove)).json()).toEqual({ removed: true });
        expect(git("branch", "--list", branch)).toBe(branch);
      } finally {
        await ctx.fiber.dispose();
      }
      expect(routes.size).toBe(0);
    }),
);

gitTest("creates from local or remote refs without hooks and removes only the checkout", () =>
  fixture(async (root, git) => {
    git("update-ref", "refs/remotes/origin/test", "HEAD");
    git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/test");
    git("commit", "--allow-empty", "-m", "later");
    const hook = join(root, ".git", "hooks", "post-checkout");
    await writeFile(hook, "#!/bin/sh\necho invoked > hook-ran\nexit 1\n", { mode: 0o755 });
    expect(await branches(root, signal)).toEqual(["HEAD", "main", "origin/test"]);
    const branch = "feature/new";
    const { path } = await createTree(root, branch, "origin/test", signal);
    expect(dirname(path)).toBe(dirname(root));
    expect(git("-C", path, "rev-parse", "HEAD")).toBe(git("rev-parse", "HEAD~1"));
    expect(git("-C", path, "branch", "--show-current")).toBe(branch);
    const rows = await listWorktrees([{ workspaceId: "repo", path: root }], signal);
    expect(rows.find((row) => row.path === path)?.managed).toBe(true);
    await expect(access(join(path, "hook-ran"))).rejects.toThrow();
    await removeTree(root, path, branch, signal);
    await expect(access(path)).rejects.toThrow();
    expect(git("branch", "--list", branch)).toBe(branch);
  }),
);

gitTest("rejects paths, branch expressions, duplicate branches and unmanaged checkouts", () =>
  fixture(async (root, git) => {
    for (const branch of ["-B", "main", "bad name", "@{-1}", "../outside", "HEAD"])
      await expect(createTree(root, branch, "HEAD", signal)).rejects.toThrow();
    await expect(createTree(root, "okay", "HEAD~1", signal)).rejects.toThrow();
    const other = join(dirname(root), "other");
    git("worktree", "add", "-b", "different", other);
    for (const path of [root, other, dirname(root)])
      await expect(removeTree(root, path, "different", signal)).rejects.toThrow();
    expect(git("branch", "--show-current")).toBe("main");
    expect(await readFile(join(other, "tracked"), "utf8")).toBe("initial");
  }),
);

gitTest("protects stale, locked, tracked, untracked, ignored and assume-unchanged content", () =>
  fixture(async (root, git) => {
    const { path } = await createTree(root, "safe", "main", signal);
    const cleanup = () => removeTree(root, path, "safe", signal);
    await expect(removeTree(root, path, "wrong", signal)).rejects.toThrow();
    await expect(
      removeTree(root, `${path}/../${basename(path)}`, "safe", signal),
    ).rejects.toThrow();
    git("worktree", "lock", path);
    await expect(cleanup()).rejects.toThrow("locked");
    git("worktree", "unlock", path);
    for (const name of ["untracked", "ignored"]) {
      const file = join(path, name);
      await writeFile(file, "important");
      await expect(cleanup()).rejects.toThrow("local changes");
      expect(await readFile(file, "utf8")).toBe("important");
      if (
        (await realpath(file)) === file &&
        dirname(file) === path &&
        dirname(path) === dirname(root)
      )
        await rm(file);
    }
    await writeFile(join(path, "tracked"), "replacement");
    await expect(cleanup()).rejects.toThrow("local changes");
    git("-C", path, "update-index", "--assume-unchanged", "tracked");
    await expect(cleanup()).rejects.toThrow("index");
    expect(await readFile(join(path, "tracked"), "utf8")).toBe("replacement");
  }),
);

gitTest("refuses Git submodules and ignores worktrees with a changed branch", () =>
  fixture(async (root, git) => {
    const { path } = await createTree(root, "feature", "HEAD", signal);
    git("-C", path, "switch", "-c", "renamed");
    await expect(removeTree(root, path, "renamed", signal)).rejects.toThrow();
    git("-C", path, "switch", "feature");
    git(
      "-C",
      path,
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${git("rev-parse", "HEAD")},nested`,
    );
    await expect(removeTree(root, path, "feature", signal)).rejects.toThrow("submodules");
  }),
);
