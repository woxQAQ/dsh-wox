/** Class diagram & ER diagram layouts ported from Winc's `winc-typeset/src/diagram/class.rs`. */

import type {
  ClassDiagram,
  ClassEnd,
  ErCard,
  ErDiagram,
  FlowDiagram,
  FlowEdge,
  FlowNode,
} from "./ast.ts";
import { boxedLayout } from "./layout-flow.ts";
import {
  EDGE_WIDTH,
  NODE_RADIUS,
  normalizeBounds,
  outlineStrokes,
  type DrawItem,
  type Label,
  type LayoutContext,
  type Look,
  type Point,
  type Rect,
  type Stroke,
} from "./scene.ts";

const PAD_X = 0.8;
const PAD_Y = 0.4;

function unitVec(tip: Point, from: Point): [number, number] {
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const d = Math.max(1e-3, Math.hypot(dx, dy));
  return [dx / d, dy / d];
}

function headHeight(note: Label | undefined, name: Label, s: number): number {
  return (note?.h ?? 0) + name.h + s * PAD_Y * 2;
}

function rowsHeight(rows: readonly Label[], s: number): number {
  return rows.reduce((sum, l) => sum + l.h, 0) + s * PAD_Y * 2;
}

function drawBoxFrame(
  r: Rect,
  head: number,
  cuts: readonly number[],
  look: Look,
  out: DrawItem[],
): void {
  out.push({ kind: "fill", rect: r, color: look.fill, radius: NODE_RADIUS });
  const headRect: Rect = { x: r.x, y: r.y, w: r.w, h: Math.min(head, r.h) };
  const bottom = head >= r.h ? NODE_RADIUS : 0;
  out.push({
    kind: "corners",
    rect: headRect,
    color: look.head,
    radii: [NODE_RADIUS, NODE_RADIUS, bottom, bottom],
  });
  const strokes: Stroke[] = outlineStrokes(r, NODE_RADIUS);
  for (const cutY of cuts) {
    strokes.push({ kind: "line", x0: r.x, y0: r.y + cutY, x1: r.x + r.w, y1: r.y + cutY });
  }
  out.push({ kind: "path", strokes, width: 1, color: look.border });
}

function plainNode(): FlowNode {
  return { id: "", label: "", shape: "rect" };
}

function plainEdge(from: number, to: number, label: string): FlowEdge {
  return { from, to, label, line: "solid", head: "none", tail: "none", span: 1 };
}

function drawUmlEnd(
  end: ClassEnd,
  tip: Point,
  from: Point,
  len: number,
  look: Look,
  out: DrawItem[],
): Point {
  const [ux, uy] = unitVec(tip, from);
  const nx = -uy;
  const ny = ux;
  const at = (k: number, side: number): Point => [
    tip[0] - ux * len * k + nx * len * side,
    tip[1] - uy * len * k + ny * len * side,
  ];
  const hollow = (points: Point[]) => {
    out.push({ kind: "polygon", points, color: look.labelBg });
    out.push({
      kind: "path",
      strokes: [{ kind: "polyline", points, closed: true }],
      width: EDGE_WIDTH,
      color: look.line,
    });
  };

  switch (end) {
    case "none":
      return tip;
    case "triangle":
      hollow([tip, at(1, 0.5), at(1, -0.5)]);
      return at(1, 0);
    case "diamond":
    case "openDiamond": {
      const pts = [tip, at(0.6, 0.35), at(1.2, 0), at(0.6, -0.35)];
      if (end === "diamond") out.push({ kind: "polygon", points: pts, color: look.line });
      else hollow(pts);
      return at(1.2, 0);
    }
    case "arrow": {
      const a = at(0.8, 0.4);
      const b = at(0.8, -0.4);
      out.push({
        kind: "path",
        strokes: [
          { kind: "line", x0: a[0], y0: a[1], x1: tip[0], y1: tip[1] },
          { kind: "line", x0: tip[0], y0: tip[1], x1: b[0], y1: b[1] },
        ],
        width: EDGE_WIDTH,
        color: look.line,
      });
      return tip;
    }
    case "lollipop": {
      const r = len * 0.3;
      const c = at(0.3, 0);
      out.push({
        kind: "fill",
        rect: { x: c[0] - r, y: c[1] - r, w: r * 2, h: r * 2 },
        color: look.labelBg,
        radius: r,
      });
      out.push({
        kind: "path",
        strokes: [{ kind: "circle", cx: c[0], cy: c[1], r }],
        width: EDGE_WIDTH,
        color: look.line,
      });
      return at(0.6, 0);
    }
  }
}

