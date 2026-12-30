/** Sequence diagram layout ported from Winc's `winc-typeset/src/diagram/sequence.rs`. */

import type { EdgeHead, SequenceDiagram } from "./ast.ts";
import {
  drawArrowHead,
  normalizeBounds,
  outlineStrokes,
  withAlpha,
  type Color,
  type DrawItem,
  type Label,
  type LayoutContext,
  type Look,
  type Point,
  type Rect,
} from "./scene.ts";

interface SeqFrame {
  top: number;
  kind: string;
  label: string;
  dividers: Array<[number, string]>;
  span?: [number, number] | undefined;
}

function drawActivation(
  x: number,
  top: number,
  bottom: number,
  depth: number,
  bar: number,
  look: Look,
  out: DrawItem[],
): void {
  const rect: Rect = {
    x: x - bar / 2 + (depth * bar) / 2,
    y: top,
    w: bar,
    h: Math.max(bar, bottom - top),
  };
  out.push({ kind: "fill", rect, color: look.fill, radius: 0 });
  out.push({ kind: "path", strokes: outlineStrokes(rect, 0), width: 1, color: look.border });
}

function drawOpenArrow(tip: Point, from: Point, len: number, color: Color, out: DrawItem[]): void {
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const d = Math.max(1e-3, Math.hypot(dx, dy));
  const ux = dx / d;
  const uy = dy / d;
  const bx = tip[0] - ux * len;
  const by = tip[1] - uy * len;
  const px = -uy * len * 0.45;
  const py = ux * len * 0.45;
  out.push({
    kind: "path",
    strokes: [
      { kind: "line", x0: bx + px, y0: by + py, x1: tip[0], y1: tip[1] },
      { kind: "line", x0: bx - px, y0: by - py, x1: tip[0], y1: tip[1] },
    ],
    width: len * 0.15,
    color,
  });
}

function drawStickFigure(cx: number, top: number, s: number, look: Look, out: DrawItem[]): void {
  const r = s * 0.4;
  const neck = top + r * 2;
  const hip = neck + s * 0.9;
  const foot = hip + s * 0.8;
  out.push({
    kind: "path",
    strokes: [
      { kind: "circle", cx, cy: top + r, r },
      { kind: "line", x0: cx, y0: neck, x1: cx, y1: hip },
      {
        kind: "line",
        x0: cx - s * 0.7,
        y0: neck + s * 0.35,
        x1: cx + s * 0.7,
        y1: neck + s * 0.35,
      },
      { kind: "line", x0: cx, y0: hip, x1: cx - s * 0.55, y1: foot },
      { kind: "line", x0: cx, y0: hip, x1: cx + s * 0.55, y1: foot },
    ],
    width: 1.4,
    color: look.border,
  });
}

function drawFrame(
  cx: LayoutContext,
  f: SeqFrame,
  rect: Rect,
  s: number,
  look: Look,
  out: DrawItem[],
): void {
  const frameStroke = withAlpha(look.line, 0.7);
  out.push({ kind: "path", strokes: outlineStrokes(rect, 0), width: 1, color: frameStroke });
  const tag = cx.label(f.kind, s * 0.85, look.text, s * 10);
  const tw = tag.w + s * 0.8;
  const th = tag.h + s * 0.3;
  const x0 = rect.x;
  const y0 = rect.y;
  const cut = s * 0.4;
  out.push({
    kind: "polygon",
    points: [
      [x0, y0],
      [x0 + tw, y0],
      [x0 + tw, y0 + th - cut],
      [x0 + tw - cut, y0 + th],
      [x0, y0 + th],
    ],
    color: look.groupFill,
  });
  out.push({
    kind: "path",
    strokes: [
      {
        kind: "polyline",
        points: [
          [x0 + tw, y0],
          [x0 + tw, y0 + th - cut],
          [x0 + tw - cut, y0 + th],
          [x0, y0 + th],
        ],
      },
    ],
    width: 1,
    color: frameStroke,
  });
  cx.putLabel(tag, x0 + tw / 2, y0 + th / 2, out);

  if (f.label.length > 0) {
    const lbl = cx.label(`[${f.label}]`, s * 0.85, look.text, s * 20);
    const mid = rect.x + (rect.w + tw) / 2;
    cx.putLabel(lbl, Math.max(mid, x0 + tw + lbl.w / 2 + s * 0.3), y0 + th / 2, out);
  }

  for (const [divY, text] of f.dividers) {
    out.push({
      kind: "path",
      strokes: [{ kind: "line", x0: rect.x, y0: divY, x1: rect.x + rect.w, y1: divY }],
      width: 1,
      color: frameStroke,
      dash: [s * 0.3, s * 0.25],
    });
    if (text.length > 0) {
      const lbl = cx.label(`[${text}]`, s * 0.85, look.text, s * 20);
      cx.putLabel(lbl, rect.x + rect.w / 2, divY + lbl.h / 2 + s * 0.2, out);
    }
  }
}

