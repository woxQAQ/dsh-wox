/**
 * Drawing primitives, color palette/mixing, text wrapping, and shared shape
 * geometry for the native Mermaid layout engine.
 */

import type { EdgeHead, Shape } from "./ast.ts";

export type Point = readonly [number, number];

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface Color {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export function hexColor(hex: number): Color {
  return {
    r: ((hex >> 16) & 0xff) / 255,
    g: ((hex >> 8) & 0xff) / 255,
    b: (hex & 0xff) / 255,
    a: 1,
  };
}

export function mixColor(a: Color, b: Color, t: number): Color {
  return {
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
    a: 1,
  };
}

export function withAlpha(c: Color, alpha: number): Color {
  return { r: c.r, g: c.g, b: c.b, a: alpha };
}

export function colorToCss(c: Color): string {
  const r = Math.round(Math.max(0, Math.min(1, c.r)) * 255);
  const g = Math.round(Math.max(0, Math.min(1, c.g)) * 255);
  const b = Math.round(Math.max(0, Math.min(1, c.b)) * 255);
  if (c.a >= 0.999) {
    return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
  }
  return `rgba(${r}, ${g}, ${b}, ${Number(c.a.toFixed(3))})`;
}

export const PALETTE: readonly number[] = [
  0x4e79a7, 0xf28e2b, 0xe15759, 0x76b7b2, 0x59a14f, 0xedc948, 0xb07aa1, 0xff9da7, 0x9c755f,
  0xbab0ac,
];

export function paletteColor(k: number): Color {
  return hexColor(PALETTE[k % PALETTE.length]!);
}

export const NOTE_TINT = hexColor(0xe8b339);
export const EDGE_WIDTH = 1.25;
export const EDGE_THICK = 2.5;
export const NODE_RADIUS = 4;
export const ROUND_RADIUS = 10;
export const GROUP_RADIUS = 8;
export const NARROW_WRAP = 0.7;
export const TEXT_RATIO = 0.875;
export const FIT_MIN_SCALE = 0.5;

export interface Look {
  readonly text: Color;
  readonly softText: Color;
  readonly fill: Color;
  readonly border: Color;
  readonly line: Color;
  readonly labelBg: Color;
  readonly groupFill: Color;
  readonly groupBorder: Color;
  readonly title: Color;
  readonly noteFill: Color;
  readonly noteBorder: Color;
  readonly head: Color;
  readonly dark: boolean;
}

export function createLook(text: Color, page: Color, accent: Color, dark: boolean): Look {
  const ink = (t: number) => mixColor(page, text, t);
  return {
    text,
    softText: ink(0.72),
    fill: ink(dark ? 0.07 : 0.045),
    border: ink(0.2),
    line: ink(0.48),
    labelBg: page,
    groupFill: ink(dark ? 0.03 : 0.018),
    groupBorder: ink(0.14),
    title: accent,
    noteFill: mixColor(page, NOTE_TINT, dark ? 0.16 : 0.2),
    noteBorder: mixColor(page, NOTE_TINT, 0.55),
    head: ink(dark ? 0.13 : 0.09),
    dark,
  };
}

export const DEFAULT_LIGHT_LOOK = createLook(
  hexColor(0x1f2328),
  hexColor(0xffffff),
  hexColor(0x2563eb),
  false,
);

export const DEFAULT_DARK_LOOK = createLook(
  hexColor(0xe6edf3),
  hexColor(0x161b22),
  hexColor(0x60a5fa),
  true,
);

export type Stroke =
  | {
      readonly kind: "line";
      readonly x0: number;
      readonly y0: number;
      readonly x1: number;
      readonly y1: number;
    }
  | { readonly kind: "polyline"; readonly points: readonly Point[]; readonly closed?: boolean }
  | { readonly kind: "roundedRect"; readonly rect: Rect; readonly radius: number }
  | { readonly kind: "circle"; readonly cx: number; readonly cy: number; readonly r: number };

export type DrawItem =
  | { readonly kind: "fill"; readonly rect: Rect; readonly color: Color; readonly radius: number }
  | {
      readonly kind: "corners";
      readonly rect: Rect;
      readonly color: Color;
      readonly radii: readonly [number, number, number, number];
    }
  | { readonly kind: "polygon"; readonly points: readonly Point[]; readonly color: Color }
  | {
      readonly kind: "path";
      readonly strokes: readonly Stroke[];
      readonly width: number;
      readonly color: Color;
      readonly dash?: readonly [number, number] | undefined;
    }
  | {
      readonly kind: "text";
      readonly x: number;
      readonly y: number;
      readonly text: string;
      readonly size: number;
      readonly bold: boolean;
      readonly color: Color;
      readonly align: "center" | "left";
      readonly width: number;
    };

export interface Label {
  readonly lines: readonly string[];
  readonly w: number;
  readonly h: number;
  readonly size: number;
  readonly bold: boolean;
  readonly color: Color;
  readonly lineHeight: number;
}

export type TextMeasure = (text: string, size: number, bold: boolean) => number;

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x20000 && cp <= 0x2fffd) ||
    (cp >= 0x1f300 && cp <= 0x1faff)
  );
}