function drawErEnd(
  card: ErCard,
  tip: Point,
  from: Point,
  len: number,
  look: Look,
  out: DrawItem[],
): void {
  const [ux, uy] = unitVec(tip, from);
  const nx = -uy;
  const ny = ux;
  const at = (k: number, side: number): Point => [
    tip[0] - ux * len * k + nx * len * side,
    tip[1] - uy * len * k + ny * len * side,
  ];
  const bar = (k: number): Stroke => {
    const a = at(k, 0.4);
    const b = at(k, -0.4);
    return { kind: "line", x0: a[0], y0: a[1], x1: b[0], y1: b[1] };
  };

  const strokes: Stroke[] = [];
  const many = card === "zeroOrMore" || card === "oneOrMore";
  if (many) {
    const root = at(0.65, 0);
    for (const side of [0.45, 0, -0.45]) {
      const p = at(0, side);
      strokes.push({ kind: "line", x0: root[0], y0: root[1], x1: p[0], y1: p[1] });
    }
  } else {
    strokes.push(bar(0.35));
  }

  const far = many ? 0.95 : 0.7;
  let ring: Point | undefined;
  if (card === "exactlyOne" || card === "oneOrMore") {
    strokes.push(bar(far));
  } else {
    ring = at(far + 0.2, 0);
  }

  out.push({ kind: "path", strokes, width: EDGE_WIDTH, color: look.line });
  if (ring !== undefined) {
    const r = len * 0.2;
    out.push({
      kind: "fill",
      rect: { x: ring[0] - r, y: ring[1] - r, w: r * 2, h: r * 2 },
      color: look.labelBg,
      radius: r,
    });
    out.push({
      kind: "path",
      strokes: [{ kind: "circle", cx: ring[0], cy: ring[1], r }],
      width: EDGE_WIDTH,
      color: look.line,
    });
  }
}

function putNearEnd(
  cx: LayoutContext,
  label: Label,
  tip: Point,
  from: Point,
  s: number,
  out: DrawItem[],
): void {
  if (label.w <= 0) return;
  const [ux, uy] = unitVec(tip, from);
  const nx = -uy;
  const ny = ux;
  const along = s * 1.4 + (label.w * Math.abs(ux) + label.h * Math.abs(uy)) / 2;
  const side = s * 0.3 + (label.w * Math.abs(nx) + label.h * Math.abs(ny)) / 2;
  cx.putLabel(label, tip[0] - ux * along + nx * side, tip[1] - uy * along + ny * side, out);
}

export function layoutClassDiagram(
  cx: LayoutContext,
  c: ClassDiagram,
  s: number,
  wrap: number,
  look: Look,
  out: DrawItem[],
): [number, number] {
  const max = s * 24 * wrap;
  const boxes = c.classes.map((k) => ({
    note:
      k.annotation !== undefined
        ? cx.label(`«${k.annotation}»`, s * 0.8, look.softText, max)
        : undefined,
    name: cx.label(k.label, s, look.text, max, true),
    attrs: k.attributes.map((a) => cx.label(a, s * 0.9, look.text, max)),
    methods: k.methods.map((m) => cx.label(m, s * 0.9, look.text, max)),
  }));

  const sizes: Array<[number, number]> = boxes.map(({ note, name, attrs, methods }) => {
    let w = name.w;
    if (note !== undefined) w = Math.max(w, note.w);
    for (const l of attrs) w = Math.max(w, l.w);
    for (const l of methods) w = Math.max(w, l.w);
    let h = headHeight(note, name, s);
    if (attrs.length > 0 || methods.length > 0) {
      h += rowsHeight(attrs, s) + rowsHeight(methods, s);
    }
    return [Math.max(w + s * PAD_X * 2, s * 6), h];
  });

  const flow: FlowDiagram = {
    dir: c.dir,
    nodes: c.classes.map(plainNode),
    edges: c.relations.map((r) => plainEdge(r.from, r.to, r.label)),
    groups: c.groups,
  };
  const cards = c.relations.map(
    (r) =>
      [
        cx.label(r.fromCard, s * 0.8, look.softText, max),
        cx.label(r.toCard, s * 0.8, look.softText, max),
      ] as const,
  );

  const [rects, w, h] = boxedLayout(cx, flow, sizes, s, wrap, look, out, (k, points, drawOut) => {
    const r = c.relations[k]!;
    const line: Point[] = [...points];
    const len = s * 0.9;
    const n = line.length;
    const marks: DrawItem[] = [];
    line[n - 1] = drawUmlEnd(r.toEnd, line[n - 1]!, line[n - 2]!, len, look, marks);
    line[0] = drawUmlEnd(r.fromEnd, line[0]!, line[1]!, len, look, marks);
    drawOut.push({
      kind: "path",
      strokes: [{ kind: "polyline", points: line }],
      width: EDGE_WIDTH,
      color: look.line,
      dash: r.dotted ? [s * 0.3, s * 0.25] : undefined,
    });
    drawOut.push(...marks);
    const [fromCard, toCard] = cards[k]!;
    putNearEnd(cx, fromCard, points[0]!, points[1]!, s, drawOut);
    putNearEnd(cx, toCard, points[n - 1]!, points[n - 2]!, s, drawOut);
  });

  rects.forEach((rect, i) => {
    const { note, name, attrs, methods } = boxes[i]!;
    const head = headHeight(note, name, s);
    const cuts: number[] = [];
    if (attrs.length > 0 || methods.length > 0) {
      cuts.push(head, head + rowsHeight(attrs, s));
    }
    drawBoxFrame(rect, head, cuts, look, out);
    let y = rect.y + s * PAD_Y;
    const centerX = rect.x + rect.w / 2;
    if (note !== undefined) {
      cx.putLabel(note, centerX, y + note.h / 2, out);
      y += note.h;
    }
    cx.putLabel(name, centerX, y + name.h / 2, out);
    for (const [rows, top] of [
      [attrs, head],
      [methods, head + rowsHeight(attrs, s)],
    ] as const) {
      let rowY = rect.y + top + s * PAD_Y;
      for (const row of rows) {
        cx.pasteLabel(row, rect.x + s * PAD_X, rowY, out);
        rowY += row.h;
      }
    }
  });

  return normalizeBounds(out, w, h);
}

