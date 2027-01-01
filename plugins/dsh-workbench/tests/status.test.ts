import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { githubRepo, pullRequest, statusHandler } from "../src/host/status.ts";
import type { TreeStatus } from "../src/status.ts";

const gitTest = test.skipIf(!Bun.which("git"));
async function fixture(
  run: (
    root: string,
    git: (...args: string[]) => string,
    call: (data?: object) => Promise<Response>,
  ) => Promise<void>,
) {
  const base = await realpath(tmpdir());
  const temp = await mkdtemp(join(base, "dsh-status-"));
  const root = join(temp, "project");
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: "pipe",
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        HOME: temp,
        GIT_CONFIG_NOSYSTEM: "1",
      },
    }).trim();
  const handler = statusHandler(
    () => [{ workspaceId: "p", path: root }],
    new AbortController().signal,
  );
  const call = (data: object = {}) =>
    handler(
      new Request("http://example.invalid/status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: "p", path: root, ...data }),
      }),
    );
  try {
    await mkdir(root);
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "example@example.invalid");
    await run(root, git, call);
  } finally {
    if (dirname(temp) === base && basename(temp).startsWith("dsh-status-"))
      await rm(temp, { recursive: true, force: true });
  }
}

gitTest(
  "summarizes staged, unstaged, renamed, binary and untracked changes with tracking counts",
  () =>
    fixture(async (root, git, call) => {
      const tracked = join(root, "tracked");
      await writeFile(tracked, "a\nb\nc\n");
      await writeFile(join(root, "old"), "old");
      git("add", ".");
      git("commit", "-m", "base");
      git("branch", "upstream");
      git("branch", "--set-upstream-to=upstream");
      git("commit", "--allow-empty", "-m", "ahead");
      await writeFile(tracked, "a\nb\nx\n");
      git("add", "tracked");
      await writeFile(tracked, "a\nd\ne\nf\n");
      git("mv", "old", "new name");
      await writeFile(join(root, "blob"), Buffer.from([0, 9, 10]));
      await writeFile(join(root, " new\tname"), "a\nb");
      const reply = await call();
      expect(reply.status).toBe(200);
      expect(reply.headers.get("cache-control")).toBe("no-store");
      const result = (await reply.json()) as TreeStatus;
      expect(result).toMatchObject({
        branch: "main",
        files: 4,
        added: 5,
        deleted: 2,
        ahead: 1,
        behind: 0,
      });
      expect(result.changes).toContainEqual({
        path: "tracked",
        status: "MM",
        added: 3,
        deleted: 2,
      });
      expect(result.changes).toContainEqual({
        path: "new name",
        status: "R ",
        added: 0,
        deleted: 0,
      });
      expect(result.changes).toContainEqual({
        path: " new\tname",
        status: "??",
        added: 2,
        deleted: 0,
      });
      expect(result.changes).toContainEqual({ path: "blob", status: "??", added: 0, deleted: 0 });
    }),
);

gitTest("counts an indexed delete and untracked replacement once and limits new file reads", () =>
  fixture(async (root, git, call) => {
    await writeFile(join(root, "tracked"), "original");
    git("add", ".");
    git("commit", "-m", "base");
    git("rm", "--cached", "tracked");
    await writeFile(join(root, "tracked"), "a\nb");
    await writeFile(join(root, "big"), Buffer.alloc(4 * 1024 * 1024 + 1, 10));
    const result = (await (await call()).json()) as TreeStatus;
    expect(result).toMatchObject({ files: 2, added: 2, deleted: 1 });
    expect(result.changes).toContainEqual({ path: "tracked", status: "D?", added: 2, deleted: 1 });
  }),
);

gitTest("verifies worktree identity, ignores unsupported remotes and handles detached heads", () =>
  fixture(async (root, git, call) => {
    expect((await call({ path: dirname(root) })).status).toBe(404);
    expect((await call({ workspaceId: "other" })).status).toBe(404);
    expect((await call({ pr: "true" })).status).toBe(400);
    await writeFile(join(root, "new"), "hello");
    git("add", "new");
    expect(await (await call()).json()).toMatchObject({ branch: "main", files: 1, added: 1 });
    git("commit", "-m", "base");
    git("remote", "add", "origin", "https://github.com.invalid/owner/name.git");
    const path = join(dirname(root), "linked");
    git("worktree", "add", "-b", "test/linked", path);
    await writeFile(join(path, "file"), "text");
    expect(await (await call({ path, pr: true })).json()).toMatchObject({
      branch: "test/linked",
      files: 1,
      prError: "unsupported-remote",
    });
    expect(await (await call()).json()).toEqual({
      branch: "main",
      files: 0,
      added: 0,
      deleted: 0,
      changes: [],
    });
    git("switch", "--detach");
    expect(await (await call({ pr: true })).json()).toMatchObject({
      branch: "",
      prError: "no-branch",
    });
  }),
);

gitTest(
  "status cannot launch configured filesystem monitors, external diffs or clean filters",
  () =>
    fixture(async (root, git, call) => {
      await writeFile(join(root, "file"), "v1");
      git("add", ".");
      git("commit", "-m", "base");
      await writeFile(join(root, "file"), "v2\nextra");
      await writeFile(join(root, ".gitattributes"), "file filter=custom diff=external\n");
      for (const key of ["filter.custom.clean", "diff.external.command", "core.fsmonitor"])
        git("config", key, "echo invoked > executed");
      expect(await (await call()).json()).toMatchObject({ files: 2, added: 3, deleted: 1 });
      await expect(access(join(root, "executed"))).rejects.toThrow();
    }),
);

test("PR association allows only a canonical GitHub origin and matching head and PR link", () => {
  for (const url of [
    "https://github.com/Org/repo.git",
    "git@github.com:Org/repo.git",
    "ssh://git@github.com/Org/repo",
  ])
    expect(githubRepo(url)).toBe("Org/repo");
  for (const url of [
    "https://github.com@evil.invalid/org/repo",
    "https://github.com/../repo",
    "https://github.com/org/..",
    "https://github.com/org/repo#bad",
    "git@other:org/repo",
    "./local",
  ])
    expect(githubRepo(url)).toBeUndefined();
  const row = {
    head: { repo: { full_name: "org/repo" }, ref: "topic" },
    title: "Review",
    number: 42,
    html_url: "https://github.com/org/repo/pull/42",
    body: "details",
    state: "closed",
    merged_at: "date",
  };
  const parse = (r: object) => pullRequest("org/repo", "topic", [r]);
  expect(parse(row)).toEqual({
    pr: { number: 42, title: "Review", state: "MERGED", body: "details", url: row.html_url },
  });
  expect(parse({ ...row, html_url: "https://evil.invalid" })).toEqual({ prError: "lookup-failed" });
  expect(parse({ ...row, head: { ...row.head, ref: "different" } })).toEqual({
    prError: "lookup-failed",
  });
  expect(pullRequest("org/repo", "topic", [])).toEqual({});
});
