import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { TreeStatus } from "../status.ts";
import { commonDir, discover, git } from "./worktrees.ts";

const execute = promisify(execFile);

// Match the literal fetch URL. Never honor a repository's host, proxy, command or URL rewrite.
export function githubRepo(remote: string) {
  const match =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([a-z0-9][a-z0-9-]*)\/([a-z0-9_.-]+?)\/?$/i.exec(
      remote,
    );
  if (!match) return;
  const name = match[2]!.replace(/\.git$/i, "");
  if (!name || /^\.+$/.test(name)) return;
  return `${match[1]}/${name}`;
}

export function pullRequest(
  repo: string,
  branch: string,
  rows: unknown,
): Pick<TreeStatus, "pr" | "prError"> {
  if (!Array.isArray(rows)) return { prError: "lookup-failed" };
  if (!rows.length) return {};
  const row = rows[0];
  if (
    !Number.isSafeInteger(row?.number) ||
    row.number < 1 ||
    typeof row.title !== "string" ||
    !["closed", "open"].includes(row.state) ||
    row.head?.ref !== branch ||
    typeof row.head?.repo?.full_name !== "string" ||
    row.head.repo.full_name.toLowerCase() !== repo.toLowerCase()
  )
    return { prError: "lookup-failed" };
  const url = `https://github.com/${repo}/pull/${row.number}`;
  if (typeof row.html_url !== "string" || row.html_url.toLowerCase() !== url.toLowerCase())
    return { prError: "lookup-failed" };
  return {
    pr: {
      url,
      number: row.number,
      title: row.title,
      state: row.merged_at ? "MERGED" : row.state.toUpperCase(),
      ...(typeof row.body === "string" && { body: row.body }),
    },
  };
}

async function lookup(
  path: string,
  branch: string,
  signal: AbortSignal,
): Promise<Pick<TreeStatus, "pr" | "prError">> {
  if (!branch) return { prError: "no-branch" };
  const remote = await git(path, ["config", "--local", "--get", "remote.origin.url"], signal).catch(
    () => "",
  );
  const repo = githubRepo(remote.replace(/\r?\n$/, ""));
  if (!repo) return { prError: "unsupported-remote" };
  const query = new URLSearchParams({
    head: `${repo.split("/")[0]}:${branch}`,
    state: "all",
    sort: "created",
    direction: "desc",
    per_page: "1",
  });
  try {
    const { stdout } = await execute(
      "gh",
      ["api", "--hostname", "github.com", "--method", "GET", `repos/${repo}/pulls?${query}`],
      {
        cwd: tmpdir(),
        signal,
        timeout: 12000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          SystemRoot: process.env.SystemRoot,
          APPDATA: process.env.APPDATA,
          XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
          GH_CONFIG_DIR: process.env.GH_CONFIG_DIR,
          GH_TOKEN: process.env.GH_TOKEN,
          GITHUB_TOKEN: process.env.GITHUB_TOKEN,
          GH_PROMPT_DISABLED: "1",
          GH_NO_UPDATE_NOTIFIER: "1",
        },
      },
    );
    return pullRequest(repo, branch, JSON.parse(stdout));
  } catch (error) {
    signal.throwIfAborted();
    return {
      prError:
        (error as NodeJS.ErrnoException).code === "ENOENT" ? "gh-unavailable" : "lookup-failed",
    };
  }
}

// A read-only status/diff can still invoke clean filters selected by .gitattributes.
async function disableFilters(path: string, signal: AbortSignal) {
  const config = await git(path, ["config", "--null", "--name-only", "--list"], signal);
  const filters = new Set<string>();
  for (const key of config.split("\0")) {
    const match = /^(filter\..+)\.(?:process|clean|required)$/s.exec(key);
    if (match) filters.add(match[1]!);
  }
  return [...filters].flatMap((name) => [
    "-c",
    `${name}.process=`,
    "-c",
    `${name}.clean=`,
    "-c",
    `${name}.required=false`,
  ]);
}

// Number of fixed fields before the filename for each porcelain v2 record.
const prefix: Record<string, number> = { 1: 8, 2: 9, u: 10, "?": 1 };

async function countLines(file: string, limit: number) {
  const expected = await lstat(file);
  if (
    !expected.isFile() ||
    !expected.size ||
    expected.size > limit ||
    (await realpath(file)) !== file
  )
    return;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (
      !info.isFile() ||
      info.dev !== expected.dev ||
      info.ino !== expected.ino ||
      !info.size ||
      info.size > limit
    )
      return;
    const buffer = Buffer.alloc(info.size);
    const { bytesRead } = await handle.read(buffer, 0, info.size, 0);
    let lines = 0;
    if (bytesRead === info.size && !buffer.subarray(0, 8000).includes(0)) {
      for (const byte of buffer) if (byte === 10) lines++;
      if (buffer.at(-1) !== 10) lines++;
    }
    return { size: info.size, lines };
  } finally {
    await handle.close();
  }
}