/** Deterministic fallback text width estimator for non-DOM environments and tests. */
export function estimateTextWidth(text: string, size: number, bold: boolean): number {
  let units = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    if (isWideCodePoint(cp)) {
      units += 1.0;
    } else if (ch === " ") {
      units += 0.3;
    } else if ("iIl1.,;:|!'`".includes(ch)) {
      units += 0.34;
    } else if ("MW@#%&".includes(ch)) {
      units += 0.85;
    } else if (cp >= 0x41 && cp <= 0x5a) {
      units += 0.68;
    } else {
      units += 0.56;
    }
  }
  return units * size * (bold ? 1.06 : 1);
}

function splitWrapUnits(line: string): string[] {
  const tokens: string[] = [];
  let buf = "";
  for (const ch of line) {
    const cp = ch.codePointAt(0)!;
    if (ch === " ") {
      if (buf.length > 0) {
        tokens.push(buf);
        buf = "";
      }
      tokens.push(" ");
    } else if (isWideCodePoint(cp)) {
      if (buf.length > 0) {
        tokens.push(buf);
        buf = "";
      }
      tokens.push(ch);
    } else {
      buf += ch;
    }
  }
  if (buf.length > 0) tokens.push(buf);
  return tokens;
}

export class LayoutContext {
  constructor(private readonly measureFn: TextMeasure = estimateTextWidth) {}

  measure(text: string, size: number, bold = false): number {
    return this.measureFn(text, size, bold);
  }

  label(text: string, size: number, color: Color, max: number, bold = false): Label {
    const lineHeight = size * 1.35;
    if (text.length === 0) {
      return { lines: [], w: 0, h: 0, size, bold, color, lineHeight };
    }
    const outLines: string[] = [];
    let widest = 0;

    for (const rawLine of text.split("\n")) {
      if (rawLine.length === 0) {
        outLines.push("");
        continue;
      }
      const fullW = this.measure(rawLine, size, bold);
      if (fullW <= max) {
        outLines.push(rawLine);
        widest = Math.max(widest, fullW);
        continue;
      }

      const units = splitWrapUnits(rawLine);
      let cur = "";
      let curW = 0;
      for (const unit of units) {
        if (cur.length === 0 && unit === " ") continue;
        const candidate = cur + unit;
        const candW = this.measure(candidate, size, bold);
        if (cur.length > 0 && candW > max) {
          const trimmed = cur.trimEnd();
          outLines.push(trimmed);
          widest = Math.max(widest, this.measure(trimmed, size, bold));
          if (unit === " ") {
            cur = "";
            curW = 0;
          } else {
            cur = unit;
            curW = this.measure(unit, size, bold);
          }
        } else {
          cur = candidate;
          curW = candW;
        }
      }
      if (cur.length > 0) {
        const trimmed = cur.trimEnd();
        outLines.push(trimmed);
        widest = Math.max(widest, Math.max(curW, this.measure(trimmed, size, bold)));
      }
    }

    return {
      lines: outLines,
      w: Math.ceil(widest),
      h: outLines.length * lineHeight,
      size,
      bold,
      color,
      lineHeight,
    };
  }

