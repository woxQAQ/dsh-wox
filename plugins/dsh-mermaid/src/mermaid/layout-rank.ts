/**
 * Sugiyama layered graph layout ported from Winc's `winc-typeset/src/diagram/rank.rs`.
 *
 * Phases:
 * 1. Cycle removal (DFS back-edge reversal)
 * 2. Longest-path rank assignment + source pulling
 * 3. Dummy node insertion for multi-rank edges and edge labels + subgraph border columns
 * 4. Crossing minimization (24 rounds of barycenter + adjacent transpose respecting subgraph blocks)
 * 5. Horizontal coordinate assignment + subgraph border vertical alignment
 * 6. Vertical rank coordinate assignment + subgraph bounding boxes
 */

import type { Dir, FlowDiagram } from "./ast.ts";
import type { Label, Point } from "./scene.ts";

export interface Row {
  readonly center: number;
  readonly top: number;
  readonly bottom: number;
  readonly clear: readonly [number, number];
}

export interface Route {
  readonly points: Point[];
  readonly label?: Point | undefined;
  readonly group?: number | undefined;
}

export interface Plan {
  readonly centers: Point[];
  readonly routes: Array<Route | undefined>;
  readonly boxes: Array<[number, number, number, number]>;
  readonly rows: Row[];
  readonly cross: number;
  readonly along: number;
}

export function placePoint(plan: Plan, p: Point, dir: Dir): Point {
  const [c, a] = p;
  switch (dir) {
    case "down":
      return [c, a];
    case "up":
      return [c, plan.along - a];
    case "right":
      return [a, c];
    case "left":
      return [plan.along - a, c];
  }
}

const SETTLED = 0.01;

type VertexKind =
  | { readonly type: "real" }
  | { readonly type: "dummy" }
  | { readonly type: "left"; readonly group: number }
  | { readonly type: "right"; readonly group: number };

interface Vertex {
  readonly cross: number;
  readonly along: number;
  readonly rank: number;
  readonly up: number[];
  readonly down: number[];
  readonly kind: VertexKind;
  readonly group: number | undefined;
}

function isBorder(v: Vertex): boolean {
  return v.kind.type === "left" || v.kind.type === "right";
}

interface Chain {
  readonly edge: number;
  readonly points: number[];
  readonly labelAt: number | undefined;
  readonly group: number | undefined;
}

class GroupTree {
  readonly parent: Array<number | undefined>;
  readonly children: number[][];
  readonly home: Array<number | undefined>;

  constructor(f: FlowDiagram) {
    const g = f.groups.length;
    const memberSets = f.groups.map((grp) => new Set(grp.members));
    const len = (h: number) => f.groups[h]!.members.length;
    const inside = (a: number, b: number) =>
      f.groups[a]!.members.every((m) => memberSets[b]!.has(m));
    const outer = (b: number, a: number) => len(b) > len(a) || (len(b) === len(a) && b < a);

    this.parent = Array.from({ length: g }, (_, a) => {
      let best: number | undefined;
      for (let b = 0; b < g; b += 1) {
        if (b === a || !outer(b, a) || !inside(a, b)) continue;
        if (best === undefined || len(b) < len(best) || (len(b) === len(best) && b > best)) {
          best = b;
        }
      }
      return best;
    });

    this.children = Array.from({ length: g + 1 }, () => []);
    for (let a = 0; a < g; a += 1) {
      const p = this.parent[a];
      this.children[p ?? g]!.push(a);
    }

    this.home = Array.from({ length: f.nodes.length }, (_, v) => {
      let best: number | undefined;
      for (let h = 0; h < g; h += 1) {
        if (!memberSets[h]!.has(v)) continue;
        if (best === undefined || len(h) < len(best) || (len(h) === len(best) && h > best)) {
          best = h;
        }
      }
      return best;
    });
  }

  path(g: number | undefined): number[] {
    const res: number[] = [];
    let cur = g;
    while (cur !== undefined) {
      res.push(cur);
      cur = this.parent[cur];
    }
    res.reverse();
    return res;
  }

