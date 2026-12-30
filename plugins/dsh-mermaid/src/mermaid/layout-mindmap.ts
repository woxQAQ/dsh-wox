/** Mindmap layout ported from Winc's `winc-typeset/src/diagram/mindmap.rs`. */

import type { MindShape, MindmapDiagram, Shape } from "./ast.ts";
import {
  drawShape,
  mixColor,
  normalizeBounds,
  paletteColor,
  type Color,
  type DrawItem,
  type Label,
  type LayoutContext,
  type Look,
  type Point,
  type Rect,
} from "./scene.ts";

const LEVEL_GAP = 2.6;

interface Spot {
  readonly label: Label;
  readonly size: readonly [number, number];
  branch?: number | undefined;
  left: boolean;
  at: [number, number];
}

function shapeAt(shape: MindShape, depth: number): Shape | undefined {
  switch (shape) {
    case "plain":
      return depth <= 1 ? "round" : undefined;
    case "rect":
      return "rect";
    case "round":
    case "cloud":
      return "round";
    case "circle":
      return "circle";
    case "bang":
      return "stadium";
    case "hexagon":
      return "hexagon";
  }
}

function boxSize(shape: Shape | undefined, tw: number, th: number, s: number): [number, number] {
  const w = tw + s * 1.6;
  const h = th + s * 0.9;
  if (shape === undefined) return [tw + s * 0.4, th + s * 0.5];
  if (shape === "circle") {
    const d = Math.max(tw, th) + s * 1.2;
    return [d, d];
  }
  if (shape === "stadium" || shape === "hexagon") return [w + h / 2, h];
  return [w, h];
}

function branchColor(branch: number | undefined, look: Look): Color {
  return branch !== undefined ? paletteColor(branch) : look.title;
}

function attachPoint(spot: Spot, shape: Shape | undefined, outward: boolean): Point {
  const [x, y] = spot.at;
  const [w, h] = spot.size;
  const ex = outward ? x + w : x;
  return shape === undefined ? [ex, y + h] : [ex, y + h / 2];
}

function bendCurve(a: Point, b: Point): Point[] {
  const mid = (a[0] + b[0]) / 2;
  const c1: Point = [mid, a[1]];
  const c2: Point = [mid, b[1]];
  const pts: Point[] = [];
  for (let k = 0; k <= 16; k += 1) {
    const t = k / 16;
    const u = 1 - t;
    const p = u * u * u;
    const q = 3 * u * u * t;
    const r = 3 * u * t * t;
    const v = t * t * t;
    pts.push([
      p * a[0] + q * c1[0] + r * c2[0] + v * b[0],
      p * a[1] + q * c1[1] + r * c2[1] + v * b[1],
    ]);
  }
  return pts;
}

function placeSubtree(
  i: number,
  near: number,
  top: number,
  left: boolean,
  s: number,
  children: readonly number[][],
  extent: readonly number[],
  depth: readonly number[],
  spots: Spot[],
): void {
  const [w, h] = spots[i]!.size;
  const x = left ? near - s * LEVEL_GAP - w : near + s * LEVEL_GAP;
  spots[i]!.at = [x, top + (extent[i]! - h) / 2];
  spots[i]!.left = left;
  const kids = children[i]!;
  const gap = depth[i]! === 0 ? s : s * 0.5;
  const stacked = kids.reduce((sum, c) => sum + extent[c]!, 0) + gap * Math.max(0, kids.length - 1);
  let y = top + (extent[i]! - stacked) / 2;
  const outer = left ? x : x + w;
  for (const c of kids) {
    placeSubtree(c, outer, y, left, s, children, extent, depth, spots);
    y += extent[c]! + gap;
  }
}

