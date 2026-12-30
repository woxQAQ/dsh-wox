/** Git commit graph layout ported from Winc's `winc-typeset/src/diagram/git.rs`. */

import type { GitDiagram } from "./ast.ts";
import {
  mixColor,
  normalizeBounds,
  outlineStrokes,
  paletteColor,
  type Color,
  type DrawItem,
  type Label,
  type LayoutContext,
  type Look,
  type Point,
  type Rect,
} from "./scene.ts";

function elbow(a: Point, corner: Point, b: Point, radius: number): Point[] {
  const len = (p: Point, q: Point) => Math.hypot(q[0] - p[0], q[1] - p[1]);
  const la = len(a, corner);
  const lb = len(corner, b);
  if (la < 0.01 || lb < 0.01) return [a, b];
  const rad = Math.min(radius, la, lb);
  const toward = (p: Point, q: Point, d: number): Point => {
    const l = len(p, q);
    return [p[0] + ((q[0] - p[0]) * d) / l, p[1] + ((q[1] - p[1]) * d) / l];
  };
  const p0 = toward(corner, a, rad);
  const p1 = toward(corner, b, rad);
  const pts: Point[] = [a, p0];
  for (let k = 1; k <= 8; k += 1) {
    const t = k / 8;
    const u = 1 - t;
    pts.push([
      u * u * p0[0] + 2 * u * t * corner[0] + t * t * p1[0],
      u * u * p0[1] + 2 * u * t * corner[1] + t * t * p1[1],
    ]);
  }
  pts.push(b);
  return pts;
}

