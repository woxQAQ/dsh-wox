/** Parser for `gitGraph`. */

import type { CommitKind, Dir, GitCommit, GitDiagram } from "./ast.ts";
import { splitOnceWhitespace, unquote } from "./parse.ts";

function nameOf(rest: string): string {
  const trimmed = rest.trim();
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1);
    return end === -1 ? trimmed.slice(1) : trimmed.slice(1, end);
  }
  return trimmed.split(/\s+/u)[0] ?? "";
}

function parseAttr(s: string, key: string): string | undefined {
  let from = 0;
  while (from < s.length) {
    const at = s.indexOf(key, from);
    if (at === -1) return undefined;
    from = at + key.length;
    if (at > 0 && !/\s/u.test(s[at - 1]!)) continue;
    const afterKey = s.slice(from).trimStart();
    if (!afterKey.startsWith(":")) continue;
    const value = afterKey.slice(1).trimStart();
    if (value.startsWith('"')) {
      const end = value.indexOf('"', 1);
      return end === -1 ? value.slice(1) : value.slice(1, end);
    }
    return unquote(value.split(/\s+/u)[0] ?? "");
  }
  return undefined;
}

function makeCommit(
  rest: string,
  branch: number,
  parents: number[],
  defaultKind: CommitKind,
): GitCommit {
  const typeAttr = parseAttr(rest, "type");
  const kind: CommitKind =
    typeAttr === "REVERSE" ? "reverse" : typeAttr === "HIGHLIGHT" ? "highlight" : defaultKind;
  return {
    id: parseAttr(rest, "id"),
    branch,
    parents,
    tag: parseAttr(rest, "tag"),
    kind,
  };
}

export function parseGitDiagram(args: string, lines: string[]): GitDiagram | undefined {
  const dirArg = args.trim().replace(/:+$/u, "");
  const dir: Dir = dirArg === "TB" || dirArg === "TD" ? "down" : dirArg === "BT" ? "up" : "right";

  const branches: Array<{ name: string; order?: number | undefined; head?: number | undefined }> = [
    { name: "main" },
  ];
  const commits: GitCommit[] = [];
  let current = 0;

  const findBranch = (name: string): number => branches.findIndex((b) => b.name === name);

  for (const line of lines) {
    const [word, rest] = splitOnceWhitespace(line);
    switch (word) {
      case "commit": {
        const cur = branches[current]!;
        const parents = cur.head !== undefined ? [cur.head] : [];
        commits.push(makeCommit(rest, current, parents, "normal"));
        cur.head = commits.length - 1;
        break;
      }
      case "branch": {
        const name = nameOf(rest);
        if (name.length === 0 || findBranch(name) !== -1) break;
        const orderStr = parseAttr(rest, "order");
        const order = orderStr !== undefined ? Number(orderStr) : undefined;
        branches.push({
          name,
          order: order !== undefined && Number.isFinite(order) ? order : undefined,
          head: branches[current]!.head,
        });
        current = branches.length - 1;
        break;
      }
      case "checkout":
      case "switch": {
        const idx = findBranch(nameOf(rest));
        if (idx !== -1) current = idx;
        break;
      }
      case "merge": {
        const other = findBranch(nameOf(rest));
        if (other === -1) break;
        const otherHead = branches[other]!.head;
        if (otherHead === undefined) break;
        const cur = branches[current]!;
        const parents = cur.head !== undefined ? [cur.head, otherHead] : [otherHead];
        commits.push(makeCommit(rest, current, parents, "merge"));
        cur.head = commits.length - 1;
        break;
      }
      case "cherry-pick": {
        const sourceId = parseAttr(rest, "id");
        const source = sourceId !== undefined ? commits.findIndex((c) => c.id === sourceId) : -1;
        if (source === -1) break;
        const cur = branches[current]!;
        const parents = cur.head !== undefined ? [cur.head] : [];
        const c = makeCommit("", current, parents, "cherryPick");
        c.picked = source;
        c.tag = parseAttr(rest, "tag");
        commits.push(c);
        cur.head = commits.length - 1;
        break;
      }
      default:
        break;
    }
  }

  if (commits.length === 0) return undefined;

  const order = branches.map((_, i) => i);
  order.sort((a, b) => {
    const ka = branches[a]!.order ?? a;
    const kb = branches[b]!.order ?? b;
    return ka !== kb ? ka - kb : a - b;
  });
  const rank = new Array<number>(branches.length).fill(0);
  order.forEach((b, at) => {
    rank[b] = at;
  });
  for (const c of commits) {
    c.branch = rank[c.branch]!;
  }

  return {
    dir,
    branches: order.map((b) => branches[b]!.name),
    commits,
  };
}