  common(a: number | undefined, b: number | undefined): number | undefined {
    const pa = this.path(a);
    const pb = this.path(b);
    let last: number | undefined;
    const limit = Math.min(pa.length, pb.length);
    for (let i = 0; i < limit; i += 1) {
      if (pa[i] !== pb[i]) break;
      last = pa[i];
    }
    return last;
  }
}

function arrange(
  layer: readonly number[],
  key: readonly number[],
  vs: readonly Vertex[],
  tree: GroupTree,
  rankOf?: readonly number[],
): number[] {
  const root = tree.children.length - 1;
  const direct: number[][] = Array.from({ length: root + 1 }, () => []);
  const borders: Array<[number | undefined, number | undefined]> = Array.from(
    { length: root },
    () => [undefined, undefined],
  );
  for (const v of layer) {
    const kind = vs[v]!.kind;
    if (kind.type === "left") borders[kind.group]![0] = v;
    else if (kind.type === "right") borders[kind.group]![1] = v;
    else direct[vs[v]!.group ?? root]!.push(v);
  }

  type BlockItem = { key: number; points: number[]; group: number | undefined };

  const buildBlock = (g: number): [number, number[]] | undefined => {
    const items: BlockItem[] = direct[g]!.map((v) => ({
      key: key[v]!,
      points: [v],
      group: undefined,
    }));
    for (const h of tree.children[g]!) {
      const inner = buildBlock(h);
      if (inner !== undefined) {
        items.push({ key: inner[0], points: inner[1], group: h });
      }
    }
    const [left, right] = g < borders.length ? borders[g]! : [undefined, undefined];
    if (items.length === 0 && left === undefined) return undefined;

    items.sort((a, b) => a.key - b.key);
    if (rankOf !== undefined) {
      const slots: number[] = [];
      const blocks: BlockItem[] = [];
      for (let i = 0; i < items.length; i += 1) {
        if (items[i]!.group !== undefined) {
          slots.push(i);
          blocks.push(items[i]!);
        }
      }
      blocks.sort((a, b) => {
        const ra = a.group !== undefined ? rankOf[a.group]! : 0;
        const rb = b.group !== undefined ? rankOf[b.group]! : 0;
        if (ra !== rb) return ra - rb;
        return (a.group ?? -1) - (b.group ?? -1);
      });
      for (let i = 0; i < slots.length; i += 1) {
        items[slots[i]!] = blocks[i]!;
      }
    }

    const avgKey =
      items.length === 0
        ? left !== undefined
          ? key[left]!
          : 0
        : items.reduce((acc, it) => acc + it.key, 0) / items.length;
    const out: number[] = [];
    if (left !== undefined) out.push(left);
    for (const it of items) out.push(...it.points);
    if (right !== undefined) out.push(right);
    return [avgKey, out];
  };

  return buildBlock(root)?.[1] ?? [];
}

function nextPair(
  layer: readonly number[],
  vs: readonly Vertex[],
  from: number,
): [[number, number], [number, number]] | undefined {
  const itemRange = (k: number): [number, number] | undefined => {
    if (k >= layer.length) return undefined;
    const kind = vs[layer[k]!]!.kind;
    if (kind.type === "right") return undefined;
    if (kind.type === "left") {
      for (let e = k; e < layer.length; e += 1) {
        const ek = vs[layer[e]!]!.kind;
        if (ek.type === "right" && ek.group === kind.group) {
          return [k, e + 1];
        }
      }
      return undefined;
    }
    return [k, k + 1];
  };

  for (let k = from; k < layer.length; k += 1) {
    const a = itemRange(k);
    if (a !== undefined) {
      const b = itemRange(a[1]);
      if (b !== undefined) return [a, b];
    }
  }
  return undefined;
}

