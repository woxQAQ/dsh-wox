import { execFile } from "node:child_process";
import { lstat, realpath } from "node:fs/promises";
import { isAbsolute, join, normalize } from "node:path";
import { promisify } from "node:util";

const execute = promisify(execFile);
interface Project {
  workspaceId: string;
  path: string;
}
type Checkout = { path: string; branch: string; root: string; main: boolean };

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

async function discover(path: string, signal: AbortSignal): Promise<Checkout[]> {
  if (!isAbsolute(path)) return [];
  try {
    // Never discover a parent repository from a registered subdirectory.
    const marker = await lstat(join(path, ".git"));
    if (!marker.isFile() && !marker.isDirectory()) return [];
    const physical = normalize(await realpath(path));
    const { stdout } = await execute(
      "git",
      [
        "--no-pager",
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "worktree",
        "list",
        "--porcelain",
        "-z",
      ],
      {
        cwd: physical,
        signal,
        timeout: 4000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        // A host launched from a Git hook can inherit GIT_DIR, GIT_WORK_TREE, etc.
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          SystemRoot: process.env.SystemRoot,
          GIT_TERMINAL_PROMPT: "0",
        },
      },
    );
    const rows = parseCheckouts(stdout);
    if (!rows.some((row) => row.path === physical)) return [];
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