  putLabel(label: Label, cx: number, cy: number, out: DrawItem[]): void {
    if (label.lines.length === 0) return;
    const top = cy - label.h / 2;
    for (let i = 0; i < label.lines.length; i += 1) {
      const text = label.lines[i]!;
      if (text.length === 0) continue;
      out.push({
        kind: "text",
        x: cx,
        y: top + (i + 0.5) * label.lineHeight,
        text,
        size: label.size,
        bold: label.bold,
        color: label.color,
        align: "center",
        width: this.measure(text, label.size, label.bold),
      });
    }
  }

  pasteLabel(label: Label, left: number, top: number, out: DrawItem[]): void {
    if (label.lines.length === 0) return;
    for (let i = 0; i < label.lines.length; i += 1) {
      const text = label.lines[i]!;
      if (text.length === 0) continue;
      out.push({
        kind: "text",
        x: left,
        y: top + (i + 0.5) * label.lineHeight,
        text,
        size: label.size,
        bold: label.bold,
        color: label.color,
        align: "left",
        width: this.measure(text, label.size, label.bold),
      });
    }
  }

  edgeLabel(label: Label, at: Point, s: number, bg: Color, out: DrawItem[]): void {
    const px = s * 0.3;
    const py = s * 0.1;
    out.push({
      kind: "fill",
      rect: {
        x: at[0] - label.w / 2 - px,
        y: at[1] - label.h / 2 - py,
        w: label.w + px * 2,
        h: label.h + py * 2,
      },
      color: bg,
      radius: 2,
    });
    this.putLabel(label, at[0], at[1], out);
  }
}

export function cylinderRy(w: number): number {
  return Math.max(4, Math.min(10, w * 0.06));
}

export function shapeSize(
  shape: Shape,
  tw: number,
  th: number,
  s: number,
  vertical: boolean,
): [number, number] {
  const px = s * 1.0;
  const py = s * 0.6;
  const w = tw + px * 2;
  const h = th + py * 2;
  switch (shape) {
    case "rect":
    case "round":
      return [w, h];
    case "stadium":
      return [w + h / 2, h];
    case "subroutine":
      return [w + s, h];
    case "asym":
      return [w + h / 4, h];
    case "cylinder":
      return [w, h + cylinderRy(w) * 2];
    case "circle": {
      const d = Math.max(tw, th) + px * 1.2;
      return [d, d];
    }
    case "doubleCircle": {
      const d = Math.max(tw, th) + px * 1.2 + s * 0.6;
      return [d, d];
    }
    case "diamond": {
      const side = (tw + th) * 0.8 + px * 2;
      return [Math.max(side, w * 1.3), Math.max(side * 0.75, h * 1.5)];
    }
    case "hexagon":
      return [w + h / 2, h];
    case "lean":
    case "leanLeft":
    case "trapezoid":
    case "trapezoidDown":
      return [w + h * 0.6, h];
    case "start":
    case "end":
      return [s, s];
    case "bar":
      return vertical ? [s * 5, s * 0.5] : [s * 0.5, s * 5];
  }
}

export function outlineStrokes(r: Rect, radius: number): Stroke[] {
  if (radius > 0) {
    return [{ kind: "roundedRect", rect: r, radius }];
  }
  return [
    {
      kind: "polyline",
      points: [
        [r.x, r.y],
        [r.x + r.w, r.y],
        [r.x + r.w, r.y + r.h],
        [r.x, r.y + r.h],
      ],
      closed: true,
    },
  ];
}