function transpose(
  layers: number[][],
  pos: number[],
  vs: readonly Vertex[],
  explore: boolean,
): void {
  const pairCost = (u: number, v: number): number => {
    let total = 0;
    for (const [a, b] of [
      [vs[u]!.up, vs[v]!.up],
      [vs[u]!.down, vs[v]!.down],
    ] as const) {
      for (const x of a) {
        for (const y of b) {
          if (pos[x]! > pos[y]!) total += 1;
        }
      }
    }
    return total;
  };

  const blockCost = (a: readonly number[], b: readonly number[]): number => {
    let total = 0;
    for (const u of a) {
      if (isBorder(vs[u]!)) continue;
      for (const v of b) {
        if (isBorder(vs[v]!)) continue;
        total += pairCost(u, v);
      }
    }
    return total;
  };

  for (let pass = 0; pass < 8; pass += 1) {
    let improved = false;
    for (const layer of layers) {
      let start = 0;
      while (true) {
        const pair = nextPair(layer, vs, start);
        if (pair === undefined) break;
        const [a, b] = pair;
        const left = layer.slice(a[0], a[1]);
        const right = layer.slice(b[0], b[1]);
        const now = blockCost(left, right);
        const swapped = blockCost(right, left);
        if (swapped < now || (explore && swapped === now && swapped > 0)) {
          const moved = [...right, ...left];
          layer.splice(a[0], b[1] - a[0], ...moved);
          for (let k = a[0]; k < b[1]; k += 1) {
            pos[layer[k]!] = k;
          }
          if (swapped < now) improved = true;
        }
        start = a[0] + 1;
      }
    }
    if (!improved) break;
  }
}

function crossings(
  layers: readonly number[][],
  vs: readonly Vertex[],
  pos: readonly number[],
): number {
  let total = 0;
  for (const layer of layers) {
    const segments: Array<[number, number]> = [];
    for (const v of layer) {
      if (isBorder(vs[v]!)) continue;
      for (const w of vs[v]!.down) {
        segments.push([pos[v]!, pos[w]!]);
      }
    }
    for (let i = 0; i < segments.length; i += 1) {
      const a = segments[i]!;
      for (let j = i + 1; j < segments.length; j += 1) {
        const b = segments[j]!;
        if ((a[0] - b[0]) * (a[1] - b[1]) < 0) total += 1;
      }
    }
  }
  return total;
}