async function statistics(path: string, signal: AbortSignal) {
  const flags = await disableFilters(path, signal);
  const output = await git(
    path,
    [
      ...flags,
      "status",
      "--porcelain=v2",
      "-z",
      "--branch",
      "--untracked-files=all",
      "--ignore-submodules=dirty",
      "--find-renames",
    ],
    signal,
    12000,
  );
  const result: TreeStatus = { branch: "", files: 0, added: 0, deleted: 0, changes: [] };
  const records = output.split("\0");
  let unborn = false;
  const byPath = new Map<string, TreeStatus["changes"][number]>();
  for (let i = 0; i < records.length; i++) {
    const record = records[i]!;
    if (record.startsWith("# branch.head ")) {
      const head = record.slice(14);
      result.branch = head === "(detached)" ? "" : head;
    } else if (record === "# branch.oid (initial)") unborn = true;
    else if (record.startsWith("# branch.ab ")) {
      const [, ahead, behind] = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record) ?? [];
      if (ahead && behind) {
        result.ahead = Number(ahead);
        result.behind = Number(behind);
      }
    } else if (record && record[0] !== "#") {
      const fields = record.split(" ");
      const offset = prefix[fields[0]!];
      if (!offset) continue;
      const filename = fields.slice(offset).join(" ");
      if (record[0] === "2") i++;
      // An indexed removal can be followed by a new, untracked copy at the same path.
      const existing = byPath.get(filename);
      if (existing && record[0] === "?") {
        existing.status = "D?";
        continue;
      }
      const status = record[0] === "?" ? "??" : fields[1]!.replaceAll(".", " ");
      const change = { path: filename, status, added: 0, deleted: 0 };
      byPath.set(filename, change);
      result.changes.push(change);
    }
  }
  result.files = result.changes.length;
  if (!result.files) return result;
  const diff = await git(
    path,
    [
      ...flags,
      "diff",
      "--numstat",
      "-z",
      "--no-ext-diff",
      "--no-textconv",
      "--ignore-submodules=dirty",
      "--find-renames",
      unborn ? "--cached" : "HEAD",
      "--",
    ],
    signal,
    12000,
  );
  const stats = diff.split("\0");
  for (let i = 0; i < stats.length; i++) {
    const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(stats[i]!);
    if (!match) continue;
    // Renames have an empty path followed by two NUL-delimited names.
    if (!match[3]) i += 2;
    const filename = match[3] || stats[i]!;
    const change = byPath.get(filename);
    if (!change) continue;
    change.added = Number(match[1]) || 0;
    change.deleted = Number(match[2]) || 0;
  }
  // Git excludes untracked files from numstat. Limit I/O and never follow symlinks.
  let budget = 4 * 1024 * 1024,
    remaining = 200;
  for (const change of result.changes) {
    signal.throwIfAborted();
    if (change.status.endsWith("?") && remaining-- > 0 && budget > 0) {
      const file = join(path, change.path);
      try {
        const info = await countLines(file, budget);
        if (info) {
          budget -= info.size;
          change.added = info.lines;
        }
      } catch {
        signal.throwIfAborted();
      }
    }
    result.added += change.added;
    result.deleted += change.deleted;
  }
  return result;
}

const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
export function statusHandler(
  projects: () => { workspaceId: string; path: string }[],
  lifetime: AbortSignal,
) {
  return async (request: Request) => {
    if (request.method !== "POST" || new URL(request.url).search)
      return reply({ error: "Invalid request" }, 400);
    if (
      request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json" ||
      request.headers.get("sec-fetch-site") === "cross-site"
    )
      return reply({ error: "Expected same-origin JSON" }, 403);
    const signal = AbortSignal.any([request.signal, lifetime]);
    try {
      const text = await request.text();
      if (text.length > 16384) return reply({ error: "Request too large" }, 413);
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        return reply({ error: "Invalid JSON" }, 400);
      }
      if (
        typeof body?.workspaceId !== "string" ||
        typeof body.path !== "string" ||
        (body.pr !== undefined && typeof body.pr !== "boolean")
      )
        return reply({ error: "Invalid checkout" }, 400);
      const project = projects().find((p) => p.workspaceId === body.workspaceId);
      const row =
        project && (await discover(project.path, signal)).find((r) => r.path === body.path);
      if (
        !project ||
        !row ||
        (await realpath(row.path)) !== row.path ||
        (await commonDir(project.path, signal)) !== (await commonDir(row.path, signal))
      )
        return reply({ error: "Checkout unavailable" }, 404);
      const result = await statistics(row.path, signal);
      if (body.pr) Object.assign(result, await lookup(row.path, result.branch, signal));
      signal.throwIfAborted();
      return reply(result);
    } catch {
      return reply({ error: signal.aborted ? "Cancelled" : "Status unavailable" }, 409);
    }
  };
}