export function layoutGitGraph(
  cx: LayoutContext,
  g: GitDiagram,
  s: number,
  look: Look,
  out: DrawItem[],
): [number, number] {
  if (g.commits.length === 0 || g.branches.length === 0) return [0, 0];

  const across = g.dir === "right";
  const names = g.branches.map((b) => cx.label(b, s * 0.85, look.text, s * 12, true));
  const ids: Array<Label | undefined> = g.commits.map((c) => {
    const id = c.picked !== undefined ? g.commits[c.picked]!.id : c.id;
    return id !== undefined ? cx.label(id, s * 0.75, look.softText, s * 10) : undefined;
  });
  const tags: Array<Label | undefined> = g.commits.map((c) =>
    c.tag !== undefined ? cx.label(c.tag, s * 0.75, look.text, s * 10) : undefined,
  );

  const r = s * 0.6;
  const step = s * 3.2;
  const pill = (l: Label): [number, number] => [l.w + s * 1.2, l.h + s * 0.5];
  const widest = names.reduce((m, l) => Math.max(m, pill(l)[0]), 0);
  const idW = ids.reduce((m, l) => Math.max(m, l?.w ?? 0), 0);
  const laneGap = across ? s * 3.4 : Math.max(widest + s, r * 2 + idW + s * 1.5, s * 3.4);
  const head = across ? widest + s * 1.5 : names[0]!.h + s * 2;
  const n = g.commits.length;
  const along = (k: number) => head + s * 1.2 + (g.dir === "up" ? n - 1 - k : k) * step;
  const end = head + s * 2.4 + Math.max(0, n - 1) * step;
  const lane = (b: number) => s * 1.0 + b * laneGap;
  const at = (a: number, c: number): Point => (across ? [a, c] : [c, a]);
  const colors: Color[] = g.branches.map((_, i) => paletteColor(i));

  names.forEach((name, b) => {
    const [pw, ph] = pill(name);
    const c = lane(b);
    const start = across ? pw : head - s * 0.4;
    const p0 = at(start, c);
    const p1 = at(end, c);
    out.push({
      kind: "path",
      strokes: [{ kind: "line", x0: p0[0], y0: p0[1], x1: p1[0], y1: p1[1] }],
      width: 1,
      color: mixColor(look.labelBg, colors[b]!, 0.55),
      dash: [s * 0.3, s * 0.25],
    });
    const rect: Rect = across
      ? { x: 0, y: c - ph / 2, w: pw, h: ph }
      : { x: c - pw / 2, y: head - s * 0.8 - ph, w: pw, h: ph };
    out.push({
      kind: "fill",
      rect,
      color: mixColor(look.labelBg, colors[b]!, look.dark ? 0.3 : 0.18),
      radius: ph / 2,
    });
    out.push({
      kind: "path",
      strokes: outlineStrokes(rect, ph / 2),
      width: 1,
      color: mixColor(look.labelBg, colors[b]!, 0.7),
    });
    cx.putLabel(name, rect.x + pw / 2, rect.y + ph / 2, out);
  });

  const place = (k: number): Point => [along(k), lane(g.commits[k]!.branch)];
  g.commits.forEach((c, k) => {
    for (const p of c.parents) {
      const [pa, pc] = place(p);
      const [ka, kc] = place(k);
      const corner: Point = c.branch > g.commits[p]!.branch ? [pa, kc] : [ka, pc];
      const points = elbow([pa, pc], corner, [ka, kc], s * 0.9).map(([a, col]) => at(a, col));
      const color = colors[Math.max(c.branch, g.commits[p]!.branch)]!;
      out.push({
        kind: "path",
        strokes: [{ kind: "polyline", points }],
        width: s * 0.18,
        color,
      });
    }
  });

  g.commits.forEach((c, k) => {
    const pos = place(k);
    const [x, y] = at(pos[0], pos[1]);
    const color = colors[c.branch]!;
    const bg = look.labelBg;
    const dot = (radius: number, col: Color): DrawItem => ({
      kind: "fill",
      rect: { x: x - radius, y: y - radius, w: radius * 2, h: radius * 2 },
      color: col,
      radius,
    });

    switch (c.kind) {
      case "normal":
        out.push(dot(r, color));
        break;
      case "merge":
        out.push(dot(r, color), dot(r * 0.45, bg));
        break;
      case "cherryPick":
        out.push(dot(r, bg), {
          kind: "path",
          strokes: [{ kind: "circle", cx: x, cy: y, r: r * 0.85 }],
          width: s * 0.18,
          color,
        });
        break;
      case "reverse": {
        const d = r * 0.45;
        out.push(dot(r, color), {
          kind: "path",
          strokes: [
            { kind: "line", x0: x - d, y0: y - d, x1: x + d, y1: y + d },
            { kind: "line", x0: x - d, y0: y + d, x1: x + d, y1: y - d },
          ],
          width: s * 0.12,
          color: bg,
        });
        break;
      }
      case "highlight":
        out.push({
          kind: "fill",
          rect: { x: x - r, y: y - r, w: r * 2, h: r * 2 },
          color,
          radius: 2,
        });
        break;
    }

    const idLabel = ids[k];
    if (idLabel !== undefined) {
      const [lx, ly] = across
        ? [x, y + r + s * 0.3 + idLabel.h / 2]
        : [x + r + s * 0.5 + idLabel.w / 2, y];
      out.push({
        kind: "fill",
        rect: { x: lx - idLabel.w / 2 - 2, y: ly - idLabel.h / 2, w: idLabel.w + 4, h: idLabel.h },
        color: bg,
        radius: 2,
      });
      cx.putLabel(idLabel, lx, ly, out);
    }

    const tagLabel = tags[k];
    if (tagLabel !== undefined) {
      const tw = tagLabel.w + s * 0.8;
      const th = tagLabel.h + s * 0.2;
      const rect: Rect = across
        ? { x: x - tw / 2, y: y - r - s * 0.4 - th, w: tw, h: th }
        : { x: x - r - s * 0.5 - tw, y: y - th / 2, w: tw, h: th };
      out.push({ kind: "fill", rect, color: look.fill, radius: 3 });
      out.push({ kind: "path", strokes: outlineStrokes(rect, 3), width: 1, color: look.border });
      cx.putLabel(tagLabel, rect.x + tw / 2, rect.y + th / 2, out);
    }
  });

  return normalizeBounds(out, 0, 0);
}