export function layoutRank(
  f: FlowDiagram,
  sizes: ReadonlyArray<readonly [number, number]>,
  labels: readonly Label[],
  titles: readonly number[],
  s: number,
  dir: Dir,
  room: readonly number[] = [],
): Plan {
  const n = f.nodes.length;
  const vertical = dir === "down" || dir === "up";
  const flip = ([w, h]: readonly [number, number]): [number, number] =>
    vertical ? [w, h] : [h, w];
  const tree = new GroupTree(f);
  const groups = f.groups.length;

  // 1. Cycle removal via DFS back-edge reversal.
  const outEdges: number[][] = Array.from({ length: n }, () => []);
  f.edges.forEach((e, k) => {
    if (e.from !== e.to) outEdges[e.from]!.push(k);
  });
  const reversed = new Array<boolean>(f.edges.length).fill(false);
  const visitState = new Uint8Array(n);
  for (let root = 0; root < n; root += 1) {
    if (visitState[root] !== 0) continue;
    const stack: Array<[number, number]> = [[root, 0]];
    visitState[root] = 1;
    while (stack.length > 0) {
      const top = stack[stack.length - 1]!;
      const v = top[0];
      if (top[1] < outEdges[v]!.length) {
        const k = outEdges[v]![top[1]]!;
        top[1] += 1;
        const w = f.edges[k]!.to;
        if (visitState[w] === 0) {
          visitState[w] = 1;
          stack.push([w, 0]);
        } else if (visitState[w] === 1) {
          reversed[k] = true;
        }
      } else {
        visitState[v] = 2;
        stack.pop();
      }
    }
  }

  const dag: Array<[number, number, number, number]> = [];
  f.edges.forEach((e, k) => {
    if (e.from === e.to) return;
    const [a, b] = reversed[k] ? [e.to, e.from] : [e.from, e.to];
    const span = Math.max(1, Math.min(16, e.span)) * 2;
    dag.push([k, a, b, span]);
  });

  // 2. Longest-path layering + pulling pure sources closer to targets.
  const indegree = new Array<number>(n).fill(0);
  for (const [, , b] of dag) indegree[b]! += 1;
  const topo: number[] = [];
  const leftIn = [...indegree];
  for (let v = 0; v < n; v += 1) {
    if (indegree[v] === 0) topo.push(v);
  }
  for (let i = 0; i < topo.length; i += 1) {
    const v = topo[i]!;
    for (const [, a, b] of dag) {
      if (a === v) {
        leftIn[b]! -= 1;
        if (leftIn[b] === 0) topo.push(b);
      }
    }
  }

  const rank = new Array<number>(n).fill(0);
  for (const v of topo) {
    for (const [, a, b, len] of dag) {
      if (a === v) rank[b] = Math.max(rank[b]!, rank[v]! + len);
    }
  }
  for (let i = topo.length - 1; i >= 0; i -= 1) {
    const v = topo[i]!;
    if (indegree[v] === 0) {
      let lowest = Infinity;
      for (const [, a, b, len] of dag) {
        if (a === v) lowest = Math.min(lowest, Math.max(0, rank[b]! - len));
      }
      if (Number.isFinite(lowest)) {
        rank[v] = Math.max(rank[v]!, lowest);
      }
    }
  }

  // 3. Dummy nodes and subgraph border columns.
  const span: Array<[number, number] | undefined> = f.groups.map((g) => {
    if (g.members.length === 0) return undefined;
    let lo = Infinity;
    let hi = -Infinity;
    for (const m of g.members) {
      lo = Math.min(lo, rank[m]!);
      hi = Math.max(hi, rank[m]!);
    }
    return [lo, hi];
  });

  const around = (home: number | undefined, r: number): number | undefined => {
    let cur = home;
    while (cur !== undefined) {
      const sp = span[cur];
      if (sp !== undefined && r >= sp[0] && r <= sp[1]) return cur;
      cur = tree.parent[cur];
    }
    return undefined;
  };

  const vs: Vertex[] = Array.from({ length: n }, (_, v) => {
    const [cross, along] = flip(sizes[v]!);
    return {
      cross,
      along,
      rank: rank[v]!,
      up: [],
      down: [],
      kind: { type: "real" },
      group: tree.home[v],
    };
  });

  const chains: Chain[] = [];
  for (const [k, a, b] of dag) {
    const ra = rank[a]!;
    const rb = rank[b]!;
    let group = tree.common(tree.home[a], tree.home[b]);
    const chain = [a];
    const mid = ra + Math.floor((rb - ra) / 2);
    let labelAt: number | undefined;
    for (let r = ra + 1; r < rb; r += 1) {
      const hasLabel = r === mid && f.edges[k]!.label.length > 0;
      const [cross, along] = hasLabel
        ? flip([labels[k]!.w + s * 0.6, labels[k]!.h + s * 0.4])
        : [s * 0.3, 0];
      const ga = around(tree.home[a], r);
      const gb = around(tree.home[b], r);
      const common = tree.common(ga, gb);
      const inner = common === ga ? gb : common === gb ? ga : common;
      vs.push({
        cross,
        along,
        rank: r,
        up: [],
        down: [],
        kind: { type: "dummy" },
        group: inner,
      });
      const idx = vs.length - 1;
      if (r === mid) {
        labelAt = idx;
        group = inner;
      }
      chain.push(idx);
    }
    chain.push(b);
    for (let i = 0; i + 1 < chain.length; i += 1) {
      vs[chain[i]!]!.down.push(chain[i + 1]!);
      vs[chain[i + 1]!]!.up.push(chain[i]!);
    }
    chains.push({ edge: k, points: chain, labelAt, group });
  }

  const sides: Array<[number[], number[]]> = Array.from({ length: groups }, () => [[], []]);
  for (let g = 0; g < groups; g += 1) {
    const sp = span[g];
    if (sp === undefined) continue;
    const [top, bottom] = sp;
    for (const [side, kind] of [
      [0, { type: "left", group: g } as const],
      [1, { type: "right", group: g } as const],
    ] as const) {
      for (let r = top; r <= bottom; r += 1) {
        const v = vs.length;
        vs.push({
          cross: 0,
          along: 0,
          rank: r,
          up: [],
          down: [],
          kind,
          group: g,
        });
        const col = sides[g]![side];
        if (col.length > 0) {
          const above = col[col.length - 1]!;
          vs[above]!.down.push(v);
          vs[v]!.up.push(above);
        }
        col.push(v);
      }
    }
  }

  const pad = s * 0.8;
  const band = titles.map((h) => (h > 0 ? h + s * 0.4 : 0));
  const leadLeft = Array.from({ length: groups }, (_, g) => pad + (vertical ? 0 : band[g]!));
  const leadStart = Array.from({ length: groups }, (_, g) => pad + (dir === "down" ? band[g]! : 0));
  const leadEnd = Array.from({ length: groups }, (_, g) => pad + (dir === "up" ? band[g]! : 0));

  // 4. Crossing minimization.
  let maxRank = 0;
  for (const v of vs) maxRank = Math.max(maxRank, v.rank);
  const ranks = vs.length === 0 ? 1 : maxRank + 1;
  let layers: number[][] = Array.from({ length: ranks }, () => []);
  vs.forEach((v, i) => layers[v.rank]!.push(i));

  const pos = Array.from({ length: vs.length }, (_, v) => v);
  for (let r = 0; r < ranks; r += 1) {
    layers[r] = arrange(layers[r]!, pos, vs, tree);
    layers[r]!.forEach((v, k) => {
      pos[v] = k;
    });
  }

  let best = layers.map((l) => [...l]);
  let bestCrossings = crossings(layers, vs, pos);
  const key = new Array<number>(vs.length).fill(0);

  for (let round = 0; round < 24; round += 1) {
    const downward = round % 2 === 0;
    if (downward) {
      for (let r = 1; r < ranks; r += 1) {
        for (const v of layers[r]!) {
          const near = vs[v]!.up;
          key[v] =
            near.length > 0 && !isBorder(vs[v]!)
              ? near.reduce((acc, u) => acc + pos[u]!, 0) / near.length
              : pos[v]!;
        }
        layers[r] = arrange(layers[r]!, key, vs, tree);
        layers[r]!.forEach((v, k) => {
          pos[v] = k;
        });
      }
    } else {
      for (let r = ranks - 2; r >= 0; r -= 1) {
        for (const v of layers[r]!) {
          const near = vs[v]!.down;
          key[v] =
            near.length > 0 && !isBorder(vs[v]!)
              ? near.reduce((acc, u) => acc + pos[u]!, 0) / near.length
              : pos[v]!;
        }
        layers[r] = arrange(layers[r]!, key, vs, tree);
        layers[r]!.forEach((v, k) => {
          pos[v] = k;
        });
      }
    }
    transpose(layers, pos, vs, round % 4 === 1);
    const c = crossings(layers, vs, pos);
    if (c < bestCrossings) {
      bestCrossings = c;
      best = layers.map((l) => [...l]);
    }
  }

  layers = best;
  if (groups > 0) {
    const place = Array.from({ length: groups }, () => [0, 0] as [number, number]);
    for (const layer of layers) {
      layer.forEach((v, k) => {
        const kind = vs[v]!.kind;
        if (kind.type === "left") {
          place[kind.group]![0] += k / layer.length;
          place[kind.group]![1] += 1;
        }
      });
    }
    const rankOf = place.map(([sum, count]) => sum / Math.max(1, count));
    for (let r = 0; r < ranks; r += 1) {
      const layerKey = new Array<number>(vs.length).fill(0);
      layers[r]!.forEach((v, k) => {
        layerKey[v] = k;
      });
      layers[r] = arrange(layers[r]!, layerKey, vs, tree, rankOf);
    }
  }

  // 5. Horizontal coordinates & border vertical alignment.
  const gap = (a: Vertex, b: Vertex): number => {
    let space = s * 0.8;
    if (a.kind.type === "real" && b.kind.type === "real") space = s * 2.5;
    else if (a.kind.type === "left") space = leadLeft[a.kind.group]!;
    else if (b.kind.type === "right") space = pad;
    return (a.cross + b.cross) / 2 + space;
  };

  const x = new Array<number>(vs.length).fill(0);
  for (const layer of layers) {
    let at = 0;
    for (let k = 0; k < layer.length; k += 1) {
      if (k > 0) at += gap(vs[layer[k - 1]!]!, vs[layer[k]!]!);
      x[layer[k]!] = at;
    }
  }

  for (let round = 0; round < 16; round += 1) {
    const both = round >= 12;
    const downward = round % 2 === 0;
    for (let step = 0; step < ranks; step += 1) {
      const r = downward ? step : ranks - 1 - step;
      const layer = layers[r]!;
      const m = layer.length;
      if (m === 0) continue;

      const want = layer.map((v, k) => {
        const kind = vs[v]!.kind;
        if (kind.type === "left" && k + 1 < m) {
          return x[layer[k + 1]!]! - gap(vs[v]!, vs[layer[k + 1]!]!);
        }
        if (kind.type === "right" && k > 0) {
          return x[layer[k - 1]!]! + gap(vs[layer[k - 1]!]!, vs[v]!);
        }
        let sum = 0;
        let count = 0;
        if (downward || both) {
          for (const u of vs[v]!.up) {
            sum += x[u]!;
            count += 1;
          }
        }
        if (!downward || both) {
          for (const u of vs[v]!.down) {
            sum += x[u]!;
            count += 1;
          }
        }
        return count === 0 ? x[v]! : sum / count;
      });

      const l = [...want];
      for (let k = 1; k < m; k += 1) {
        l[k] = Math.max(l[k]!, l[k - 1]! + gap(vs[layer[k - 1]!]!, vs[layer[k]!]!));
      }
      const rr = [...want];
      for (let k = m - 2; k >= 0; k -= 1) {
        rr[k] = Math.min(rr[k]!, rr[k + 1]! - gap(vs[layer[k]!]!, vs[layer[k + 1]!]!));
      }
      for (let k = 0; k < m; k += 1) {
        x[layer[k]!] = (l[k]! + rr[k]!) / 2;
      }
    }
  }

  if (groups > 0) {
    for (let iter = 0; iter < 12; iter += 1) {
      for (const [lefts, rights] of sides) {
        if (lefts.length === 0) continue;
        let lo = Infinity;
        let hi = -Infinity;
        for (const v of lefts) lo = Math.min(lo, x[v]!);
        for (const v of rights) hi = Math.max(hi, x[v]!);
        for (const v of lefts) x[v] = lo;
        for (const v of rights) x[v] = hi;
      }
      for (const layer of layers) {
        for (let k = layer.length - 1; k >= 1; k -= 1) {
          const a = layer[k - 1]!;
          const b = layer[k]!;
          if (vs[a]!.kind.type !== "right") {
            x[a] = Math.min(x[a]!, x[b]! - gap(vs[a]!, vs[b]!));
          }
        }
        for (let k = 1; k < layer.length; k += 1) {
          const a = layer[k - 1]!;
          const b = layer[k]!;
          if (vs[b]!.kind.type !== "left") {
            x[b] = Math.max(x[b]!, x[a]! + gap(vs[a]!, vs[b]!));
          }
        }
      }
    }

    for (let iter = 0; iter < vs.length; iter += 1) {
      let moved = false;
      for (const layer of layers) {
        for (let k = 1; k < layer.length; k += 1) {
          const a = layer[k - 1]!;
          const b = layer[k]!;
          const least = x[a]! + gap(vs[a]!, vs[b]!);
          if (x[b]! < least - SETTLED) {
            x[b] = least;
            moved = true;
          }
        }
      }
      for (const [lefts, rights] of sides) {
        for (const side of [lefts, rights]) {
          if (side.length === 0) continue;
          let far = -Infinity;
          for (const v of side) far = Math.max(far, x[v]!);
          for (const v of side) {
            if (x[v]! < far - SETTLED) moved = true;
            x[v] = far;
          }
        }
      }
      if (!moved) break;
    }
  }

  // 6. Vertical coordinates and subgraph bounding boxes.
  const thick = layers.map((layer) => layer.reduce((m, v) => Math.max(m, vs[v]!.along), 0));
  const chainLead = (g: number, lead: readonly number[], end: boolean): number => {
    const edgeOf = (h: number) => {
      const sp = span[h];
      return sp === undefined ? undefined : end ? sp[1] : sp[0];
    };
    const target = edgeOf(g);
    let total = 0;
    let cur: number | undefined = g;
    while (cur !== undefined && edgeOf(cur) === target) {
      total += lead[cur]!;
      cur = tree.parent[cur];
    }
    return total;
  };

  const before = new Array<number>(ranks).fill(0);
  const after = new Array<number>(ranks).fill(0);
  for (let g = 0; g < groups; g += 1) {
    const sp = span[g];
    if (sp === undefined) continue;
    before[sp[0]] = Math.max(before[sp[0]]!, chainLead(g, leadStart, false));
    after[sp[1]] = Math.max(after[sp[1]]!, chainLead(g, leadEnd, true));
  }

  const rankGap = s * 1.4;
  const y = new Array<number>(ranks).fill(0);
  let atY = (thick[0] ?? 0) / 2 + (before[0] ?? 0);
  for (let r = 0; r < ranks; r += 1) {
    if (r > 0) {
      const more = Math.max(0, room[r - 1] ?? 0);
      atY += thick[r - 1]! / 2 + after[r - 1]! + rankGap + more + before[r]! + thick[r]! / 2;
    }
    y[r] = atY;
  }
  const along = atY + (thick[ranks - 1] ?? 0) / 2 + (after[ranks - 1] ?? 0);

  const boxes: Array<[number, number, number, number]> = Array.from({ length: groups }, () => [
    Infinity,
    Infinity,
    -Infinity,
    -Infinity,
  ]);
  const grow = (b: [number, number, number, number], r: [number, number, number, number]) => {
    b[0] = Math.min(b[0], r[0]);
    b[1] = Math.min(b[1], r[1]);
    b[2] = Math.max(b[2], r[2]);
    b[3] = Math.max(b[3], r[3]);
  };

  for (let v = 0; v < vs.length; v += 1) {
    const vertex = vs[v]!;
    if (isBorder(vertex)) continue;
    const cx = x[v]!;
    const cy = y[vertex.rank]!;
    const rect: [number, number, number, number] = [
      cx - vertex.cross / 2,
      cy - vertex.along / 2,
      cx + vertex.cross / 2,
      cy + vertex.along / 2,
    ];
    for (const g of tree.path(vertex.group)) {
      grow(boxes[g]!, rect);
    }
  }

  const innerFirst = Array.from({ length: groups }, (_, g) => g).sort(
    (a, b) => tree.path(b).length - tree.path(a).length,
  );
  for (const g of innerFirst) {
    const b = boxes[g]!;
    if (b[0] > b[2]) continue;
    const expanded: [number, number, number, number] = [
      b[0] - leadLeft[g]!,
      b[1] - leadStart[g]!,
      b[2] + pad,
      b[3] + leadEnd[g]!,
    ];
    boxes[g] = expanded;
    const p = tree.parent[g];
    if (p !== undefined) grow(boxes[p]!, expanded);
  }

  let minX = Infinity;
  let maxX = -Infinity;
  for (let i = 0; i < vs.length; i += 1) {
    minX = Math.min(minX, x[i]! - vs[i]!.cross / 2);
    maxX = Math.max(maxX, x[i]! + vs[i]!.cross / 2);
  }
  for (const b of boxes) {
    if (b[0] <= b[2]) {
      minX = Math.min(minX, b[0]);
      maxX = Math.max(maxX, b[2]);
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    maxX = 0;
  }
  for (const b of boxes) {
    if (b[0] <= b[2]) {
      b[0] -= minX;
      b[2] -= minX;
    }
  }

  const centerOf = (v: number): Point => [x[v]! - minX, y[vs[v]!.rank]!];
  const routes: Array<Route | undefined> = new Array(f.edges.length).fill(undefined);
  for (const ch of chains) {
    const pts = ch.points.map(centerOf);
    if (reversed[ch.edge]) pts.reverse();
    routes[ch.edge] = {
      points: pts,
      label: ch.labelAt !== undefined ? centerOf(ch.labelAt) : undefined,
      group: ch.group,
    };
  }
  f.edges.forEach((e, k) => {
    if (e.from === e.to) {
      routes[k] = { points: [] };
    }
  });

  return {
    centers: Array.from({ length: n }, (_, v) => centerOf(v)),
    routes,
    boxes,
    rows: Array.from({ length: ranks }, (_, r) => ({
      center: y[r]!,
      top: y[r]! - thick[r]! / 2,
      bottom: y[r]! + thick[r]! / 2,
      clear: [before[r]!, after[r]!] as const,
    })),
    cross: Math.max(0, maxX - minX),
    along,
  };
}
