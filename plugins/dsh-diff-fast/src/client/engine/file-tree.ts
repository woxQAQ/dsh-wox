/**
 * Directory-organized file tree model derived from a loaded diff's file list.
 *
 * Mirrors Forge's compacted directory-first layout:
 * - Directories sort before files at each level (stable lexical order).
 * - Single-child directory chains (`src` -> `client` -> `engine`) compact into
 *   one node (`src/client/engine`) while preserving full directory paths.
 * - Filtering matches both `path` and `previousPath`, keeping ancestor chains
 *   intact without changing node identities.
 * - Viewed status bubbles up: a directory is considered viewed only when every
 *   descendant file is viewed.
 */

export interface FileTreeEntry {
  readonly path: string;
  readonly previousPath: string | null;
  readonly additions: number;
  readonly deletions: number;
  readonly binary: boolean;
}

export type FileTreeNode<T extends FileTreeEntry = FileTreeEntry> =
  | {
      readonly kind: "file";
      readonly path: string;
      readonly name: string;
      readonly file: T;
    }
  | {
      readonly kind: "directory";
      readonly path: string;
      readonly name: string;
      readonly children: readonly FileTreeNode<T>[];
    };

interface MutableDirectory<T extends FileTreeEntry> {
  path: string;
  name: string;
  directories: Map<string, MutableDirectory<T>>;
  files: T[];
}

function compareNames(a: { readonly name: string }, b: { readonly name: string }): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function finalizeDirectory<T extends FileTreeEntry>(
  directory: MutableDirectory<T>,
): FileTreeNode<T>[] {
  const dirs: FileTreeNode<T>[] = [];
  for (const child of directory.directories.values()) {
    let leaf = child;
    let compactedName = child.name;
    while (leaf.files.length === 0 && leaf.directories.size === 1) {
      for (const next of leaf.directories.values()) {
        compactedName += `/${next.name}`;
        leaf = next;
      }
    }
    dirs.push({
      kind: "directory",
      path: leaf.path,
      name: compactedName,
      children: finalizeDirectory(leaf),
    });
  }

  const files: FileTreeNode<T>[] = directory.files.map((file) => {
    const normalized = file.path.replace(/\\/g, "/");
    const cut = normalized.lastIndexOf("/");
    return {
      kind: "file",
      path: file.path,
      name: cut === -1 ? file.path : file.path.slice(cut + 1),
      file,
    };
  });

  dirs.sort(compareNames);
  files.sort(compareNames);
  return [...dirs, ...files];
}

/**
 * Build a compacted, directory-first tree from changed files.
 */
export function buildFileTree<T extends FileTreeEntry>(
  files: readonly T[],
): readonly FileTreeNode<T>[] {
  const root: MutableDirectory<T> = { path: "", name: "", directories: new Map(), files: [] };

  for (const file of files) {
    const segments = file.path.replace(/\\/g, "/").split("/").filter(Boolean);
    let dir = root;
    for (let i = 0; i < segments.length - 1; i += 1) {
      const seg = segments[i]!;
      let child = dir.directories.get(seg);
      if (child === undefined) {
        child = {
          path: dir.path === "" ? seg : `${dir.path}/${seg}`,
          name: seg,
          directories: new Map(),
          files: [],
        };
        dir.directories.set(seg, child);
      }
      dir = child;
    }
    dir.files.push(file);
  }

  return finalizeDirectory(root);
}

/**
 * Flatten a file tree into its depth-first display order so the diff viewport
 * and keyboard stepping align top-to-bottom with the directory tree.
 */
export function filesInTreeOrder<T extends FileTreeEntry>(
  nodes: readonly FileTreeNode<T>[],
): readonly T[] {
  const out: T[] = [];
  const walk = (list: readonly FileTreeNode<T>[]): void => {
    for (const node of list) {
      if (node.kind === "file") out.push(node.file);
      else walk(node.children);
    }
  };
  walk(nodes);
  return out;
}

/**
 * Keep files whose path or previousPath contains `query` (case-insensitive)
 * together with their ancestor directories.
 */
export function filterFileTree<T extends FileTreeEntry>(
  nodes: readonly FileTreeNode<T>[],
  query: string,
): readonly FileTreeNode<T>[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return nodes;

  const filterList = (list: readonly FileTreeNode<T>[]): FileTreeNode<T>[] => {
    const kept: FileTreeNode<T>[] = [];
    for (const node of list) {
      if (node.kind === "file") {
        const hitCurrent = node.path.toLowerCase().includes(needle);
        const hitPrev =
          node.file.previousPath !== null && node.file.previousPath.toLowerCase().includes(needle);
        if (hitCurrent || hitPrev) kept.push(node);
      } else {
        const children = filterList(node.children);
        if (children.length > 0) kept.push({ ...node, children });
      }
    }
    return kept;
  };

  return filterList(nodes);
}

/**
 * Collect the paths of viewed files and of directories whose descendant files
 * are all viewed.
 */
export function collectViewedTreePaths<T extends FileTreeEntry>(
  nodes: readonly FileTreeNode<T>[],
  viewedFiles: ReadonlySet<string>,
): ReadonlySet<string> {
  const done = new Set<string>();
  const visit = (node: FileTreeNode<T>): boolean => {
    if (node.kind === "file") {
      if (!viewedFiles.has(node.path)) return false;
      done.add(node.path);
      return true;
    }
    let allViewed = node.children.length > 0;
    for (const child of node.children) {
      if (!visit(child)) allViewed = false;
    }
    if (allViewed) done.add(node.path);
    return allViewed;
  };
  for (const node of nodes) visit(node);
  return done;
}