export function layoutMindmap(
  cx: LayoutContext,
  m: MindmapDiagram,
  s: number,
  look: Look,
  out: DrawItem[],
): [number, number] {
  const n = m.nodes.length;
  if (n === 0) return [0, 0];

  const children: number[][] = Array.from({ length: n }, () => []);
  const depth = new Array<number>(n).fill(0);
  m.nodes.forEach((node, i) => {
    if (node.parent !== undefined) {
      children[node.parent]!.push(i);
      depth[i] = depth[node.parent]! + 1;
    }
  });

  const spots: Spot[] = m.nodes.map((node, i) => {
    const size = depth[i] === 0 ? s * 1.15 : depth[i] === 1 ? s : s * 0.9;
    const bold = depth[i] === 0;
    const label = cx.label(node.label, size, look.text, s * 14, bold);
    return {
      label,
      size: boxSize(shapeAt(node.shape, depth[i]!), label.w, label.h, s),
      left: false,
      at: [0, 0],
    };
  });

  children[0]!.forEach((c, k) => {
    spots[c]!.branch = k;
  });
  for (let i = 1; i < n; i += 1) {
    const p = m.nodes[i]!.parent;
    if (p !== undefined && p !== 0) spots[i]!.branch = spots[p]!.branch;
  }

  const gapFor = (d: number) => (d <= 1 ? s * 1.0 : s * 0.5);
  const extent = new Array<number>(n).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) {
    const kids = children[i]!;
    const stacked =
      kids.reduce((sum, c) => sum + extent[c]!, 0) +
      gapFor(depth[i]! + 1) * Math.max(0, kids.length - 1);
    extent[i] = Math.max(spots[i]!.size[1], stacked);
  }

  const right: number[] = [];
  const left: number[] = [];
  let rh = 0;
  let lh = 0;
  for (const c of children[0]!) {
    if (rh <= lh) {
      rh += extent[c]! + gapFor(1);
      right.push(c);
    } else {
      lh += extent[c]! + gapFor(1);
      left.push(c);
    }
  }

  const [rw, rh0] = spots[0]!.size;
  spots[0]!.at = [-rw / 2, -rh0 / 2];

  for (const [side, isLeft] of [
    [right, false],
    [left, true],
  ] as const) {
    const total =
      side.reduce((sum, c) => sum + extent[c]!, 0) + gapFor(1) * Math.max(0, side.length - 1);
    let top = -total / 2;
    const near = isLeft ? -rw / 2 : rw / 2;
    for (const c of side) {
      placeSubtree(c, near, top, isLeft, s, children, extent, depth, spots);
      top += extent[c]! + gapFor(1);
    }
  }

  for (let i = 1; i < n; i += 1) {
    const p = m.nodes[i]!.parent ?? 0;
    const color = branchColor(spots[i]!.branch, look);
    const from = attachPoint(spots[p]!, shapeAt(m.nodes[p]!.shape, depth[p]!), !spots[i]!.left);
    const to = attachPoint(spots[i]!, shapeAt(m.nodes[i]!.shape, depth[i]!), spots[i]!.left);
    const width = depth[i] === 1 ? s * 0.2 : s * 0.12;
    out.push({
      kind: "path",
      strokes: [{ kind: "polyline", points: bendCurve(from, to) }],
      width,
      color,
    });
  }

  spots.forEach((spot, i) => {
    const shape = shapeAt(m.nodes[i]!.shape, depth[i]!);
    const r: Rect = { x: spot.at[0], y: spot.at[1], w: spot.size[0], h: spot.size[1] };
    const centerX = r.x + r.w / 2;
    const centerY = r.y + r.h / 2;
    const color = branchColor(spot.branch, look);
    if (shape === undefined) {
      const y = r.y + r.h;
      out.push({
        kind: "path",
        strokes: [{ kind: "line", x0: r.x, y0: y, x1: r.x + r.w, y1: y }],
        width: s * 0.12,
        color,
      });
      cx.putLabel(spot.label, centerX, r.y + (r.h - s * 0.2) / 2, out);
    } else {
      let strength: number;
      if (spot.branch === undefined) strength = look.dark ? 0.3 : 0.16;
      else if (depth[i] === 1) strength = look.dark ? 0.3 : 0.18;
      else strength = look.dark ? 0.16 : 0.08;
      const tinted: Look = {
        ...look,
        fill: mixColor(look.labelBg, color, strength),
        border: mixColor(look.labelBg, color, 0.6),
      };
      drawShape(shape, r, tinted, out);
      cx.putLabel(spot.label, centerX, centerY, out);
    }
  });

  return normalizeBounds(out, 0, 0);
}
