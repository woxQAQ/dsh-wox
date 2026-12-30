/**
 * Orthogonal edge router ported from Winc's `winc-typeset/src/diagram/square.rs`.
 *
 * Routes layered graph edges as horizontal/vertical polylines with rounded
 * quadratic corners, shared or spread node ports, and conflict-free jog tracks.
 */

import type { FlowDiagram } from "./ast.ts";
import { placePoint, type Plan, type Route } from "./layout-rank.ts";
import type { Label, Point } from "./scene.ts";

const PITCH = 0.6;
const LEAD = 0.6;
const LEAD_SPREAD = 1.6;
const RADIUS = 0.35;
const SNAP = 0.8;
const CORNER = 0.35;
const LABEL_CLEAR = 0.5;

export type PortsMode = "shared" | "spread";
export type SquaredRoute = readonly [Point[], Point | undefined];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function roundedCorners(points: readonly Point[], radius: number): Point[] {
  if (points.length <= 2) return [...points];
  const out: Point[] = [points[0]!];
  const dist = (p: Point, q: Point) => Math.hypot(p[0] - q[0], p[1] - q[1]);

  for (let i = 0; i + 2 < points.length; i += 1) {
    const a = points[i]!;
    const corner = points[i + 1]!;
    const b = points[i + 2]!;
    const turn = (corner[0] - a[0]) * (b[1] - corner[1]) - (corner[1] - a[1]) * (b[0] - corner[0]);
    if (Math.abs(turn) < 0.01) continue;
    const r = Math.min(radius, dist(a, corner) / 2, dist(corner, b) / 2);
    const back = (from: Point): Point => {
      const d = Math.max(1e-3, dist(from, corner));
      return [
        corner[0] + ((from[0] - corner[0]) * r) / d,
        corner[1] + ((from[1] - corner[1]) * r) / d,
      ];
    };
    const start = back(a);
    const end = back(b);
    for (let k = 0; k <= 4; k += 1) {
      const t = k / 4;
      const u = 1 - t;
      out.push([
        u * u * start[0] + 2 * u * t * corner[0] + t * t * end[0],
        u * u * start[1] + 2 * u * t * corner[1] + t * t * end[1],
      ]);
    }
  }
  out.push(points[points.length - 1]!);

  const deduped: Point[] = [out[0]!];
  for (let i = 1; i < out.length; i += 1) {
    const prev = deduped[deduped.length - 1]!;
    const cur = out[i]!;
    if (Math.abs(cur[0] - prev[0]) >= 0.01 || Math.abs(cur[1] - prev[1]) >= 0.01) {
      deduped.push(cur);
    }
  }
  return deduped;
}

