import { isAbsolute, relative, sep } from "node:path";
import { realpath } from "node:fs/promises";
import { branches, createTree, removeTree } from "./actions.ts";
import { listWorktrees } from "./worktrees.ts";

type Project = { workspaceId: string; path: string };
export type SessionLocation = {
  cwd?: string;
  projections?: { values?: { workingDirectory?: string | null } };
};
type Inputs = {
  projects: () => Project[];
  sessions: (signal: AbortSignal) => Promise<readonly SessionLocation[]>;
};
function within(root: string, candidate: string) {
  const rel = relative(root, candidate);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
}
async function occupied(path: string, dirs: string[]) {
  for (const dir of new Set(dirs)) {
    if (!isAbsolute(dir)) continue;
    if (within(path, dir) || within(path, await realpath(dir).catch(() => dir))) return true;
  }
  return false;
}
const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });
const reject = (error: string, status = 400) => reply({ error }, status);

/** All identifiers are resolved against the host registry, including on confirmation. */
export function lifecycle(input: Inputs, lifetime: AbortSignal, busy = new Set<string>()) {
  return async (request: Request) => {
    if (request.method !== "POST" || new URL(request.url).search) return reject("Invalid request");
    if (
      request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json" ||
      request.headers.get("sec-fetch-site") === "cross-site"
    )
      return reject("Expected same-origin JSON", 403);
    const text = await request.text();
    if (text.length > 16384) return reject("Request too large", 413);
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      return reject("Invalid JSON");
    }
    if (
      !body ||
      typeof body.workspaceId !== "string" ||
      typeof body.root !== "string" ||
      !["branches", "create", "remove"].includes(body.action)
    )
      return reject("Invalid worktree operation");
    const { workspaceId, action, branch, base, path, root } = body;
    const project = input.projects().find((p) => p.workspaceId === workspaceId);
    if (!project) return reject("Project unavailable", 404);
    const signal = AbortSignal.any([lifetime, request.signal]);
    const rows = await listWorktrees([project], signal);
    if (!rows.some((row) => row.root === root && row.path === project.path))
      return reject("Project checkout changed. Refresh worktrees.", 409);
    if (busy.has(root)) return reject("Another worktree operation is in progress", 409);
    busy.add(root);
    try {
      if (action === "branches") return reply({ branches: await branches(project.path, signal) });
      if (typeof branch !== "string" || !branch.trim()) return reject("Branch required");
      if (action === "create") {
        if (typeof base !== "string" || !base) return reject("Base branch required");
        return reply(await createTree(project.path, branch, base, signal), 201);
      }
      const target = rows.find((r) => r.path === path && r.branch === branch);
      if (!target || target.main || !target.managed || body.confirm !== branch)
        return reject("Cannot remove this worktree", 409);
      const sessions = await input.sessions(signal);
      const dirs = [
        ...input.projects().map((p) => p.path),
        ...sessions.flatMap((s) =>
          [s.cwd, s.projections?.values?.workingDirectory].filter(
            (v): v is string => typeof v === "string",
          ),
        ),
      ];
      if (await occupied(target.path, dirs))
        return reject("Worktree is registered or in use by a session", 409);
      await removeTree(project.path, target.path, branch, signal);
      return reply({ removed: true });
    } catch (error) {
      if (signal.aborted) return reject("Cancelled", 409);
      return reject(
        error instanceof Error ? error.message.slice(0, 500) : "Git operation failed",
        409,
      );
    } finally {
      busy.delete(root);
    }
  };
}
