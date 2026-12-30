/** Gantt chart layout ported from Winc's `winc-typeset/src/diagram/gantt.rs`. */

import type { GanttDiagram, GanttTask } from "./ast.ts";
import { formatTime, monthStart } from "./parse-gantt.ts";
import {
  hexColor,
  mixColor,
  normalizeBounds,
  outlineStrokes,
  type Color,
  type DrawItem,
  type LayoutContext,
  type Look,
  type Rect,
  type Stroke,
} from "./scene.ts";

const CRIT_TINT = hexColor(0xe5534b);
const AXIS_WIDTH = 40;
const HOUR = 3600;
const DAY = 86_400;

type AxisStep = { kind: "seconds"; value: number } | { kind: "months"; value: number };

function divEuclid(a: number, b: number): number {
  return Math.floor(a / b);
}

function remEuclid(a: number, b: number): number {
  return ((a % b) + b) % b;
}

function defaultFormat(step: AxisStep): string {
  if (step.kind === "seconds") return step.value < DAY ? "%H:%M" : "%m-%d";
  return "%Y-%m";
}

function firstTick(t: number, step: AxisStep): number {
  if (step.kind === "seconds") {
    const n = step.value;
    if (n >= 7 * DAY) {
      const monday = 4 * DAY;
      const rem = remEuclid(t - monday, n);
      return divEuclid(t - monday, n) * n + monday + (rem === 0 ? 0 : n);
    }
    const rem = remEuclid(t, n);
    return divEuclid(t, n) * n + (rem === 0 ? 0 : n);
  }
  const n = step.value;
  let first = monthStart(t, 0);
  if (first < t) first = monthStart(t, 1);
  const month = Number.parseInt(formatTime(first, "%m"), 10) || 1;
  return monthStart(first, (n - ((month - 1) % n)) % n);
}

function nextTick(t: number, step: AxisStep): number {
  return step.kind === "seconds" ? t + step.value : monthStart(t, step.value);
}

function taskColors(task: GanttTask, look: Look): [Color, Color] {
  const page = look.labelBg;
  const hue = task.crit ? CRIT_TINT : look.title;
  const fill = task.done
    ? mixColor(page, look.text, look.dark ? 0.2 : 0.12)
    : task.active
      ? mixColor(page, hue, look.dark ? 0.16 : 0.1)
      : mixColor(page, hue, look.dark ? 0.4 : 0.28);
  const border =
    task.done && !task.crit
      ? mixColor(page, look.text, 0.35)
      : task.active
        ? hue
        : mixColor(page, hue, 0.7);
  return [fill, border];
}

function pickAxisStep(
  cx: LayoutContext,
  g: GanttDiagram,
  t0: number,
  t1: number,
  width: number,
  s: number,
  look: Look,
): AxisStep {
  const candidates: AxisStep[] = [
    { kind: "seconds", value: HOUR },
    { kind: "seconds", value: 3 * HOUR },
    { kind: "seconds", value: 6 * HOUR },
    { kind: "seconds", value: 12 * HOUR },
    { kind: "seconds", value: DAY },
    { kind: "seconds", value: 2 * DAY },
    { kind: "seconds", value: 7 * DAY },
    { kind: "seconds", value: 14 * DAY },
    { kind: "months", value: 1 },
    { kind: "months", value: 3 },
    { kind: "months", value: 6 },
    { kind: "months", value: 12 },
  ];
  const span = t1 - t0;
  for (const step of candidates) {
    const format = g.axis ?? defaultFormat(step);
    const sample = cx.label(formatTime(t0, format), s * 0.75, look.softText, s * 10);
    const seconds = step.kind === "seconds" ? step.value : step.value * 30 * DAY;
    if ((seconds / span) * width >= sample.w + s * 1.2) return step;
  }
  return { kind: "months", value: 12 };
}

