export type Direction = "right" | "down";
export type LayoutNode = { kind: "leaf"; id: string } | Branch;
interface Branch {
  kind: "split";
  id: string;
  direction: Direction;
  ratio: number;
  first: LayoutNode;
  second: LayoutNode;
}
export const clampRatio = (n: number) =>
  Number.isFinite(n) ? Math.min(0.75, Math.max(0.25, n)) : 0.5;
const leaf = (id: string): LayoutNode => ({ kind: "leaf", id });
function nodes(node: LayoutNode): LayoutNode[] {
  return node.kind === "leaf" ? [node] : [node, ...nodes(node.first), ...nodes(node.second)];
}

/** Only non-primary membership is stored. Unknown resources always remain accessible in main. */
export class Panes {
  root = leaf("main");
  owners = new Map<string, string>();
  selected = new Map<string, string>();
  ids() {
    return nodes(this.root)
      .filter((n) => n.kind === "leaf" && n.id !== "main")
      .map((n) => n.id);
  }
  parent(id: string) {
    return nodes(this.root).find(
      (n): n is Branch => n.kind === "split" && (n.first.id === id || n.second.id === id),
    );
  }
  resize(id: string, ratio: number, direction?: Direction) {
    const branch = nodes(this.root).find((n) => n.id === id);
    if (branch?.kind !== "split") return;
    this.replace(id, {
      ...branch,
      ratio: clampRatio(ratio),
      direction: direction ?? branch.direction,
    });
  }
  private replace(id: string, next: LayoutNode) {
    function visit(n: LayoutNode): LayoutNode {
      return n.id === id
        ? next
        : n.kind === "leaf"
          ? n
          : { ...n, first: visit(n.first), second: visit(n.second) };
    }
    this.root = visit(this.root);
  }
  add(at: string, direction: Direction, ratio = 0.5) {
    const all = nodes(this.root);
    if (!all.some((n) => n.kind === "leaf" && n.id === at)) return;
    let i = 1;
    while (all.some((n) => n.id === `p${i}` || n.id === `s${i}`)) i++;
    const id = `p${i}`;
    this.replace(at, {
      kind: "split",
      id: `s${i}`,
      direction,
      ratio,
      first: leaf(at),
      second: leaf(id),
    });
    return id;
  }
  put(key: string, pane: string) {
    this.owners.set(key, pane);
    this.selected.set(pane, key);
  }
  clean(keys: Set<string>) {
    for (const key of this.owners.keys()) if (!keys.has(key)) this.owners.delete(key);
    for (const id of this.ids()) {
      if (this.owners.get(this.selected.get(id) ?? "") === id) continue;
      const next = [...this.owners].find(([, owner]) => owner === id);
      if (next) {
        this.selected.set(id, next[0]);
        continue;
      }
      this.selected.delete(id);
      const parent = this.parent(id)!;
      this.replace(parent.id, parent.first.id === id ? parent.second : parent.first);
    }
  }
  toJSON() {
    return { root: this.root, owners: [...this.owners], selected: [...this.selected] };
  }
  static restore(data: Record<string, unknown>, allowed: Set<string>) {
    const panes = new Panes();
    if (!data.panes) {
      if (Array.isArray(data.side)) {
        const ids = data.side.filter(
          (id): id is string => typeof id === "string" && allowed.has(id),
        );
        if (ids.length) {
          const pane = panes.add(
            "main",
            data.direction === "down" ? "down" : "right",
            clampRatio(Number(data.ratio ?? 0.5)),
          )!;
          for (const id of ids) panes.put(id, pane);
          panes.selected.set(pane, ids.find((id) => id === data.sideActive) ?? ids[0]!);
        }
      }
      return panes;
    }
    const saved = data.panes as ReturnType<Panes["toJSON"]>;
    const seen = new Set<string>();
    function parse(n: LayoutNode, depth = 0): LayoutNode {
      if (depth > 64 || !n || typeof n.id !== "string" || seen.has(n.id))
        throw Error("Invalid layout");
      seen.add(n.id);
      if (n.kind === "leaf" && /^(main|p\d+)$/.test(n.id)) return leaf(n.id);
      if (n.kind !== "split" || !/^s\d+$/.test(n.id)) throw Error("Invalid split");
      return {
        kind: "split",
        id: n.id,
        direction: n.direction === "down" ? "down" : "right",
        ratio: clampRatio(n.ratio),
        first: parse(n.first, depth + 1),
        second: parse(n.second, depth + 1),
      };
    }
    try {
      panes.root = parse(saved.root);
      if (nodes(panes.root).find((n) => n.kind === "leaf")?.id !== "main") return new Panes();
      const valid = new Set(panes.ids());
      for (const [key, id] of saved.owners)
        if (allowed.has(key) && valid.has(id)) panes.owners.set(key, id);
      for (const [id, key] of saved.selected)
        if (panes.owners.get(key) === id) panes.selected.set(id, key);
      panes.clean(allowed);
      return panes;
    } catch {
      return new Panes();
    }
  }
}

/** Per-checkout navigation references open tabs, never recreates processes or closed views. */
export class Navigation {
  private path: string[] = [];
  private index = -1;
  visit(key: string) {
    if (this.path[this.index] === key) return;
    this.path = this.path.slice(0, this.index + 1);
    this.path.push(key);
    if (this.path.length > 100) this.path.shift();
    this.index = this.path.length - 1;
  }
  step(delta: 1 | -1, valid: (key: string) => boolean, apply = false) {
    for (let i = this.index + delta; i >= 0 && i < this.path.length; i += delta) {
      const key = this.path[i]!;
      if (key === this.path[this.index] || !valid(key)) continue;
      if (apply) this.index = i;
      return key;
    }
  }
}