export function layoutErDiagram(
  cx: LayoutContext,
  er: ErDiagram,
  s: number,
  wrap: number,
  look: Look,
  out: DrawItem[],
): [number, number] {
  const max = s * 16 * wrap;
  const tables = er.entities.map((e) => ({
    name: cx.label(e.label, s, look.text, max, true),
    rows: e.attributes.map(
      (a) =>
        [
          cx.label(a.kind, s * 0.85, look.softText, max),
          cx.label(a.name, s * 0.85, look.text, max),
          cx.label(a.keys, s * 0.75, look.title, max),
          cx.label(a.comment, s * 0.8, look.softText, max),
        ] as const,
    ),
  }));

  const gap = s * 0.8;
  const grids = tables.map(({ rows }) => {
    const cols: [number, number, number, number] = [0, 0, 0, 0];
    const heights: number[] = [];
    for (const row of rows) {
      let rowH = 0;
      for (let c = 0; c < 4; c += 1) {
        cols[c] = Math.max(cols[c]!, row[c]!.w);
        rowH = Math.max(rowH, row[c]!.h);
      }
      heights.push(rowH + s * PAD_Y * 1.5);
    }
    return { cols, heights };
  });

  const sizes: Array<[number, number]> = tables.map(({ name }, i) => {
    const { cols, heights } = grids[i]!;
    const used = cols.filter((w) => w > 0);
    const tableW = used.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, used.length - 1);
    const w = Math.max(name.w, tableW) + s * PAD_X * 2;
    const h = name.h + s * PAD_Y * 2 + heights.reduce((sum, rh) => sum + rh, 0);
    return [Math.max(w, s * 6), h];
  });

  const flow: FlowDiagram = {
    dir: er.dir,
    nodes: er.entities.map(plainNode),
    edges: er.links.map((l) => plainEdge(l.from, l.to, l.label)),
    groups: [],
  };

  const [rects, w, h] = boxedLayout(cx, flow, sizes, s, wrap, look, out, (k, points, drawOut) => {
    const link = er.links[k]!;
    drawOut.push({
      kind: "path",
      strokes: [{ kind: "polyline", points }],
      width: EDGE_WIDTH,
      color: look.line,
      dash: link.identifying ? undefined : [s * 0.3, s * 0.25],
    });
    const n = points.length;
    const len = s * 1.1;
    drawErEnd(link.fromCard, points[0]!, points[1]!, len, look, drawOut);
    drawErEnd(link.toCard, points[n - 1]!, points[n - 2]!, len, look, drawOut);
  });

  rects.forEach((rect, i) => {
    const { name, rows } = tables[i]!;
    const { cols, heights } = grids[i]!;
    const head = name.h + s * PAD_Y * 2;
    drawBoxFrame(rect, head, rows.length > 0 ? [head] : [], look, out);
    cx.putLabel(name, rect.x + rect.w / 2, rect.y + head / 2, out);

    let y = rect.y + head;
    const sepLines: Stroke[] = [];
    rows.forEach((row, k) => {
      const rh = heights[k]!;
      let x = rect.x + s * PAD_X;
      for (let c = 0; c < 4; c += 1) {
        if (cols[c]! <= 0) continue;
        const lbl = row[c]!;
        cx.pasteLabel(lbl, x, y + (rh - lbl.h) / 2, out);
        x += cols[c]! + gap;
      }
      if (k > 0) {
        sepLines.push({ kind: "line", x0: rect.x, y0: y, x1: rect.x + rect.w, y1: y });
      }
      y += rh;
    });
    if (sepLines.length > 0) {
      out.push({ kind: "path", strokes: sepLines, width: 1, color: look.groupBorder });
    }
  });

  return normalizeBounds(out, w, h);
}