export function squareRoutes(
  plan: Plan,
  flow: FlowDiagram,
  sizes: ReadonlyArray<readonly [number, number]>,
  texts: readonly Label[],
  s: number,
  ports: PortsMode,
): [Array<SquaredRoute | undefined>, number[]] {
  const vertical = flow.dir === "down" || flow.dir === "up";
  const across = (node: number) => (vertical ? sizes[node]![0] : sizes[node]![1]) / 2;
  const pointed = (node: number) => {
    const shape = flow.nodes[node]!.shape;
    const round =
      shape === "circle" || shape === "doubleCircle" || shape === "start" || shape === "end";
    return ports === "shared" && (round || shape === "diamond");
  };
  const reach = (node: number, off: number) => {
    const along = (vertical ? sizes[node]![1] : sizes[node]![0]) / 2;
    if (!pointed(node)) return along;
    const t = Math.min(1, Math.abs(off) / Math.max(1, across(node)));
    return flow.nodes[node]!.shape === "diamond"
      ? along * (1 - t)
      : along * Math.sqrt(Math.max(0, 1 - t * t));
  };
  const slack = (node: number) => {
    const half = across(node);
    return pointed(node) ? half * 0.5 : Math.max(half * 0.4, half - s * CORNER);
  };

  const routes: Array<Route | undefined> = plan.routes.map((r) =>
    r && r.points.length >= 2 ? r : undefined,
  );

  type SideEntry = { edge: number; isHead: boolean; far: number };
  const sides = new Map<string, { node: number; entries: SideEntry[] }>();
  const pushSide = (node: number, downSide: boolean, entry: SideEntry) => {
    const key = `${node}:${downSide ? 1 : 0}`;
    let bucket = sides.get(key);
    if (bucket === undefined) {
      bucket = { node, entries: [] };
      sides.set(key, bucket);
    }
    bucket.entries.push(entry);
  };

  flow.edges.forEach((edge, k) => {
    const route = routes[k];
    if (route === undefined) return;
    const p = route.points;
    const n = p.length;
    const far = Math.min(2, n - 1);
    pushSide(edge.from, p[1]![1] > p[0]![1], { edge: k, isHead: false, far: p[far]![0] });
    pushSide(edge.to, p[n - 2]![1] > p[n - 1]![1], {
      edge: k,
      isHead: true,
      far: p[n - 1 - far]![0],
    });
  });

  // Edges with an arrowhead at their tail are treated as arriving on that side
  // when ports are shared so their arrowhead stays clear of outgoing edges.
  const arrowTail = (k: number) => ports === "shared" && flow.edges[k]!.tail !== "none";
  // Assign ports in three passes: plain outgoing tails, arrow-bearing tails, then heads.
  // Single-rank edges align their head against the already-assigned tail port.
  const tail = new Array<number>(flow.edges.length).fill(0);
  const head = new Array<number>(flow.edges.length).fill(0);

  for (const [heads, arrows] of [
    [false, false],
    [false, true],
    [true, false],
  ] as const) {
    for (const { node, entries } of sides.values()) {
      const center = plan.centers[node]![0];
      const lo = center - slack(node);
      const hi = center + slack(node);
      const filtered = entries
        .filter((e) => e.isHead === heads && (heads || arrowTail(e.edge) === arrows))
        .map((e) => {
          const direct = heads && routes[e.edge]?.points.length === 3;
          return [e.edge, direct ? tail[e.edge]! : e.far, e.far] as const;
        })
        .sort((a, b) => a[1] - b[1]);
      const count = filtered.length;
      if (count === 0) continue;

      // When ports are shared and a node side has both outgoing and arriving edges,
      // shift arriving ends toward the side they come from so arrowheads stay off
      // the outgoing line.
      const outEntry =
        ports === "shared" && (heads || arrows)
          ? entries.find((e) => !e.isHead && !arrowTail(e.edge))
          : undefined;
      const out = outEntry !== undefined ? tail[outEntry.edge]! : undefined;

      let sharedAt = center;
      if (ports === "shared" && out === undefined) {
        let bestDist = Infinity;
        for (const [, nearCol] of filtered) {
          if (nearCol >= lo && nearCol <= hi) {
            const d = Math.abs(nearCol - center);
            if (d < bestDist) {
              bestDist = d;
              sharedAt = nearCol;
            }
          }
        }
      }

      filtered.forEach(([k, nearCol, far], i) => {
        let at: number;
        if (out !== undefined) {
          const by = Math.min(slack(node), across(node) / 2);
          at = clamp(far < out ? out - by : out + by, lo, hi);
        } else if (ports === "spread") {
          at = count > 1 ? lo + ((hi - lo) * (i + 0.5)) / count : clamp(nearCol, lo, hi);
        } else {
          at = sharedAt;
        }
        if (heads) head[k] = at;
        else tail[k] = at;
      });
    }
  }

  interface Jog {
    readonly edge: number;
    readonly at: number;
    readonly columns: readonly [number, number];
    readonly gap: number;
    readonly band: readonly [number, number];
    track: number;
  }

  const rowOf = (along: number): number | undefined => {
    if (plan.rows.length === 0) return undefined;
    let best = 0;
    let bestDiff = Math.abs(plan.rows[0]!.center - along);
    for (let r = 1; r < plan.rows.length; r += 1) {
      const d = Math.abs(plan.rows[r]!.center - along);
      if (d < bestDiff) {
        bestDiff = d;
        best = r;
      }
    }
    return best;
  };

  const near = (p: Point, q: Point) => Math.abs(p[0] - q[0]) < 0.01 && Math.abs(p[1] - q[1]) < 0.01;
  // Waypoints for each edge with endpoint columns adjusted to the assigned ports; empty if unrouted.
  const lanes: Array<Array<[number, number]>> = Array.from({ length: flow.edges.length }, () => []);
  // Unlabeled passing waypoints on odd ranks: `[edgeIndex, pointIndex]`.
  const passing: Array<readonly [number, number]> = [];

  routes.forEach((route, k) => {
    if (route === undefined) return;
    const centers: Array<[number, number]> = route.points.map(([x, y]) => [x, y]);
    const n = centers.length;
    centers[0]![0] = tail[k]!;
    centers[n - 1]![0] = head[k]!;

    for (let i = 2; i < n - 1; i += 2) {
      if (Math.abs(centers[i]![0] - centers[i - 2]![0]) < s * SNAP) {
        centers[i]![0] = centers[i - 2]![0];
      }
    }
    const hasLabel = flow.edges[k]!.label.length > 0;
    for (let i = 1; i < n - 1; i += 2) {
      const isLabelPt =
        hasLabel && route.label !== undefined && near(route.label, route.points[i]!);
      if (!isLabelPt) {
        centers[i]![0] = centers[i + 1]![0];
        passing.push([k, i]);
      }
    }
    lanes[k] = centers;
  });

  // When a passing waypoint lands on another edge's label at the same rank, shift it
  // to the previous waypoint's column; if that column is also occupied by a label or
  // another edge, fall back to the column reserved by the rank layout.
  const level = (p: Point, q: Point) => Math.abs(p[1] - q[1]) < 0.01;
  const onText = (k: number, at: Point): boolean => {
    for (let other = 0; other < routes.length; other += 1) {
      if (other === k) continue;
      const text = texts[other];
      if (text === undefined || flow.edges[other]!.label.length === 0) continue;
      const labelPt = routes[other]?.label;
      if (labelPt === undefined) continue;
      const half = (vertical ? text.w : text.h) / 2 + s * LABEL_CLEAR;
      if (level(labelPt, at) && Math.abs(labelPt[0] - at[0]) < half) {
        return true;
      }
    }
    return false;
  };

  for (const [k, i] of passing) {
    const route = routes[k];
    if (route === undefined) continue;
    const at = lanes[k]![i]!;
    if (!onText(k, at)) continue;
    const before: Point = [lanes[k]![i - 1]![0], at[1]];
    let taken = false;
    for (let other = 0; other < lanes.length; other += 1) {
      if (other === k) continue;
      if (lanes[other]!.some((p) => level(p, before) && Math.abs(p[0] - before[0]) < s * PITCH)) {
        taken = true;
        break;
      }
    }
    lanes[k]![i]![0] = taken || onText(k, before) ? route.points[i]![0] : before[0];
  }

  const lines: Array<Point[] | undefined> = new Array(flow.edges.length).fill(undefined);
  const labels: Array<Point | undefined> = new Array(flow.edges.length).fill(undefined);
  const jogs: Jog[] = [];

  flow.edges.forEach((edge, k) => {
    const route = routes[k];
    if (route === undefined) return;
    const centers = lanes[k]!;
    const n = centers.length;
    if (route.label !== undefined) {
      const atIdx = route.points.findIndex((q) => near(route.label!, q));
      labels[k] = placePoint(plan, atIdx !== -1 ? centers[atIdx]! : route.label, flow.dir);
    }

    const points: Point[] = centers.map(([x, y]) => [x, y]);
    const toward = (from: Point, to: Point, by: number): Point => [
      from[0],
      from[1] + by * Math.sign(to[1] - from[1] || 1),
    ];
    const off = (node: number, at: number) => at - plan.centers[node]![0];
    points[0] = toward(points[0]!, points[1]!, reach(edge.from, off(edge.from, tail[k]!)));
    points[n - 1] = toward(points[n - 1]!, points[n - 2]!, reach(edge.to, off(edge.to, head[k]!)));

    for (let at = 0; at + 1 < centers.length; at += 1) {
      const a = centers[at]!;
      const b = centers[at + 1]!;
      if (Math.abs(a[0] - b[0]) < 1.5) continue;
      const gapIdx = rowOf(Math.min(a[1], b[1]));
      if (gapIdx === undefined) continue;
      const above = plan.rows[gapIdx]!;
      const below = plan.rows[Math.min(gapIdx + 1, plan.rows.length - 1)]!;
      const narrow: readonly [number, number] = [
        above.bottom + above.clear[1],
        below.top - below.clear[0],
      ];
      const band: readonly [number, number] =
        narrow[1] - narrow[0] > s * 0.5 ? narrow : [above.bottom, below.top];
      jogs.push({ edge: k, at, columns: [a[0], b[0]], gap: gapIdx, band, track: 0 });
    }
    lines[k] = points;
  });

  const same = (a: number, b: number) => Math.abs(a - b) < 0.5;
  const leftOf = (j: Jog) => Math.min(j.columns[0], j.columns[1]);
  const rightOf = (j: Jog) => Math.max(j.columns[0], j.columns[1]);
  const order = jogs.map((_, i) => i).sort((a, b) => leftOf(jogs[a]!) - leftOf(jogs[b]!));

  for (let i = 0; i < order.length; i += 1) {
    const j = order[i]!;
    const b = jogs[j]!;
    let track = 0;
    while (true) {
      let fits = true;
      for (let prev = 0; prev < i; prev += 1) {
        const a = jogs[order[prev]!]!;
        const apart =
          a.gap !== b.gap ||
          a.track !== track ||
          rightOf(a) + s * 0.4 < leftOf(b) ||
          rightOf(b) + s * 0.4 < leftOf(a);
        if (!apart && !same(a.columns[0], b.columns[0]) && !same(a.columns[1], b.columns[1])) {
          fits = false;
          break;
        }
      }
      if (fits) {
        b.track = track;
        break;
      }
      track += 1;
    }
  }

  const used = new Array<number>(plan.rows.length).fill(0);
  for (const jog of jogs) {
    used[jog.gap] = Math.max(used[jog.gap]!, jog.track + 1);
  }

  const lead = s * (ports === "spread" ? LEAD_SPREAD : LEAD);
  const pitch = s * PITCH;
  const room = new Array<number>(plan.rows.length).fill(0);
  for (const jog of jogs) {
    const needed = lead * 2 + (used[jog.gap]! - 1) * pitch;
    room[jog.gap] = Math.max(room[jog.gap]!, needed - (jog.band[1] - jog.band[0]));
  }

  const added = new Array<number>(flow.edges.length).fill(0);
  for (const jog of jogs) {
    const inner = Math.max(0, jog.band[1] - jog.band[0] - lead * 2);
    const middle = (jog.band[0] + jog.band[1]) / 2;
    const slot = (jog.track + 0.5) / used[jog.gap]! - 0.5;
    const along = middle + inner * slot;
    const pts = lines[jog.edge];
    if (pts === undefined) continue;
    const idx = jog.at + 1 + added[jog.edge]!;
    pts.splice(idx, 0, [jog.columns[0], along], [jog.columns[1], along]);
    added[jog.edge]! += 2;
  }

  const radius = s * RADIUS;
  const squared: Array<SquaredRoute | undefined> = lines.map((line, k) => {
    if (line === undefined) return undefined;
    const placed = roundedCorners(line, radius).map((p) => placePoint(plan, p, flow.dir));
    return [placed, labels[k]] as const;
  });

  return [squared, room];
}
