import { execFile } from "node:child_process";
import { lstat, realpath, readFile } from "node:fs/promises";
import { devNull } from "node:os";
import { isAbsolute, join, normalize, dirname, resolve, basename } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
interface Project {
  workspaceId: string;
  path: string;
}
export type Checkout = {
  path: string;
  branch: string;
  root: string;
  main: boolean;
  managed?: boolean;
};

export async function git(cwd: string, args: string[], signal: AbortSignal, timeout = 4000) {
  signal.throwIfAborted();
  const { stdout } = await execute(
    "git",
    [
      "--no-pager",
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      `core.hooksPath=${devNull}`,
      "-c",
      "submodule.recurse=false",
      "-c",
      "core.untrackedCache=false",
      ...args,
    ],
    {
      cwd,
      signal,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
      // A host launched from a Git hook can inherit GIT_DIR, GIT_WORK_TREE, etc.
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        SystemRoot: process.env.SystemRoot,
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
      },
    },
  );
  return stdout;
}

export const markerName = "dsh-workbench-v1";
export function markerValue({ root, path, branch }: Checkout) {
  return JSON.stringify({ root, path, branch });
}

// The marker lives outside the working tree, so a checkout cannot track it.
// Check both directions of Git's link, including worktree.useRelativePaths.
export async function adminDir(row: Checkout, common: string) {
  const dot = join(row.path, ".git");
  if (
    row.main ||
    !row.branch ||
    (await realpath(row.path)) !== row.path ||
    !(await lstat(dot)).isFile()
  )
    throw Error("Expected a linked checkout");
  const link = await readFile(dot, "utf8");
  if (!link.startsWith("gitdir: ")) throw Error("Missing checkout metadata");
  const admin = resolve(row.path, link.slice(8).replace(/\r?\n$/, ""));
  if (dirname(admin) !== join(common, "worktrees") || (await realpath(admin)) !== admin)
    throw Error("Unexpected checkout metadata path");
  const back = await readFile(join(admin, "gitdir"), "utf8");
  if (resolve(admin, back.replace(/\r?\n$/, "")) !== dot) throw Error("Checkout metadata mismatch");
  return admin;
}

export async function commonDir(project: string, signal: AbortSignal) {
  return realpath(
    (
      await git(project, ["rev-parse", "--path-format=absolute", "--git-common-dir"], signal)
    ).replace(/\r?\n$/, ""),
  );
}

async function managed(row: Checkout, common: string) {
  if (
    row.main ||
    !row.branch ||
    !/^.+-dsh-[a-zA-Z0-9._-]+-[a-f0-9]{16}$/.test(basename(row.path)) ||
    dirname(row.root) !== dirname(row.path)
  )
    return false;
  try {
    const file = join(await adminDir(row, common), markerName);
    const info = await lstat(file);
    return (
      info.isFile() && info.size < 65536 && (await readFile(file, "utf8")) === markerValue(row)
    );
  } catch {
    return false;
  }
}

// Git lists the primary checkout first. NUL delimiters preserve spaces, quotes and
// newlines in paths, including on hosts with core.quotePath enabled.
export function parseCheckouts(output: string): Checkout[] {
  const result: Checkout[] = [];
  let root = "";
  for (const [index, record] of output.split("\0\0").entries()) {
    const [head, ...fields] = record.split("\0");
    if (!head?.startsWith("worktree ")) continue;
    const path = normalize(head.slice("worktree ".length));
    if (!isAbsolute(path) || path.includes("\uFFFD")) continue;
    if (index === 0) root = path;
    if (!root || fields.some((x) => x === "bare" || x === "prunable" || x.startsWith("prunable ")))
      continue;
    const branch =
      fields.find((x) => x.startsWith("branch refs/heads/"))?.slice("branch refs/heads/".length) ??
      "";
    result.push({ root, path, branch, main: index === 0 });
  }
  return result;
}

export async function discover(path: string, signal: AbortSignal): Promise<Checkout[]> {
  if (!isAbsolute(path)) return [];
  try {
    // Never discover a parent repository from a registered subdirectory.
    const marker = await lstat(join(path, ".git"));
    if (!marker.isFile() && !marker.isDirectory()) return [];
    const physical = normalize(await realpath(path));
    const stdout = await git(physical, ["worktree", "list", "--porcelain", "-z"], signal);
    const rows = parseCheckouts(stdout);
    if (!rows.some((row) => row.path === physical)) return [];
    if (rows.length > 1) {
      const common = await commonDir(physical, signal);
      for (const row of rows) if (await managed(row, common)) row.managed = true;
    }
    return rows;
  } catch {
    signal.throwIfAborted();
    // Unavailable projects, missing Git and dubious ownership stay on the native path.
    return [];
  }
}

export async function listWorktrees(projects: readonly Project[], signal: AbortSignal) {
  const paths = [...new Set(projects.map((project) => project.path))];
  const byPath = new Map<string, Checkout[]>();
  const queue = paths.values();
  async function worker() {
    for (const path of queue) {
      signal.throwIfAborted();
      byPath.set(path, await discover(path, signal));
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, paths.length) }, worker));
  signal.throwIfAborted();
  return projects.flatMap(
    ({ workspaceId, path }) => byPath.get(path)?.map((row) => ({ workspaceId, ...row })) ?? [],
  );
}
