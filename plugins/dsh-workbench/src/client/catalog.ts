import type { WorkspaceRef } from "../../../_shared/workbench.ts";

export interface Checkout {
  managed?: boolean;
  workspaceId: string;
  path: string;
  root: string;
  branch: string;
  main: boolean;
}

export interface TreeWorkspace extends WorkspaceRef {
  git?: boolean;
  managed?: boolean;
  projectTitle: string;
  root: string;
  branch: string;
  main: boolean;
  sessionIds: string[];
  projectPath: string;
  registrationId?: string;
}

interface Registration {
  workspaceId: string;
  path: string;
  title?: string;
  sessionIds: readonly string[];
}

// The UI may be on a different platform from the host. Preserve the original
// spelling for commands and only normalize keys used for comparisons.
function key(path: string) {
  const windows = /^[A-Za-z]:[\\/]|^\\\\/.test(path);
  const value = windows ? path.replaceAll("\\", "/").toLowerCase() : path;
  return value.replace(/\/+$/, "") || "/";
}

function contains(root: string, path: string) {
  return path === root || path.startsWith(root === "/" ? "/" : `${root}/`);
}

interface Project {
  registrations: Registration[];
  checkouts: Map<string, Checkout>;
}

/** Group DSH registrations by Git repository, then partition each project's sessions by checkout. */
export function catalog(
  items: readonly Registration[],
  sessions: Readonly<
    Record<
      string,
      { cwd?: string; projectionValues?: { workingDirectory?: string | null } } | undefined
    >
  >,
  archived: readonly string[],
  trees: readonly Checkout[],
): TreeWorkspace[] {
  const byRegistration = new Map<string, Checkout[]>();
  for (const tree of trees) {
    if (!tree.path || !tree.root) continue;
    const rows = byRegistration.get(tree.workspaceId) ?? [];
    rows.push(tree);
    byRegistration.set(tree.workspaceId, rows);
  }

  // Only trust a discovery result if the host enumerated the registered
  // checkout itself. A record can outlive a change of the default directory.
  const discovered = new Map<string, Checkout>();
  for (const item of items) {
    const rows = byRegistration.get(item.workspaceId) ?? [];
    const local = rows.find((row) => key(row.path) === key(item.path));
    if (!local) continue;
    for (const row of rows) {
      if (key(row.root) === key(local.root)) discovered.set(key(row.path), row);
    }
  }
  const projects = new Map<string, Project>();
  for (const item of items) {
    const directory = key(item.path);
    const local = discovered.get(directory);
    const projectKey = local ? `git:${key(local.root)}` : `dsh:${item.workspaceId}`;
    const project: Project = projects.get(projectKey) ?? {
      registrations: [],
      checkouts: new Map(),
    };
    projects.set(projectKey, project);
    project.registrations.push(item);
    if (!local) {
      project.checkouts.set(directory, {
        workspaceId: item.workspaceId,
        root: item.path,
        path: item.path,
        branch: "",
        main: true,
      });
    }
  }
  for (const [path, row] of discovered)
    projects.get(`git:${key(row.root)}`)?.checkouts.set(path, row);

  const result: TreeWorkspace[] = [];
  const assigned = new Set(archived);
  for (const { registrations, checkouts } of projects.values()) {
    const rows = [...checkouts.values()].sort((a, b) => Number(b.main) - Number(a.main));
    const root = rows[0]!.root;
    // Manual sidebar reordering must not change the storage key of a project.
    const ordered = [...registrations].sort((a, b) => a.workspaceId.localeCompare(b.workspaceId));
    const owner = ordered.find((r) => key(r.path) === key(root)) ?? ordered[0]!;
    const projectTitle = owner.title || root.split(/[\\/]/).filter(Boolean).at(-1) || root;
    const workspaces = rows.map((row): TreeWorkspace => {
      const registered = ordered.find((r) => key(r.path) === key(row.path));
      return {
        id: owner.workspaceId,
        ...(discovered.has(key(row.path)) && { git: true }),
        ...(row.managed && { managed: true }),
        projectPath: owner.path,
        projectTitle,
        path: row.path,
        root,
        branch: row.branch,
        main: row.main,
        sessionIds: [],
        ...(registered && { registrationId: registered.workspaceId }),
      };
    });
    result.push(...workspaces);
    const paths = workspaces
      .map((workspace) => ({ path: key(workspace.path), workspace }))
      .sort((a, b) => b.path.length - a.path.length);
    const locate = (directory: string) => {
      const cwd = key(directory);
      return paths.find((entry) => contains(entry.path, cwd))?.workspace;
    };
    for (const item of registrations) {
      const fallback = locate(item.path) ?? workspaces[0]!;
      for (const id of item.sessionIds) {
        if (assigned.has(id)) continue;
        assigned.add(id);
        const cwd = sessions[id]?.projectionValues?.workingDirectory ?? sessions[id]?.cwd;
        const workspace = (cwd && locate(cwd)) || fallback;
        workspace.sessionIds.push(id);
      }
    }
  }
  return result;
}
