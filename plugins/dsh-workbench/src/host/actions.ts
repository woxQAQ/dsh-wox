import { randomBytes } from "node:crypto";
import { lstat, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { adminDir, commonDir, discover, git, markerName, markerValue } from "./worktrees.ts";

async function checkout(project: string, signal: AbortSignal) {
  const rows = await discover(project, signal);
  if (!rows.length) throw Error("The registered project is not an available Git checkout");
  return rows;
}

// Resolve menu entries directly to object IDs. Never pass a user-supplied revision
// expression or an ambiguous short branch name to `git worktree add`.
async function bases(project: string, signal: AbortSignal) {
  const refs = new Map<string, string>();
  const output = await git(
    project,
    [
      "for-each-ref",
      "--format=%(refname)%00%(objectname)%00%(symref)",
      "refs/heads",
      "refs/remotes",
    ],
    signal,
  );
  refs.set("HEAD", "HEAD");
  for (const line of output.split("\n")) {
    const [ref, oid, symbolic] = line.split("\0");
    if (!ref || !oid || symbolic || !/^refs\/(heads|remotes)\//.test(ref)) continue;
    const short = ref.replace(/^refs\/(heads|remotes)\//, "");
    refs.set(refs.has(short) ? ref : short, oid);
  }
  return refs;
}

export async function branches(project: string, signal: AbortSignal): Promise<string[]> {
  await checkout(project, signal);
  return [...(await bases(project, signal)).keys()];
}

export async function createTree(
  project: string,
  branch: string,
  base: string,
  signal: AbortSignal,
): Promise<{ path: string }> {
  const rows = await checkout(project, signal);
  const root = rows[0]!.root;
  if (
    !branch ||
    branch.startsWith("-") ||
    branch.startsWith("refs/") ||
    branch.includes("@{") ||
    branch === "HEAD" ||
    branch.includes("\0")
  )
    throw Error("Invalid Git branch name");
  const checked = await git(project, ["check-ref-format", "--branch", branch], signal);
  if (checked.replace(/\n$/, "") !== branch) throw Error("Invalid Git branch name");
  const source = (await bases(project, signal)).get(base);
  if (!source) throw Error("Select an available local or remote branch");
  const commit = (
    await git(project, ["rev-parse", "--verify", "--end-of-options", `${source}^{commit}`], signal)
  ).trim();
  if (!/^[a-f0-9]{40,64}$/.test(commit)) throw Error("Cannot resolve base commit");
  const label = (value: string) => value.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 48) || "tree";
  const path = join(
    dirname(root),
    `${label(basename(root))}-dsh-${label(branch)}-${randomBytes(8).toString("hex")}`,
  );
  const common = await commonDir(project, signal);
  await git(
    project,
    ["worktree", "add", "--no-track", "-b", branch, "--", path, commit],
    signal,
    120000,
  );
  // Keep the checkout intact on metadata failure. It remains discoverable but
  // can only be removed manually until ownership has been established.
  const row = { root, path, branch, main: false };
  const admin = await adminDir(row, common);
  await writeFile(join(admin, markerName), markerValue(row), { flag: "wx", mode: 0o600 });
  return { path };
}

export async function removeTree(
  project: string,
  path: string,
  branch: string,
  signal: AbortSignal,
): Promise<void> {
  const verify = async () => {
    const rows = await checkout(project, signal);
    const row = rows.find((row) => row.path === path);
    if (
      !isAbsolute(path) ||
      !row?.managed ||
      row.main ||
      !branch ||
      branch !== row.branch ||
      (await realpath(path)) !== path ||
      (await realpath(project)) === path
    )
      throw Error("Only an unchanged workbench-managed linked checkout can be removed");
    const admin = await adminDir(row, await commonDir(project, signal));
    const locked = await lstat(join(admin, "locked")).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    });
    if (locked) throw Error("This checkout is locked");
  };
  await verify();
  const superproject = await git(path, ["rev-parse", "--show-superproject-working-tree"], signal);
  const index = await git(path, ["ls-files", "--stage", "-v", "-z"], signal, 30000);
  // Git status can skip assume-unchanged and sparse files. Refuse these indexes
  // rather than losing edits which would otherwise be invisible to cleanup.
  if (superproject || index.split("\0").some((s) => s.startsWith("H 160000 ")))
    throw Error("Cannot remove a checkout with submodules");
  if (index.split("\0").some((s) => s && !s.startsWith("H ")))
    throw Error("Cannot verify all files in this index");
  const changes = await git(
    path,
    [
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--ignored=matching",
      "--ignore-submodules=none",
    ],
    signal,
    30000,
  );
  if (changes) throw Error("This checkout contains local changes, untracked or ignored files");
  await verify();
  await git(project, ["worktree", "remove", "--", path], signal, 120000);
}