export function layoutSequence(
  cx: LayoutContext,
  seq: SequenceDiagram,
  s: number,
  look: Look,
  out: DrawItem[],
): [number, number] {
  const n = seq.actors.length;
  if (n === 0) return [0, 0];

  const names = seq.actors.map((a) => cx.label(a.label, s, look.text, s * 10));
  const boxes: Array<[number, number]> = seq.actors.map((a, i) => {
    const l = names[i]!;
    return a.person
      ? [Math.max(l.w, s * 3), s * 2.6 + l.h]
      : [Math.max(l.w + s * 2, s * 6), l.h + s * 1.3];
  });
  const boxH = boxes.reduce((m, b) => Math.max(m, b[1]), 0);

  const texts: Array<Label | undefined> = seq.events.map((e) => {
    if (e.kind === "message") return cx.label(e.text, s * 0.9, look.text, s * 18);
    if (e.kind === "note") return cx.label(e.text, s * 0.9, look.text, s * 14);
    if ((e.kind === "begin" || e.kind === "divide") && e.label.length > 0) {
      return cx.label(`[${e.label}]`, s * 0.85, look.text, s * 20);
    }
    return undefined;
  });

  const need: Array<[number, number, number]> = [];
  for (let i = 1; i < n; i += 1) {
    need.push([i - 1, i, (boxes[i - 1]![0] + boxes[i]![0]) / 2 + s * 2.5]);
  }
  seq.events.forEach((e, idx) => {
    const w = texts[idx]?.w ?? 0;
    if (e.kind === "message") {
      if (e.from !== e.to) {
        need.push([Math.min(e.from, e.to), Math.max(e.from, e.to), w + s * 2]);
      } else if (e.from + 1 < n) {
        need.push([e.from, e.from + 1, Math.max(w, s * 2) + s * 2.5]);
      }
    } else if (e.kind === "note") {
      const a = e.actors[0];
      if (e.side === "right" && a + 1 < n) need.push([a, a + 1, w + s * 2.5]);
      else if (e.side === "left" && a > 0) need.push([a - 1, a, w + s * 2.5]);
    }
  });
  need.sort((a, b) => (a[1] !== b[1] ? a[1] - b[1] : a[0] - b[0]));

  const x = new Array<number>(n).fill(boxes[0]![0] / 2);
  for (const [a, b, d] of need) {
    const short = d - (x[b]! - x[a]!);
    if (short > 0) {
      for (let i = b; i < n; i += 1) x[i]! += short;
    }
  }

  let top = 0;
  const titleOut: DrawItem[] = [];
  if (seq.title !== undefined && seq.title.length > 0) {
    const t = cx.label(seq.title, s * 1.1, look.text, s * 40);
    const mid = (x[0]! + x[n - 1]!) / 2;
    cx.putLabel(t, mid, t.h / 2, titleOut);
    top = t.h + s;
  }

  const back: DrawItem[] = [];
  const front: DrawItem[] = [];
  let y = top + boxH + s * 1.2;
  const bar = s * 0.4;
  const active: number[][] = Array.from({ length: n }, () => []);
  const frames: SeqFrame[] = [];
  let number = 0;

  const touch = (a: number, b: number) => {
    for (const f of frames) {
      f.span = f.span ? [Math.min(f.span[0], a), Math.max(f.span[1], b)] : [a, b];
    }
  };
  const edgeX = (i: number, towardRight: boolean): number => {
    const depth = active[i]!.length;
    const off = depth > 0 ? bar / 2 + ((depth - 1) * bar) / 2 : 0;
    return towardRight ? x[i]! + off : x[i]! - off;
  };

  seq.events.forEach((e, idx) => {
    const t = texts[idx];
    switch (e.kind) {
      case "message": {
        touch(Math.min(e.from, e.to), Math.max(e.from, e.to));
        const msgLabel = t!;
        const head: EdgeHead =
          e.arrow === "filled" ? "arrow" : e.arrow === "cross" ? "cross" : "none";
        let points: Point[];
        if (e.from === e.to) {
          const x0 = edgeX(e.from, true);
          y += Math.max(msgLabel.h, s * 0.2);
          if (msgLabel.w > 0) {
            cx.putLabel(
              msgLabel,
              x0 + s * 0.6 + msgLabel.w / 2,
              y - msgLabel.h / 2 - s * 0.2,
              front,
            );
          }
          const w = s * 2;
          points = [
            [x0, y],
            [x0 + w, y],
            [x0 + w, y + s * 1.2],
            [x0, y + s * 1.2],
          ];
          y += s * 1.2;
        } else {
          y += msgLabel.h + s * 0.3;
          const right = e.to > e.from;
          const a = edgeX(e.from, right);
          const b = edgeX(e.to, !right);
          const mid = (x[e.from]! + x[e.to]!) / 2;
          if (msgLabel.w > 0) {
            cx.putLabel(msgLabel, mid, y - s * 0.3 - msgLabel.h / 2, front);
          }
          points = [
            [a, y],
            [b, y],
          ];
        }

        const len = s * 0.6;
        for (const atEnd of [true, false]) {
          if (!atEnd && !e.both) continue;
          const k = points.length;
          const [tip, backTo] = atEnd ? [points[k - 1]!, points[k - 2]!] : [points[0]!, points[1]!];
          let stop: Point;
          if (e.arrow === "open") {
            drawOpenArrow(tip, backTo, len, look.line, front);
            stop = tip;
          } else {
            stop = drawArrowHead(head, tip, backTo, len, look.line, front);
          }
          if (atEnd) points[k - 1] = stop;
          else points[0] = stop;
        }

        front.push({
          kind: "path",
          strokes: [{ kind: "polyline", points }],
          width: Math.max(1.1, s * 0.1),
          color: look.line,
          dash: e.dotted ? [s * 0.25, s * 0.2] : undefined,
        });

        if (seq.numbered) {
          number += 1;
          const r = s * 0.55;
          const [cx0, cy0] = points[0]!;
          front.push({
            kind: "fill",
            rect: { x: cx0 - r, y: cy0 - r, w: r * 2, h: r * 2 },
            color: look.line,
            radius: r,
          });
          const numLbl = cx.label(String(number), s * 0.7, look.labelBg, s * 4);
          cx.putLabel(numLbl, cx0, cy0, front);
        }

        if (e.activate === true) {
          active[e.to]!.push(y);
        } else if (e.activate === false) {
          const start = active[e.from]!.pop();
          if (start !== undefined) {
            drawActivation(x[e.from]!, start, y, active[e.from]!.length, bar, look, back);
          }
        }
        y += s * 0.9;
        break;
      }
      case "note": {
        const noteLabel = t!;
        const l = Math.min(e.actors[0], e.actors[1]);
        const r = Math.max(e.actors[0], e.actors[1]);
        touch(l, r);
        const h = noteLabel.h + s * 0.8;
        let w = noteLabel.w + s * 1.2;
        let left: number;
        if (e.side === "left") {
          left = x[l]! - s * 0.6 - w;
        } else if (e.side === "right") {
          left = x[l]! + s * 0.6;
        } else {
          const spanW = x[r]! - x[l]! + s * 2;
          w = Math.max(w, spanW);
          left = (x[l]! + x[r]!) / 2 - w / 2;
        }
        const rect: Rect = { x: left, y, w, h };
        front.push({ kind: "fill", rect, color: look.noteFill, radius: 0 });
        front.push({
          kind: "path",
          strokes: outlineStrokes(rect, 0),
          width: 1,
          color: look.noteBorder,
        });
        cx.putLabel(noteLabel, left + w / 2, y + h / 2, front);
        y += h + s * 0.8;
        break;
      }
      case "begin": {
        frames.push({ top: y, kind: e.frameKind, label: e.label, dividers: [] });
        const h = Math.max(t?.h ?? 0, s * 1.2);
        y += h + s * 1.0;
        break;
      }
      case "divide": {
        const cur = frames[frames.length - 1];
        if (cur !== undefined) cur.dividers.push([y, e.label]);
        const h = Math.max(t?.h ?? 0, s * 0.6);
        y += h + s * 0.8;
        break;
      }
      case "end": {
        const f = frames.pop();
        if (f !== undefined) {
          const [l, r] = f.span ?? [0, n - 1];
          const pad = s * 1.2;
          const left = x[l]! - boxes[l]![0] / 2 - pad * 0.3;
          const right = x[r]! + boxes[r]![0] / 2 + pad * 0.3;
          const rect: Rect = { x: left, y: f.top, w: right - left, h: y - f.top + s * 0.2 };
          drawFrame(cx, f, rect, s, look, back);
          const outer = frames[frames.length - 1];
          if (outer !== undefined) {
            outer.span = outer.span
              ? [Math.min(outer.span[0], l), Math.max(outer.span[1], r)]
              : [l, r];
          }
        }
        y += s * 0.8;
        break;
      }
      case "activate": {
        if (e.on) {
          active[e.actor]!.push(y - s * 0.4);
        } else {
          const start = active[e.actor]!.pop();
          if (start !== undefined) {
            drawActivation(
              x[e.actor]!,
              start,
              y - s * 0.4,
              active[e.actor]!.length,
              bar,
              look,
              back,
            );
          }
        }
        break;
      }
    }
  });

  active.forEach((starts, i) => {
    starts.forEach((start, depth) => {
      drawActivation(x[i]!, start, y, depth, bar, look, back);
    });
  });
  y += s * 0.4;

  const lifelineTop = top + boxH;
  const lifelineColor = withAlpha(look.line, 0.6);
  for (const at of x) {
    out.push({
      kind: "path",
      strokes: [{ kind: "line", x0: at, y0: lifelineTop, x1: at, y1: y }],
      width: 1,
      color: lifelineColor,
      dash: [s * 0.25, s * 0.25],
    });
  }
  out.push(...back, ...front);

  seq.actors.forEach((actor, i) => {
    const [w, h] = boxes[i]!;
    for (const at of [top, y]) {
      const rect: Rect = { x: x[i]! - w / 2, y: at + boxH - h, w, h };
      if (actor.person) {
        drawStickFigure(x[i]!, rect.y, s, look, out);
        cx.putLabel(names[i]!, x[i]!, rect.y + rect.h - names[i]!.h / 2, out);
      } else {
        out.push({ kind: "fill", rect, color: look.fill, radius: 3 });
        out.push({
          kind: "path",
          strokes: outlineStrokes(rect, 3),
          width: 1.2,
          color: look.border,
        });
        cx.putLabel(names[i]!, x[i]!, rect.y + h / 2, out);
      }
    }
  });

  out.push(...titleOut);
  return normalizeBounds(out, 0, y + boxH);
}
