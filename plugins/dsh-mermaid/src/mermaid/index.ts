/** Public facade for the zero-dependency native Mermaid parser & SVG renderer. */

import type { Diagram } from "./ast.ts";
import { parseMermaid } from "./parse.ts";
import {
  layoutDiagram,
  serializeSceneToSvg,
  type LayoutOptions,
  type RenderedScene,
} from "./render-svg.ts";

export * from "./ast.ts";
export { parseMermaid } from "./parse.ts";
export { formatTime, monthStart } from "./parse-gantt.ts";
export {
  colorToCss,
  createLook,
  DEFAULT_DARK_LOOK,
  DEFAULT_LIGHT_LOOK,
  estimateTextWidth,
  hexColor,
  mixColor,
  type Color,
  type DrawItem,
  type Look,
  type Point,
  type Rect,
  type Stroke,
  type TextMeasure,
} from "./scene.ts";
export {
  cornersPath,
  fmtNum,
  layoutDiagram,
  serializeSceneToSvg,
  strokeToPathD,
  type LayoutOptions,
  type RenderedScene,
} from "./render-svg.ts";

export type RenderResult =
  | {
      readonly status: "ok";
      readonly diagram: Exclude<Diagram, { kind: "unsupported" }>;
      readonly scene: RenderedScene;
    }
  | { readonly status: "unsupported"; readonly diagramType: string }
  | { readonly status: "unrecognized" };

/** Parse and lay out Mermaid source into a `RenderedScene`. */
export function renderMermaidScene(source: string, options: LayoutOptions = {}): RenderResult {
  const diagram = parseMermaid(source);
  if (diagram === undefined) return { status: "unrecognized" };
  if (diagram.kind === "unsupported") {
    return { status: "unsupported", diagramType: diagram.diagramType };
  }
  const scene = layoutDiagram(diagram, options);
  if (scene === undefined) return { status: "unrecognized" };
  return { status: "ok", diagram, scene };
}

/** Parse, lay out, and serialize Mermaid source directly to an SVG string (or `undefined`). */
export function renderMermaidSvg(
  source: string,
  options: LayoutOptions = {},
  fontFamily?: string,
): string | undefined {
  const res = renderMermaidScene(source, options);
  if (res.status !== "ok") return undefined;
  return serializeSceneToSvg(res.scene, fontFamily);
}
