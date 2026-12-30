/** Browser Canvas 2D text measurer with caching and deterministic fallback. */

import { estimateTextWidth, type TextMeasure } from "../mermaid/scene.ts";

let measureCtx: CanvasRenderingContext2D | null | undefined;

function getMeasureContext(): CanvasRenderingContext2D | null {
  if (measureCtx !== undefined) return measureCtx;
  if (typeof document === "undefined") {
    measureCtx = null;
    return null;
  }
  try {
    measureCtx = document.createElement("canvas").getContext("2d");
  } catch {
    measureCtx = null;
  }
  return measureCtx;
}

export function createBrowserTextMeasurer(fontFamily: string): TextMeasure {
  const ctx = getMeasureContext();
  if (ctx === null) return estimateTextWidth;
  const cache = new Map<string, number>();

  return (text: string, size: number, bold: boolean): number => {
    const key = `${bold ? 1 : 0}:${Math.round(size * 10)}:${text}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    ctx.font = `${bold ? "600 " : ""}${size}px ${fontFamily}`;
    const width = ctx.measureText(text).width;
    if (cache.size > 4096) cache.clear();
    cache.set(key, width);
    return width;
  };
}
