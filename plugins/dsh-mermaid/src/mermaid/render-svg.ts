/**
 * High-level Mermaid diagram layout runner and standalone SVG serializer.
 */

import type { Diagram } from "./ast.ts";
import { layoutClassDiagram, layoutErDiagram } from "./layout-class-er.ts";
import { layoutFlowchart } from "./layout-flow.ts";
import { layoutGantt } from "./layout-gantt.ts";
import { layoutGitGraph } from "./layout-git.ts";
import { layoutMindmap } from "./layout-mindmap.ts";
import { layoutPie } from "./layout-pie.ts";
import { layoutSequence } from "./layout-sequence.ts";
import {
  colorToCss,
  DEFAULT_LIGHT_LOOK,
  FIT_MIN_SCALE,
  LayoutContext,
  NARROW_WRAP,
  TEXT_RATIO,
  type DrawItem,
  type Look,
  type Rect,
  type Stroke,
  type TextMeasure,
} from "./scene.ts";

export interface LayoutOptions {
  /** Base body font size in CSS pixels (default 15 -> diagram text ~13.1px). */
  readonly baseFontSize?: number | undefined;
  /** Target maximum width in CSS pixels for auto-narrowing / scaling (default 760). */
  readonly maxWidth?: number | undefined;
  /** Color theme derived from the host surface. */
  readonly look?: Look | undefined;
  /** Optional platform text measurer (browser Canvas 2D in client; deterministic fallback otherwise). */
  readonly measureText?: TextMeasure | undefined;
}

export interface RenderedScene {
  readonly kind: Exclude<Diagram["kind"], "unsupported">;
  readonly width: number;
  readonly height: number;
  readonly items: readonly DrawItem[];
}

function runPass(
  cx: LayoutContext,
  diagram: Exclude<Diagram, { kind: "unsupported" }>,
  size: number,
  wrap: number,
  look: Look,
): [DrawItem[], number, number] {
  const items: DrawItem[] = [];
  let dims: [number, number];
  switch (diagram.kind) {
    case "flow":
      dims = layoutFlowchart(cx, diagram.data, size, wrap, look, items);
      break;
    case "sequence":
      dims = layoutSequence(cx, diagram.data, size, look, items);
      break;
    case "pie":
      dims = layoutPie(cx, diagram.data, size, look, items);
      break;
    case "class":
      dims = layoutClassDiagram(cx, diagram.data, size, wrap, look, items);
      break;
    case "er":
      dims = layoutErDiagram(cx, diagram.data, size, wrap, look, items);
      break;
    case "mindmap":
      dims = layoutMindmap(cx, diagram.data, size, look, items);
      break;
    case "git":
      dims = layoutGitGraph(cx, diagram.data, size, look, items);
      break;
    case "gantt":
      dims = layoutGantt(cx, diagram.data, size, look, items);
      break;
  }
  return [items, dims[0], dims[1]];
}

/**
 * Lay out a parsed Mermaid diagram into geometric primitives with Winc's
 * progressive narrow-wrap + shrink-to-fit strategy.
 */
export function layoutDiagram(
  diagram: Diagram,
  options: LayoutOptions = {},
): RenderedScene | undefined {
  if (diagram.kind === "unsupported") return undefined;
  const baseFontSize = options.baseFontSize ?? 15;
  const maxWidth = options.maxWidth ?? 760;
  const look = options.look ?? DEFAULT_LIGHT_LOOK;
  const cx = new LayoutContext(options.measureText);

  let size = baseFontSize * TEXT_RATIO;
  const minSize = size * FIT_MIN_SCALE;
  let wrap = 1.0;
  let bestItems: DrawItem[] = [];
  let bestW = 0;
  let bestH = 0;

  for (let pass = 0; pass < 6; pass += 1) {
    const [items, w, h] = runPass(cx, diagram, size, wrap, look);
    bestItems = items;
    bestW = w;
    bestH = h;
    if (w <= maxWidth || maxWidth <= 0) break;
    if (
      wrap > NARROW_WRAP &&
      (diagram.kind === "flow" || diagram.kind === "class" || diagram.kind === "er")
    ) {
      wrap = NARROW_WRAP;
      continue;
    }
    const next = Math.max(minSize, ((size * maxWidth) / w) * 0.98);
    if (next >= size - 1e-3) break;
    size = next;
  }

  if (bestItems.length === 0 || bestW <= 0 || bestH <= 0) return undefined;
  return {
    kind: diagram.kind,
    width: Math.ceil(bestW),
    height: Math.ceil(bestH),
    items: bestItems,
  };
}

export function fmtNum(n: number): string {
  return Number.isInteger(n) ? String(n) : Number(n.toFixed(2)).toString();
}

