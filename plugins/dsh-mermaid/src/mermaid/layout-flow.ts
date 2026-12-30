/**
 * Flowchart & state diagram layout plus shared `boxedLayout()` used by class and ER diagrams.
 */

import type { Dir, FlowDiagram, FlowEdge, FlowGroup, FlowNode, Shape } from "./ast.ts";
import { layoutRank, placePoint, type Plan, type Route } from "./layout-rank.ts";
import { squareRoutes, type PortsMode } from "./layout-square.ts";
import {
  cylinderRy,
  drawArrowHead,
  drawShape,
  EDGE_THICK,
  EDGE_WIDTH,
  GROUP_RADIUS,
  moveItem,
  normalizeBounds,
  outlineStrokes,
  shapeSize,
  type Color,
  type DrawItem,
  type Label,
  type LayoutContext,
  type Look,
  type Point,
  type Rect,
} from "./scene.ts";

function behindRoute(look: Look, route: Route): Color {
  return route.group !== undefined ? look.groupFill : look.labelBg;
}

function clipToShape(shape: Shape, r: Rect, toward: Point): Point {
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  const dx = toward[0] - cx;
  const dy = toward[1] - cy;
  const hw = r.w / 2;
  const hh = r.h / 2;
  if (Math.abs(dx) < 1e-3 && Math.abs(dy) < 1e-3) return [cx, cy];

  let t: number;
  if (shape === "diamond") {
    t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
  } else if (
    shape === "circle" ||
    shape === "doubleCircle" ||
    shape === "start" ||
    shape === "end"
  ) {
    t = hw / Math.hypot(dx, dy);
  } else {
    const tx = Math.abs(dx) > 1e-3 ? hw / Math.abs(dx) : Infinity;
    const ty = Math.abs(dy) > 1e-3 ? hh / Math.abs(dy) : Infinity;
    t = Math.min(tx, ty);
  }
  const clamped = Math.min(1, t);
  return [cx + dx * clamped, cy + dy * clamped];
}

function selfLoopPoints(r: Rect, s: number): Point[] {
  const x = r.x + r.w;
  const cy = r.y + r.h / 2;
  const d = r.h / 4;
  return [
    [x, cy - d],
    [x + s * 1.5, cy - d],
    [x + s * 1.5, cy + d],
    [x, cy + d],
  ];
}