export function ellipsePoints(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  from: number,
  to: number,
  n: number,
): Point[] {
  const pts: Point[] = [];
  for (let k = 0; k <= n; k += 1) {
    const a = from + ((to - from) * k) / n;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

export function drawShape(shape: Shape, r: Rect, look: Look, out: DrawItem[]): void {
  const { fill, border } = look;
  const width = 1;
  const x0 = r.x;
  const y0 = r.y;
  const x1 = r.x + r.w;
  const y1 = r.y + r.h;
  const cx = x0 + r.w / 2;
  const cy = y0 + r.h / 2;

  const drawPoly = (points: Point[]) => {
    out.push({ kind: "polygon", points, color: fill });
    out.push({
      kind: "path",
      strokes: [{ kind: "polyline", points, closed: true }],
      width,
      color: border,
    });
  };

  switch (shape) {
    case "rect":
    case "round":
    case "subroutine":
    case "stadium": {
      const radius =
        shape === "round"
          ? Math.min(ROUND_RADIUS, r.h / 2)
          : shape === "stadium"
            ? r.h / 2
            : NODE_RADIUS;
      out.push({ kind: "fill", rect: r, color: fill, radius });
      out.push({ kind: "path", strokes: outlineStrokes(r, radius), width, color: border });
      if (shape === "subroutine") {
        const inset = Math.min(r.h, 16) / 2;
        out.push({
          kind: "path",
          strokes: [
            { kind: "line", x0: x0 + inset, y0, x1: x0 + inset, y1 },
            { kind: "line", x0: x1 - inset, y0, x1: x1 - inset, y1 },
          ],
          width,
          color: border,
        });
      }
      break;
    }
    case "circle":
    case "doubleCircle": {
      const rad = r.w / 2;
      out.push({ kind: "fill", rect: r, color: fill, radius: rad });
      const strokes: Stroke[] = [{ kind: "circle", cx, cy, r: rad }];
      if (shape === "doubleCircle") {
        strokes.push({ kind: "circle", cx, cy, r: Math.max(1, rad - 4) });
      }
      out.push({ kind: "path", strokes, width, color: border });
      break;
    }
    case "diamond":
      drawPoly([
        [cx, y0],
        [x1, cy],
        [cx, y1],
        [x0, cy],
      ]);
      break;
    case "hexagon": {
      const d = r.h / 4;
      drawPoly([
        [x0 + d, y0],
        [x1 - d, y0],
        [x1, cy],
        [x1 - d, y1],
        [x0 + d, y1],
        [x0, cy],
      ]);
      break;
    }
    case "lean":
    case "leanLeft":
    case "trapezoid":
    case "trapezoidDown": {
      const d = r.h * 0.3;
      const [tl, tr, br, bl] =
        shape === "lean"
          ? [d, 0, -d, 0]
          : shape === "leanLeft"
            ? [0, -d, 0, d]
            : shape === "trapezoid"
              ? [d, -d, 0, 0]
              : [0, 0, -d, d];
      drawPoly([
        [x0 + Math.max(0, tl), y0],
        [x1 + Math.min(0, tr), y0],
        [x1 + Math.min(0, br), y1],
        [x0 + Math.max(0, bl), y1],
      ]);
      break;
    }
    case "asym": {
      const n = r.h / 4;
      drawPoly([
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
        [x0 + n, cy],
      ]);
      break;
    }
    case "cylinder": {
      const ry = cylinderRy(r.w);
      const rx = r.w / 2;
      const top = y0 + ry;
      const bottom = y1 - ry;
      out.push({
        kind: "fill",
        rect: { x: x0, y: top, w: r.w, h: bottom - top },
        color: fill,
        radius: 0,
      });
      out.push({
        kind: "polygon",
        points: ellipsePoints(cx, top, rx, ry, 0, Math.PI * 2, 32),
        color: fill,
      });
      out.push({
        kind: "polygon",
        points: ellipsePoints(cx, bottom, rx, ry, 0, Math.PI * 2, 32),
        color: fill,
      });
      out.push({
        kind: "path",
        strokes: [
          {
            kind: "polyline",
            points: ellipsePoints(cx, top, rx, ry, 0, Math.PI * 2, 32),
            closed: true,
          },
          { kind: "polyline", points: ellipsePoints(cx, bottom, rx, ry, 0, Math.PI, 16) },
          { kind: "line", x0, y0: top, x1: x0, y1: bottom },
          { kind: "line", x0: x1, y0: top, x1: x1, y1: bottom },
        ],
        width,
        color: border,
      });
      break;
    }
    case "start":
      out.push({ kind: "fill", rect: r, color: look.line, radius: r.w / 2 });
      break;
    case "end": {
      out.push({
        kind: "path",
        strokes: [{ kind: "circle", cx, cy, r: r.w / 2 }],
        width,
        color: look.line,
      });
      const insetX = r.w * 0.22;
      const insetY = r.h * 0.22;
      const inner: Rect = {
        x: r.x + insetX,
        y: r.y + insetY,
        w: r.w - insetX * 2,
        h: r.h - insetY * 2,
      };
      out.push({ kind: "fill", rect: inner, color: look.line, radius: inner.w / 2 });
      break;
    }
    case "bar":
      out.push({ kind: "fill", rect: r, color: look.line, radius: 1 });
      break;
  }
}

export function drawArrowHead(
  head: EdgeHead,
  tip: Point,
  from: Point,
  len: number,
  color: Color,
  out: DrawItem[],
): Point {
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const d = Math.max(1e-3, Math.hypot(dx, dy));
  const ux = dx / d;
  const uy = dy / d;
  const back = (k: number): Point => [tip[0] - ux * len * k, tip[1] - uy * len * k];

  switch (head) {
    case "arrow": {
      const base = back(1);
      const px = -uy * len * 0.45;
      const py = ux * len * 0.45;
      out.push({
        kind: "polygon",
        points: [tip, [base[0] + px, base[1] + py], [base[0] - px, base[1] - py]],
        color,
      });
      return back(0.8);
    }
    case "circle": {
      const r = len * 0.35;
      const c = back(0.35);
      out.push({
        kind: "fill",
        rect: { x: c[0] - r, y: c[1] - r, w: r * 2, h: r * 2 },
        color,
        radius: r,
      });
      return back(0.7);
    }
    case "cross": {
      const c = back(0.5);
      const k = len * 0.35;
      out.push({
        kind: "path",
        strokes: [
          { kind: "line", x0: c[0] - k, y0: c[1] - k, x1: c[0] + k, y1: c[1] + k },
          { kind: "line", x0: c[0] - k, y0: c[1] + k, x1: c[0] + k, y1: c[1] - k },
        ],
        width: len * 0.15,
        color,
      });
      return c;
    }
    case "none":
      return tip;
  }
}

export function moveStroke(s: Stroke, dx: number, dy: number): Stroke {
  switch (s.kind) {
    case "line":
      return { kind: "line", x0: s.x0 + dx, y0: s.y0 + dy, x1: s.x1 + dx, y1: s.y1 + dy };
    case "polyline":
      return {
        kind: "polyline",
        points: s.points.map(([x, y]) => [x + dx, y + dy] as const),
        ...(s.closed !== undefined ? { closed: s.closed } : {}),
      };
    case "roundedRect":
      return {
        kind: "roundedRect",
        rect: { x: s.rect.x + dx, y: s.rect.y + dy, w: s.rect.w, h: s.rect.h },
        radius: s.radius,
      };
    case "circle":
      return { kind: "circle", cx: s.cx + dx, cy: s.cy + dy, r: s.r };
  }
}

export function moveItem(item: DrawItem, dx: number, dy: number): DrawItem {
  switch (item.kind) {
    case "fill":
      return {
        ...item,
        rect: { x: item.rect.x + dx, y: item.rect.y + dy, w: item.rect.w, h: item.rect.h },
      };
    case "corners":
      return {
        ...item,
        rect: { x: item.rect.x + dx, y: item.rect.y + dy, w: item.rect.w, h: item.rect.h },
      };
    case "polygon":
      return {
        ...item,
        points: item.points.map(([x, y]) => [x + dx, y + dy] as const),
      };
    case "path":
      return {
        ...item,
        strokes: item.strokes.map((st) => moveStroke(st, dx, dy)),
      };
    case "text":
      return {
        ...item,
        x: item.x + dx,
        y: item.y + dy,
      };
  }
}

export function itemBounds(item: DrawItem): [number, number, number, number] {
  switch (item.kind) {
    case "fill":
    case "corners":
      return [item.rect.x, item.rect.y, item.rect.x + item.rect.w, item.rect.y + item.rect.h];
    case "polygon": {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const [x, y] of item.points) {
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
      return [x0, y0, x1, y1];
    }
    case "path": {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      const half = item.width / 2;
      for (const st of item.strokes) {
        if (st.kind === "line") {
          x0 = Math.min(x0, st.x0 - half, st.x1 - half);
          y0 = Math.min(y0, st.y0 - half, st.y1 - half);
          x1 = Math.max(x1, st.x0 + half, st.x1 + half);
          y1 = Math.max(y1, st.y0 + half, st.y1 + half);
        } else if (st.kind === "polyline") {
          for (const [x, y] of st.points) {
            x0 = Math.min(x0, x - half);
            y0 = Math.min(y0, y - half);
            x1 = Math.max(x1, x + half);
            y1 = Math.max(y1, y + half);
          }
        } else if (st.kind === "roundedRect") {
          x0 = Math.min(x0, st.rect.x - half);
          y0 = Math.min(y0, st.rect.y - half);
          x1 = Math.max(x1, st.rect.x + st.rect.w + half);
          y1 = Math.max(y1, st.rect.y + st.rect.h + half);
        } else {
          x0 = Math.min(x0, st.cx - st.r - half);
          y0 = Math.min(y0, st.cy - st.r - half);
          x1 = Math.max(x1, st.cx + st.r + half);
          y1 = Math.max(y1, st.cy + st.r + half);
        }
      }
      return [x0, y0, x1, y1];
    }
    case "text": {
      const left = item.align === "center" ? item.x - item.width / 2 : item.x;
      const right = item.align === "center" ? item.x + item.width / 2 : item.x + item.width;
      const halfH = item.size * 0.68;
      return [left, item.y - halfH, right, item.y + halfH];
    }
  }
}

/** Normalize all items to start at `(pad, pad)` and return `[width, height]`. */
export function normalizeBounds(items: DrawItem[], minW: number, minH: number): [number, number] {
  let x0 = 0;
  let y0 = 0;
  let x1 = minW;
  let y1 = minH;
  for (const item of items) {
    const [ix0, iy0, ix1, iy1] = itemBounds(item);
    if (!Number.isFinite(ix0) || !Number.isFinite(iy0)) continue;
    x0 = Math.min(x0, ix0);
    y0 = Math.min(y0, iy0);
    x1 = Math.max(x1, ix1);
    y1 = Math.max(y1, iy1);
  }
  const pad = 4;
  const dx = pad - x0;
  const dy = pad - y0;
  for (let i = 0; i < items.length; i += 1) {
    items[i] = moveItem(items[i]!, dx, dy);
  }
  return [Math.max(0, x1 - x0 + pad * 2), Math.max(0, y1 - y0 + pad * 2)];
}