export function cornersPath(r: Rect, radii: readonly [number, number, number, number]): string {
  const maxR = Math.min(r.w / 2, r.h / 2);
  const tl = Math.min(radii[0], maxR);
  const tr = Math.min(radii[1], maxR);
  const br = Math.min(radii[2], maxR);
  const bl = Math.min(radii[3], maxR);
  const x0 = r.x;
  const y0 = r.y;
  const x1 = r.x + r.w;
  const y1 = r.y + r.h;
  return [
    `M ${fmtNum(x0 + tl)} ${fmtNum(y0)}`,
    `H ${fmtNum(x1 - tr)}`,
    tr > 0 ? `A ${fmtNum(tr)} ${fmtNum(tr)} 0 0 1 ${fmtNum(x1)} ${fmtNum(y0 + tr)}` : "",
    `V ${fmtNum(y1 - br)}`,
    br > 0 ? `A ${fmtNum(br)} ${fmtNum(br)} 0 0 1 ${fmtNum(x1 - br)} ${fmtNum(y1)}` : "",
    `H ${fmtNum(x0 + bl)}`,
    bl > 0 ? `A ${fmtNum(bl)} ${fmtNum(bl)} 0 0 1 ${fmtNum(x0)} ${fmtNum(y1 - bl)}` : "",
    `V ${fmtNum(y0 + tl)}`,
    tl > 0 ? `A ${fmtNum(tl)} ${fmtNum(tl)} 0 0 1 ${fmtNum(x0 + tl)} ${fmtNum(y0)}` : "",
    "Z",
  ]
    .filter(Boolean)
    .join(" ");
}

export function strokeToPathD(st: Stroke): string {
  switch (st.kind) {
    case "line":
      return `M ${fmtNum(st.x0)} ${fmtNum(st.y0)} L ${fmtNum(st.x1)} ${fmtNum(st.y1)}`;
    case "polyline": {
      if (st.points.length === 0) return "";
      const [first, ...rest] = st.points;
      const segs = rest.map(([x, y]) => `L ${fmtNum(x)} ${fmtNum(y)}`).join(" ");
      return `M ${fmtNum(first![0])} ${fmtNum(first![1])}${segs ? ` ${segs}` : ""}${st.closed ? " Z" : ""}`;
    }
    case "roundedRect":
      return cornersPath(st.rect, [st.radius, st.radius, st.radius, st.radius]);
    case "circle": {
      const { cx, cy, r } = st;
      return `M ${fmtNum(cx - r)} ${fmtNum(cy)} A ${fmtNum(r)} ${fmtNum(r)} 0 1 0 ${fmtNum(cx + r)} ${fmtNum(cy)} A ${fmtNum(r)} ${fmtNum(r)} 0 1 0 ${fmtNum(cx - r)} ${fmtNum(cy)} Z`;
    }
  }
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Serialize a laid-out `RenderedScene` into a self-contained SVG document string. */
export function serializeSceneToSvg(
  scene: RenderedScene,
  fontFamily = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
): string {
  const lines: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${fmtNum(scene.width)} ${fmtNum(scene.height)}" width="${fmtNum(scene.width)}" height="${fmtNum(scene.height)}" role="img" aria-label="Mermaid ${scene.kind} diagram">`,
  ];
  const fontAttr = escapeXml(fontFamily);

  for (const item of scene.items) {
    switch (item.kind) {
      case "fill": {
        const r = Math.min(item.radius, item.rect.w / 2, item.rect.h / 2);
        const rx = r > 0 ? ` rx="${fmtNum(r)}" ry="${fmtNum(r)}"` : "";
        lines.push(
          `  <rect x="${fmtNum(item.rect.x)}" y="${fmtNum(item.rect.y)}" width="${fmtNum(item.rect.w)}" height="${fmtNum(item.rect.h)}"${rx} fill="${colorToCss(item.color)}" />`,
        );
        break;
      }
      case "corners":
        lines.push(
          `  <path d="${cornersPath(item.rect, item.radii)}" fill="${colorToCss(item.color)}" />`,
        );
        break;
      case "polygon": {
        const pts = item.points.map(([x, y]) => `${fmtNum(x)},${fmtNum(y)}`).join(" ");
        lines.push(`  <polygon points="${pts}" fill="${colorToCss(item.color)}" />`);
        break;
      }
      case "path": {
        const d = item.strokes.map(strokeToPathD).filter(Boolean).join(" ");
        if (d.length === 0) break;
        const dash =
          item.dash !== undefined
            ? ` stroke-dasharray="${fmtNum(item.dash[0])} ${fmtNum(item.dash[1])}"`
            : "";
        lines.push(
          `  <path d="${d}" fill="none" stroke="${colorToCss(item.color)}" stroke-width="${fmtNum(item.width)}" stroke-linecap="round" stroke-linejoin="round"${dash} />`,
        );
        break;
      }
      case "text": {
        const anchor = item.align === "center" ? "middle" : "start";
        const weight = item.bold ? ' font-weight="600"' : "";
        lines.push(
          `  <text x="${fmtNum(item.x)}" y="${fmtNum(item.y)}" fill="${colorToCss(item.color)}" font-size="${fmtNum(item.size)}" font-family="${fontAttr}"${weight} text-anchor="${anchor}" dominant-baseline="central">${escapeXml(item.text)}</text>`,
        );
        break;
      }
    }
  }

  lines.push("</svg>");
  return lines.join("\n");
}