export function layoutGantt(
  cx: LayoutContext,
  g: GanttDiagram,
  s: number,
  look: Look,
  out: DrawItem[],
): [number, number] {
  if (g.tasks.length === 0) return [0, 0];

  const t0 = g.tasks.reduce((m, t) => Math.min(m, t.start), Infinity);
  const t1 = Math.max(
    t0 + HOUR,
    g.tasks.reduce((m, t) => Math.max(m, t.end), -Infinity),
  );

  const sections = g.sections.map((name) => cx.label(name, s * 0.9, look.text, s * 10, true));
  const side = sections.reduce((m, l) => Math.max(m, l.w), 0);
  const left = side > 0 ? side + s * 1.6 : 0;
  const width = s * AXIS_WIDTH;
  const xOf = (t: number) => left + ((t - t0) / (t1 - t0)) * width;

  let top = 0;
  if (g.title !== undefined && g.title.length > 0) {
    const t = cx.label(g.title, s * 1.1, look.text, s * 40, true);
    cx.putLabel(t, left + width / 2, t.h / 2, out);
    top = t.h + s * 0.8;
  }

  const row = s * 2;
  const bar = s * 1.3;
  const bottom = top + row * g.tasks.length;

  let k = 0;
  while (k < g.tasks.length) {
    const section = g.tasks[k]!.section;
    let len = 0;
    while (k + len < g.tasks.length && g.tasks[k + len]!.section === section) len += 1;
    const y = top + row * k;
    if (section !== undefined && section % 2 === 0) {
      out.push({
        kind: "fill",
        rect: { x: 0, y, w: left + width, h: row * len },
        color: look.groupFill,
        radius: 0,
      });
    }
    if (section !== undefined && sections[section] !== undefined) {
      const lbl = sections[section]!;
      cx.pasteLabel(lbl, s * 0.6, y + (row * len) / 2 - lbl.h / 2, out);
    }
    k += len;
  }

  const step = pickAxisStep(cx, g, t0, t1, width, s, look);
  const baseFormat = g.axis ?? defaultFormat(step);
  const multiDay =
    g.axis === undefined &&
    step.kind === "seconds" &&
    step.value < DAY &&
    divEuclid(t0, DAY) !== divEuclid(t1, DAY);

  const grid: Stroke[] = [];
  let t = firstTick(t0, step);
  let prevDay: number | undefined;
  for (let iter = 0; iter < 200; iter += 1) {
    if (t > t1) break;
    const x = xOf(t);
    grid.push({ kind: "line", x0: x, y0: top, x1: x, y1: bottom + s * 0.3 });
    const day = divEuclid(t, DAY);
    const fmt = multiDay && prevDay !== day ? "%m-%d" : baseFormat;
    prevDay = day;
    const lbl = cx.label(formatTime(t, fmt), s * 0.75, look.softText, s * 10);
    cx.putLabel(lbl, x, bottom + s * 0.5 + lbl.h / 2, out);
    t = nextTick(t, step);
  }

  out.push({ kind: "path", strokes: grid, width: 1, color: look.groupBorder });
  out.push({
    kind: "path",
    strokes: [{ kind: "line", x0: left, y0: bottom, x1: left + width, y1: bottom }],
    width: 1,
    color: look.border,
  });

  g.tasks.forEach((task, idx) => {
    const cy = top + row * idx + row / 2;
    const name = cx.label(task.name, s * 0.85, look.text, s * 20);
    const [fill, border] = taskColors(task, look);
    if (task.milestone) {
      const x = xOf(Math.floor((task.start + task.end) / 2));
      const d = bar * 0.45;
      out.push({
        kind: "polygon",
        points: [
          [x, cy - d],
          [x + d, cy],
          [x, cy + d],
          [x - d, cy],
        ],
        color: border,
      });
      cx.putLabel(name, x + d + s * 0.4 + name.w / 2, cy, out);
      return;
    }

    const x0 = xOf(task.start);
    const x1 = Math.max(x0 + 2, xOf(task.end));
    const rect: Rect = { x: x0, y: cy - bar / 2, w: x1 - x0, h: bar };
    const radius = Math.min(3, rect.w / 2);
    out.push({ kind: "fill", rect, color: fill, radius });
    out.push({ kind: "path", strokes: outlineStrokes(rect, radius), width: 1, color: border });

    const pad = s * 0.5;
    const labelX =
      name.w + pad * 2 <= rect.w
        ? x0 + rect.w / 2
        : x1 + pad + name.w <= left + width
          ? x1 + pad + name.w / 2
          : x0 - pad - name.w / 2;
    cx.putLabel(name, labelX, cy, out);
  });

  return normalizeBounds(out, left + width, bottom + s * 1.6);
}