function smoothBSpline(points: readonly Point[]): Point[] {
  if (points.length <= 2) return [...points];
  const out: Point[] = [points[0]!];
  const lerp = (a: Point, b: Point, wa: number, wb: number): Point => {
    const w = wa + wb;
    return [(a[0] * wa + b[0] * wb) / w, (a[1] * wa + b[1] * wb) / w];
  };
  const cubic = (p0: Point, c1: Point, c2: Point, p1: Point) => {
    for (let k = 1; k <= 8; k += 1) {
      const t = k / 8;
      const u = 1 - t;
      const a = u * u * u;
      const b = 3 * u * u * t;
      const c = 3 * u * t * t;
      const d = t * t * t;
      out.push([
        a * p0[0] + b * c1[0] + c * c2[0] + d * p1[0],
        a * p0[1] + b * c1[1] + c * c2[1] + d * p1[1],
      ]);
    }
  };

  const first = lerp(points[0]!, points[1]!, 5, 1);
  out.push(first);
  let at = first;
  for (let i = 0; i + 2 < points.length; i += 1) {
    const x0 = points[i]!;
    const x1 = points[i + 1]!;
    const x2 = points[i + 2]!;
    const end: Point = [(x0[0] + 4 * x1[0] + x2[0]) / 6, (x0[1] + 4 * x1[1] + x2[1]) / 6];
    cubic(at, lerp(x0, x1, 2, 1), lerp(x0, x1, 1, 2), end);
    at = end;
  }
  const n = points.length;
  const x0 = points[n - 2]!;
  const x1 = points[n - 1]!;
  cubic(at, lerp(x0, x1, 2, 1), lerp(x0, x1, 1, 2), x1);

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

function curveRoute(
  plan: Plan,
  route: Route,
  dir: Dir,
  ends: readonly [readonly [Shape, Rect], readonly [Shape, Rect]],
  toSelf: boolean,
  s: number,
): [Point[], Point | undefined] {
  let points: Point[] = route.points.map((p) => placePoint(plan, p, dir));
  if (toSelf) {
    points = selfLoopPoints(ends[0][1], s);
  } else if (points.length >= 2) {
    const n = points.length;
    points[0] = clipToShape(ends[0][0], ends[0][1], points[1]!);
    points[n - 1] = clipToShape(ends[1][0], ends[1][1], points[n - 2]!);
  }

  const labelAt = route.label !== undefined ? placePoint(plan, route.label, dir) : undefined;
  let splitIdx: number | undefined;
  if (labelAt !== undefined) {
    for (let i = 1; i + 1 < points.length; i += 1) {
      const q = points[i]!;
      if (Math.abs(q[0] - labelAt[0]) < 0.01 && Math.abs(q[1] - labelAt[1]) < 0.01) {
        splitIdx = i;
        break;
      }
    }
  }
  const smoothed =
    splitIdx !== undefined
      ? [
          ...smoothBSpline(points.slice(0, splitIdx + 1)),
          ...smoothBSpline(points.slice(splitIdx)).slice(1),
        ]
      : smoothBSpline(points);
  return [smoothed, labelAt];
}

function drawGroupFrames(
  plan: Plan,
  dir: Dir,
  look: Look,
  out: DrawItem[],
): [Array<Rect | undefined>, number[]] {
  const boxes: Array<Rect | undefined> = plan.boxes.map((b) => {
    if (b[0] > b[2]) return undefined;
    const [x0, y0] = placePoint(plan, [b[0], b[1]], dir);
    const [x1, y1] = placePoint(plan, [b[2], b[3]], dir);
    return {
      x: Math.min(x0, x1),
      y: Math.min(y0, y1),
      w: Math.abs(x1 - x0),
      h: Math.abs(y1 - y0),
    };
  });
  const outerFirst = boxes
    .map((_, g) => g)
    .sort((a, b) => {
      const areaA = boxes[a] ? boxes[a]!.w * boxes[a]!.h : 0;
      const areaB = boxes[b] ? boxes[b]!.w * boxes[b]!.h : 0;
      return areaB - areaA;
    });
  for (const g of outerFirst) {
    const rect = boxes[g];
    if (rect === undefined) continue;
    out.push({ kind: "fill", rect, color: look.groupFill, radius: GROUP_RADIUS });
    out.push({
      kind: "path",
      strokes: outlineStrokes(rect, GROUP_RADIUS),
      width: 1,
      color: look.groupBorder,
    });
  }
  return [boxes, outerFirst];
}

function drawGroupTitles(
  cx: LayoutContext,
  boxes: ReadonlyArray<Rect | undefined>,
  order: readonly number[],
  titles: readonly Label[],
  s: number,
  look: Look,
  out: DrawItem[],
): void {
  for (const g of order) {
    const rect = boxes[g];
    const title = titles[g];
    if (rect === undefined || title === undefined || title.w <= 0) continue;
    const inset = s * 0.6;
    const tx = title.w + inset * 2 <= rect.w ? rect.x + inset + title.w / 2 : rect.x + rect.w / 2;
    const ty = rect.y + s * 0.2 + title.h / 2;
    out.push({
      kind: "fill",
      rect: {
        x: tx - title.w / 2 - s * 0.2,
        y: ty - title.h / 2,
        w: title.w + s * 0.4,
        h: title.h,
      },
      color: look.groupFill,
      radius: 2,
    });
    cx.putLabel(title, tx, ty, out);
  }
}

function drawEdgeLabels(
  cx: LayoutContext,
  labels: readonly Label[],
  placed: Array<{ edge: number; at: [number, number]; bg: Color }>,
  dir: Dir,
  size: readonly [number, number],
  s: number,
  out: DrawItem[],
): void {
  const px = s * 0.3;
  const py = s * 0.1;
  const gap = s * 0.2;
  const half = (k: number): [number, number] => [labels[k]!.w / 2 + px, labels[k]!.h / 2 + py];
  const across = dir === "down" || dir === "up";

  for (let i = 1; i < placed.length; i += 1) {
    for (let iter = 0; iter < placed.length; iter += 1) {
      const cur = placed[i]!;
      const [hw, hh] = half(cur.edge);
      let hit: [number, number, number, number] | undefined;
      for (let j = 0; j < i; j += 1) {
        const other = placed[j]!;
        const [ow, oh] = half(other.edge);
        const dx = cur.at[0] - other.at[0];
        const dy = cur.at[1] - other.at[1];
        const ox = hw + ow + gap - Math.abs(dx);
        const oy = hh + oh + gap - Math.abs(dy);
        if (ox > 0 && oy > 0) {
          hit = [dx, dy, ox, oy];
          break;
        }
      }
      if (hit === undefined) break;
      const [dx, dy, ox, oy] = hit;
      if (across) {
        const side = dx < 0 ? -1 : 1;
        cur.at[0] = Math.max(hw, Math.min(Math.max(hw, size[0] - hw), cur.at[0] + side * ox));
      } else {
        const side = dy < 0 ? -1 : 1;
        cur.at[1] = Math.max(hh, Math.min(Math.max(hh, size[1] - hh), cur.at[1] + side * oy));
      }
    }
  }

  for (const item of placed) {
    cx.edgeLabel(labels[item.edge]!, item.at, s, item.bg, out);
  }
}

function drawFlowEdge(
  edge: FlowEdge,
  rawPoints: readonly Point[],
  s: number,
  look: Look,
  out: DrawItem[],
): void {
  if (edge.line === "hidden" || rawPoints.length < 2) return;
  const width = edge.line === "thick" ? EDGE_THICK : EDGE_WIDTH;
  const points: Point[] = [...rawPoints];
  const len = s * 0.6;

  for (const [head, atEnd] of [
    [edge.head, true],
    [edge.tail, false],
  ] as const) {
    if (head === "none") continue;
    const n = points.length;
    const [tip, from] = atEnd ? [points[n - 1]!, points[n - 2]!] : [points[0]!, points[1]!];
    const base = drawArrowHead(head, tip, from, len, look.line, out);
    if (atEnd) points[n - 1] = base;
    else points[0] = base;
  }

  out.push({
    kind: "path",
    strokes: [{ kind: "polyline", points }],
    width,
    color: look.line,
    dash: edge.line === "dotted" ? [s * 0.25, s * 0.25] : undefined,
  });
}

export function boxedLayout(
  cx: LayoutContext,
  flow: FlowDiagram,
  sizes: ReadonlyArray<readonly [number, number]>,
  s: number,
  wrap: number,
  look: Look,
  out: DrawItem[],
  drawEdge: (edgeIdx: number, points: readonly Point[], out: DrawItem[]) => void,
): [Rect[], number, number] {
  const edgeLabels = flow.edges.map((e) =>
    cx.label(e.label, s * 0.85, look.softText, s * 10 * Math.max(wrap, 0.8)),
  );
  const titles = flow.groups.map((g) => cx.label(g.title, s * 0.85, look.title, s * 16));
  const heights = titles.map((t) => t.h);

  let plan = layoutRank(flow, sizes, edgeLabels, heights, s, flow.dir);
  let [squared, room] = squareRoutes(plan, flow, sizes, edgeLabels, s, "spread");
  if (room.some((more) => more > 0.5)) {
    plan = layoutRank(flow, sizes, edgeLabels, heights, s, flow.dir, room);
    squared = squareRoutes(plan, flow, sizes, edgeLabels, s, "spread")[0];
  }

  const rects: Rect[] = plan.centers.map((c, i) => {
    const [px, py] = placePoint(plan, c, flow.dir);
    const [w, h] = sizes[i]!;
    return { x: px - w / 2, y: py - h / 2, w, h };
  });

  const [boxes, outerFirst] = drawGroupFrames(plan, flow.dir, look, out);
  const vertical = flow.dir === "down" || flow.dir === "up";
  const w = vertical ? plan.cross : plan.along;
  const h = vertical ? plan.along : plan.cross;

  const placedLabels: Array<{ edge: number; at: [number, number]; bg: Color }> = [];
  flow.edges.forEach((edge, k) => {
    const route = plan.routes[k];
    if (route === undefined) return;
    const ends = [
      ["rect", rects[edge.from]!] as const,
      ["rect", rects[edge.to]!] as const,
    ] as const;
    const sq = squared[k];
    const [points, labelAt] =
      sq !== undefined ? sq : curveRoute(plan, route, flow.dir, ends, edge.from === edge.to, s);
    if (points.length < 2) return;
    drawEdge(k, points, out);
    if (edge.label.length > 0) {
      const at = labelAt ?? points[Math.floor(points.length / 2)]!;
      placedLabels.push({ edge: k, at: [at[0], at[1]], bg: behindRoute(look, route) });
    }
  });

  drawEdgeLabels(cx, edgeLabels, placedLabels, flow.dir, [w, h], s, out);
  drawGroupTitles(cx, boxes, outerFirst, titles, s, look, out);
  return [rects, w, h];
}

interface EmbeddedSubgraph {
  readonly nodeIdx: number;
  readonly items: DrawItem[];
  readonly size: readonly [number, number];
}

function layoutFlowchartFlat(
  cx: LayoutContext,
  f: FlowDiagram,
  s: number,
  wrap: number,
  look: Look,
  embedded: readonly EmbeddedSubgraph[],
  out: DrawItem[],
  portsMode: PortsMode = "shared",
): [number, number] {
  const vertical = f.dir === "down" || f.dir === "up";
  const embeddedByNode = new Map(embedded.map((e) => [e.nodeIdx, e]));
  const labels = f.nodes.map((n) => cx.label(n.label, s, look.text, s * 14 * wrap));
  const sizes: Array<[number, number]> = f.nodes.map((n, i) => {
    const emb = embeddedByNode.get(i);
    if (emb !== undefined) return [emb.size[0], emb.size[1]];
    return shapeSize(n.shape, labels[i]!.w, labels[i]!.h, s, vertical);
  });
  const edgeLabels = f.edges.map((e) =>
    cx.label(e.label, s * 0.85, look.softText, s * 10 * Math.max(wrap, 0.8)),
  );
  const titles = f.groups.map((g) => cx.label(g.title, s * 0.85, look.title, s * 16));
  const heights = titles.map((t) => t.h);

  let plan = layoutRank(f, sizes, edgeLabels, heights, s, f.dir);
  let [squared, room] = squareRoutes(plan, f, sizes, edgeLabels, s, portsMode);
  if (room.some((more) => more > 0.5)) {
    plan = layoutRank(f, sizes, edgeLabels, heights, s, f.dir, room);
    squared = squareRoutes(plan, f, sizes, edgeLabels, s, portsMode)[0];
  }

  const w = vertical ? plan.cross : plan.along;
  const h = vertical ? plan.along : plan.cross;
  const rectOf = (i: number): Rect => {
    const [px, py] = placePoint(plan, plan.centers[i]!, f.dir);
    const [nw, nh] = sizes[i]!;
    return { x: px - nw / 2, y: py - nh / 2, w: nw, h: nh };
  };

  const [boxes, outerFirst] = drawGroupFrames(plan, f.dir, look, out);
  const placedLabels: Array<{ edge: number; at: [number, number]; bg: Color }> = [];

  f.edges.forEach((edge, k) => {
    const route = plan.routes[k];
    if (route === undefined) return;
    const ends = [
      [f.nodes[edge.from]!.shape, rectOf(edge.from)] as const,
      [f.nodes[edge.to]!.shape, rectOf(edge.to)] as const,
    ] as const;
    const sq = squared[k];
    const [points, labelAt] =
      sq !== undefined ? sq : curveRoute(plan, route, f.dir, ends, edge.from === edge.to, s);
    drawFlowEdge(edge, points, s, look, out);
    if (edge.label.length > 0) {
      const at = labelAt ?? points[Math.floor(points.length / 2)]!;
      placedLabels.push({ edge: k, at: [at[0], at[1]], bg: behindRoute(look, route) });
    }
  });

  drawEdgeLabels(cx, edgeLabels, placedLabels, f.dir, [w, h], s, out);
  drawGroupTitles(cx, boxes, outerFirst, titles, s, look, out);

  f.nodes.forEach((node, i) => {
    const r = rectOf(i);
    const emb = embeddedByNode.get(i);
    if (emb !== undefined) {
      for (const item of emb.items) out.push(moveItem(item, r.x, r.y));
      return;
    }
    drawShape(node.shape, r, look, out);
    const dy = node.shape === "cylinder" ? cylinderRy(r.w) / 2 : 0;
    cx.putLabel(labels[i]!, r.x + r.w / 2, r.y + r.h / 2 + dy, out);
  });

  return normalizeBounds(out, w, h);
}

function layoutFlowchartWithLocalDirs(
  cx: LayoutContext,
  f: FlowDiagram,
  s: number,
  wrap: number,
  look: Look,
  out: DrawItem[],
): [number, number] | undefined {
  const memberSets = f.groups.map((g) => new Set(g.members));
  const independent: Array<[number, Dir]> = [];

  f.groups.forEach((g, gi) => {
    if (g.dir === undefined || g.dir === f.dir || g.members.length === 0) return;
    const nested = f.groups.some((other, oi) => {
      if (oi === gi) return false;
      const bigger =
        other.members.length > g.members.length ||
        (other.members.length === g.members.length && oi < gi);
      return bigger && g.members.every((m) => memberSets[oi]!.has(m));
    });
    if (nested) return;
    const crosses = f.edges.some((e) => memberSets[gi]!.has(e.from) !== memberSets[gi]!.has(e.to));
    if (!crosses) independent.push([gi, g.dir]);
  });

  if (independent.length === 0) return undefined;

  const remapEdges = (map: ReadonlyArray<number | undefined>): FlowEdge[] => {
    const outEdges: FlowEdge[] = [];
    for (const e of f.edges) {
      const from = map[e.from];
      const to = map[e.to];
      if (from !== undefined && to !== undefined) outEdges.push({ ...e, from, to });
    }
    return outEdges;
  };

  const owner = new Array<number | undefined>(f.nodes.length).fill(undefined);
  const subBlocks: Array<[DrawItem[], [number, number]]> = [];
  const absorbed = new Array<boolean>(f.groups.length).fill(false);

  independent.forEach(([gi, dir], slot) => {
    const members = f.groups[gi]!.members;
    const remap = new Array<number | undefined>(f.nodes.length).fill(undefined);
    const nodes: FlowNode[] = [];
    members.forEach((oldIdx, newIdx) => {
      owner[oldIdx] = slot;
      remap[oldIdx] = newIdx;
      nodes.push({ ...f.nodes[oldIdx]! });
    });
    const edges = remapEdges(remap);
    const groups: FlowGroup[] = [];
    f.groups.forEach((og, oi) => {
      if (og.members.length > 0 && og.members.every((m) => remap[m] !== undefined)) {
        absorbed[oi] = true;
        groups.push({
          title: og.title,
          members: og.members.map((m) => remap[m]!),
          dir: oi === gi ? undefined : og.dir,
        });
      }
    });
    const subItems: DrawItem[] = [];
    const size = layoutFlowchart(cx, { dir, nodes, edges, groups }, s, wrap, look, subItems);
    subBlocks.push([subItems, size]);
  });

  if (subBlocks.length === 1 && owner.every((o) => o !== undefined)) {
    const [items, size] = subBlocks[0]!;
    out.push(...items);
    return size;
  }

  const outerRemap = new Array<number | undefined>(f.nodes.length).fill(undefined);
  const outerNodes: FlowNode[] = [];
  f.nodes.forEach((node, i) => {
    if (owner[i] === undefined) {
      outerRemap[i] = outerNodes.length;
      outerNodes.push({ ...node });
    }
  });
  const embedded: EmbeddedSubgraph[] = subBlocks.map(([items, size]) => {
    const nodeIdx = outerNodes.length;
    outerNodes.push({ id: "", label: "", shape: "rect" });
    return { nodeIdx, items, size };
  });
  const outerEdges = remapEdges(outerRemap);
  const outerGroups: FlowGroup[] = [];
  f.groups.forEach((g, oi) => {
    if (absorbed[oi]) return;
    const members = g.members.map((m) => outerRemap[m]).filter((m): m is number => m !== undefined);
    if (members.length > 0) outerGroups.push({ title: g.title, members, dir: g.dir });
  });

  return layoutFlowchartFlat(
    cx,
    { dir: f.dir, nodes: outerNodes, edges: outerEdges, groups: outerGroups },
    s,
    wrap,
    look,
    embedded,
    out,
  );
}

export function layoutFlowchart(
  cx: LayoutContext,
  f: FlowDiagram,
  s: number,
  wrap: number,
  look: Look,
  out: DrawItem[],
): [number, number] {
  if (f.nodes.length === 0) return [0, 0];
  return (
    layoutFlowchartWithLocalDirs(cx, f, s, wrap, look, out) ??
    layoutFlowchartFlat(cx, f, s, wrap, look, [], out)
  );
}
