/** Pie chart layout ported from Winc's `winc-typeset/src/diagram/pie.rs`. */

import type { PieDiagram } from "./ast.ts";
import {
  ellipsePoints,
  hexColor,
  normalizeBounds,
  paletteColor,
  type DrawItem,
  type LayoutContext,
  type Look,
  type Point,
  type Stroke,
} from "./scene.ts";

function formatNumber(v: number): string {
  if (Number.isInteger(v) && Math.abs(v) < 1e15) return String(Math.trunc(v));
  return String(v);
}

export function layoutPie(
  cx: LayoutContext,
  pie: PieDiagram,
  s: number,
  look: Look,
  out: DrawItem[],
): [number, number] {
  const total = pie.slices.reduce((sum, [, v]) => sum + Math.max(0, v), 0);
  let top = 0;
  const r = s * 7;
  if (pie.title !== undefined && pie.title.length > 0) {
    const t = cx.label(pie.title, s * 1.1, look.text, s * 30);
    cx.putLabel(t, r, t.h / 2, out);
    top = t.h + s;
  }

  const centerX = r;
  const centerY = top + r;
  const ink = hexColor(0x1f1f1f);
  let at = -Math.PI / 2;
  const seams: Stroke[] = [];
  const percents: Array<[string, number]> = [];

  pie.slices.forEach(([, value], k) => {
    if (total <= 0) return;
    const share = Math.max(0, value) / total;
    const sweep = share * Math.PI * 2;
    const color = paletteColor(k);
    const chunks = Math.max(1, Math.ceil(sweep / (Math.PI / 2)));
    for (let c = 0; c < chunks; c += 1) {
      const a0 = at + (sweep * c) / chunks;
      const overlap = c + 1 < chunks ? 0.02 : 0;
      const a1 = at + (sweep * (c + 1)) / chunks + overlap;
      const steps = Math.max(2, Math.ceil(((a1 - a0) / (Math.PI * 2)) * 96));
      const points: Point[] = [
        [centerX, centerY],
        ...ellipsePoints(centerX, centerY, r, r, a0, a1, steps),
      ];
      out.push({ kind: "polygon", points, color });
    }
    if (pie.slices.length > 1) {
      seams.push({
        kind: "line",
        x0: centerX,
        y0: centerY,
        x1: centerX + r * Math.cos(at),
        y1: centerY + r * Math.sin(at),
      });
    }
    if (share >= 0.03) {
      percents.push([`${Math.round(share * 100)}%`, at + sweep / 2]);
    }
    at += sweep;
  });

  seams.push({ kind: "circle", cx: centerX, cy: centerY, r });
  out.push({
    kind: "path",
    strokes: seams,
    width: 1.5,
    color: total > 0 ? look.labelBg : look.line,
  });

  for (const [text, mid] of percents) {
    const lbl = cx.label(text, s * 0.85, ink, s * 6);
    const d = r * 0.68;
    cx.putLabel(lbl, centerX + d * Math.cos(mid), centerY + d * Math.sin(mid), out);
  }

  const rows = pie.slices.map(([name, value]) => {
    const text = pie.showData ? `${name} [${formatNumber(value)}]` : name;
    return cx.label(text, s * 0.9, look.text, s * 16);
  });
  const rowH = rows.reduce((m, l) => Math.max(m, l.h), s * 1.1) + s * 0.4;
  const left = centerX + r + s * 2;
  let y = centerY - (rowH * rows.length) / 2;
  rows.forEach((lbl, k) => {
    const sq = s * 0.9;
    out.push({
      kind: "fill",
      rect: { x: left, y: y + (rowH - sq) / 2, w: sq, h: sq },
      color: paletteColor(k),
      radius: 2,
    });
    cx.putLabel(lbl, left + sq + s * 0.5 + lbl.w / 2, y + rowH / 2, out);
    y += rowH;
  });

  return normalizeBounds(out, 0, centerY + r);
}
