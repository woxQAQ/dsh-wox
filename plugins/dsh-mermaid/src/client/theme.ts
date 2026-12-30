/**
 * Derive Winc's adaptive `Look` palette from live DSH CSS theme tokens
 * (`--dsw-alias-*`) and the active color scheme.
 */

import {
  createLook,
  DEFAULT_DARK_LOOK,
  DEFAULT_LIGHT_LOOK,
  type Color,
  type Look,
} from "../mermaid/scene.ts";

let colorCanvasCtx: CanvasRenderingContext2D | null | undefined;

function getColorCanvas(): CanvasRenderingContext2D | null {
  if (colorCanvasCtx !== undefined) return colorCanvasCtx;
  if (typeof document === "undefined") {
    colorCanvasCtx = null;
    return null;
  }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    colorCanvasCtx = canvas.getContext("2d", { willReadFrequently: true });
  } catch {
    colorCanvasCtx = null;
  }
  return colorCanvasCtx;
}

function parseRgbString(value: string): Color | undefined {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/iu.exec(value.trim());
  if (hex !== null) {
    const raw = hex[1]!;
    if (raw.length === 3) {
      return {
        r: Number.parseInt(raw[0]! + raw[0]!, 16) / 255,
        g: Number.parseInt(raw[1]! + raw[1]!, 16) / 255,
        b: Number.parseInt(raw[2]! + raw[2]!, 16) / 255,
        a: 1,
      };
    }
    return {
      r: Number.parseInt(raw.slice(0, 2), 16) / 255,
      g: Number.parseInt(raw.slice(2, 4), 16) / 255,
      b: Number.parseInt(raw.slice(4, 6), 16) / 255,
      a: 1,
    };
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/iu.exec(value.trim());
  if (rgb !== null) {
    return {
      r: Math.max(0, Math.min(255, Number(rgb[1]))) / 255,
      g: Math.max(0, Math.min(255, Number(rgb[2]))) / 255,
      b: Math.max(0, Math.min(255, Number(rgb[3]))) / 255,
      a: 1,
    };
  }
  return undefined;
}

/** Resolve any CSS color (including `oklch(...)` or `color-mix(...)`) into an RGB `Color`. */
export function resolveCssColor(cssValue: string): Color | undefined {
  const trimmed = cssValue.trim();
  if (trimmed.length === 0) return undefined;
  const direct = parseRgbString(trimmed);
  if (direct !== undefined) return direct;

  const ctx = getColorCanvas();
  if (ctx === null) return undefined;
  try {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = "#000000";
    ctx.fillStyle = trimmed;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    return {
      r: (data[0] ?? 0) / 255,
      g: (data[1] ?? 0) / 255,
      b: (data[2] ?? 0) / 255,
      a: 1,
    };
  } catch {
    return undefined;
  }
}

export interface HostThemePalette {
  readonly look: Look;
  readonly fontFamily: string;
}

/** Read current DSH `--dsw-alias-*` tokens from `document.documentElement`. */
export function readHostThemePalette(colorScheme: "light" | "dark"): HostThemePalette {
  const dark = colorScheme === "dark";
  const fallback = dark ? DEFAULT_DARK_LOOK : DEFAULT_LIGHT_LOOK;
  const defaultFont = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  if (typeof document === "undefined" || typeof getComputedStyle !== "function") {
    return { look: fallback, fontFamily: defaultFont };
  }
  const style = getComputedStyle(document.documentElement);
  const page =
    resolveCssColor(style.getPropertyValue("--dsw-alias-bg-layer-1")) ??
    resolveCssColor(style.getPropertyValue("--dsw-alias-bg-base")) ??
    fallback.labelBg;
  const text =
    resolveCssColor(style.getPropertyValue("--dsw-alias-label-primary")) ?? fallback.text;
  const accent =
    resolveCssColor(style.getPropertyValue("--dsw-alias-brand-primary")) ?? fallback.title;
  const fontFamily = style.fontFamily || defaultFont;
  return {
    look: createLook(text, page, accent, dark),
    fontFamily,
  };
}
