/**
 * Shared types, constants, font-family normalization, and typography CSS
 * separation shared between the Host and browser Client halves of `dsh-fonts`.
 */

import type { FontRole } from "@deepseek-ai/dsh-client-ui-theme/client";

/** Settings namespace owned by `dsh-fonts` (matches `id: fonts` in `cordis.patch.yml`). */
export const FONTS_SETTINGS_NAMESPACE = "fonts";

/** Field inside the `fonts` settings namespace carrying the UI chrome font stack. */
export const UI_FONT_FAMILY_FIELD = "uiFontFamily";

/** Body CSS custom property carrying the normalized UI chrome font list. */
export const UI_FONT_FAMILY_VARIABLE = "--dsh-font-family-ui";

/** Authenticated Host Fetch route serving the enumerated system font list. */
export const SYSTEM_FONTS_PATH = "/api/fonts.system";

/** Browser-relative form of {@link SYSTEM_FONTS_PATH}. */
export const SYSTEM_FONTS_ROUTE = SYSTEM_FONTS_PATH.slice(1);

/** Slot priority shadowing stock `settings.general.item` `font-size` (priority 0). */
export const FONTS_SLOT_PRIORITY = -10;

/** Body attribute gating our UI/prose CSS separation rules so unloading reverts cleanly. */
export const FONTS_ACTIVE_ATTRIBUTE = "data-dsh-fonts-active";

/** Extended font roles configurable in Settings (adds independent `ui` ahead of stock roles). */
export type ExtendedFontRole = "ui" | FontRole;

/** Durable settings section persisted under the `fonts` namespace. */
export interface FontsSettings {
  /** UI chrome font list placed before the built-in stack; `''` keeps the built-in stack. */
  uiFontFamily: string;
}

/** One font family discovered on the Host operating system. */
export interface SystemFontInfo {
  /** Canonical family name used in CSS `font-family` declarations. */
  readonly family: string;
  /** Additional localized or secondary aliases for search matching. */
  readonly aliases: readonly string[];
  /** True when the font is a usable monospace / dual-width coding font. */
  readonly monospace: boolean;
  /** Optional localized display name when distinct from {@link family}. */
  readonly localizedName?: string;
}

/** JSON payload returned by `GET /api/fonts.system`. */
export interface SystemFontsResponse {
  readonly fonts: readonly SystemFontInfo[];
  readonly platform: string;
  readonly source: "fontconfig" | "appkit" | "none";
  readonly cachedAt: number;
}

/** Font size bounds mirrored from `@deepseek-ai/dsh-client-ui-theme` so Client bundles avoid internal value imports. */
export const ROLE_FONT_SIZE_BOUNDS: Readonly<
  Record<FontRole, { readonly min: number; readonly max: number; readonly default: number }>
> = Object.freeze({
  text: Object.freeze({ min: 10, max: 22, default: 14 }),
  code: Object.freeze({ min: 10, max: 16, default: 11 }),
  terminal: Object.freeze({ min: 10, max: 20, default: 13 }),
});

/** CSS Fonts generic and system family keywords that must stay unquoted. */
const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "emoji",
  "math",
  "fangsong",
  "-apple-system",
  "blinkmacsystemfont",
]);

/**
 * Strip unsafe CSS characters from one raw font family name.
 * Matches `@deepseek-ai/dsh-client-ui-theme`'s normalization contract.
 */
function sanitizeFamilyToken(raw: string): string {
  return raw
    .replace(/["'\\<>\u0000-\u001f\u007f]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * Normalize a comma-separated font-family list into a safe CSS `font-family` value.
 * Generic keywords stay unquoted; all other names are double-quoted.
 */
export function normalizeFontFamily(value: string): string {
  return value
    .split(",")
    .map(sanitizeFamilyToken)
    .filter((name) => name !== "")
    .map((name) => (GENERIC_FAMILIES.has(name.toLowerCase()) ? name : `"${name}"`))
    .join(", ");
}

/** Parse a raw or normalized CSS font-family list into unquoted family names. */
export function parseFontFamilyList(value: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of value.split(",")) {
    const clean = sanitizeFamilyToken(part);
    if (clean === "") continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(clean);
  }
  return result;
}

/** Format an ordered list of unquoted family names into a normalized CSS font-family string. */
export function formatFontFamilyList(families: readonly string[]): string {
  return normalizeFontFamily(families.join(", "));
}

/** Whether a role restricts its system font picker to monospace fonts only. */
export function isMonospaceRole(role: ExtendedFontRole): boolean {
  return role === "code" || role === "terminal";
}

/** Filter system fonts for a target role (`code` and `terminal` receive monospace fonts only). */
export function filterFontsForRole(
  fonts: readonly SystemFontInfo[],
  role: ExtendedFontRole,
): readonly SystemFontInfo[] {
  if (!isMonospaceRole(role)) return fonts;
  return fonts.filter((font) => font.monospace);
}

/** Case-insensitive substring matcher across canonical family name, localized name, and aliases. */
export function matchesFontQuery(font: SystemFontInfo, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  if (font.family.toLowerCase().includes(needle)) return true;
  if (font.localizedName !== undefined && font.localizedName.toLowerCase().includes(needle))
    return true;
  return font.aliases.some((alias) => alias.toLowerCase().includes(needle));
}

/**
 * Shared CSS rules separating the UI chrome font (`--dsh-font-family-ui`) from
 * the conversation prose font (`--dsh-font-family-text`):
 *
 * - `--dsh-font-family-ui-resolved` drives `--dsw-font-family` (and `--dsw-font`),
 *   controlling sidebar, settings, modals, menus, buttons, and general UI chrome.
 * - `--dsh-font-family-prose-resolved` prefers `--dsh-font-family-text` when set
 *   and falls back to `--dsh-font-family-ui-resolved`, driving all Markdown prose
 *   tokens (`--dsw-font-markdown-*` except code variants) and user message bubbles.
 * - `html body` specificity (0,0,2) beats stock `body` rules (0,0,1) regardless
 *   of stylesheet insertion order or HMR reloads.
 */
export function buildFontSeparationCss(): string {
  return `
html body[${FONTS_ACTIVE_ATTRIBUTE}] {
  --dsh-font-family-ui-resolved: var(--dsh-font-family-ui, var(--dsh-font-family-text-default)), var(--dsh-font-family-text-default);
  --dsh-font-family-prose-resolved: var(--dsh-font-family-text, var(--dsh-font-family-ui-resolved)), var(--dsh-font-family-text-default);
  --dsw-font-family: var(--dsh-font-family-ui-resolved);
  --dsw-font: var(--dsh-font-family-ui-resolved);

  --dsw-font-markdown-h1: 700 calc(21px + var(--dsh-content-font-delta, 0px)) / calc(30px + var(--dsh-content-font-delta, 0px)) var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-h1-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-h2: 700 calc(19px + var(--dsh-content-font-delta, 0px)) / calc(28px + var(--dsh-content-font-delta, 0px)) var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-h2-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-h3: 700 calc(18px + var(--dsh-content-font-delta, 0px)) / calc(26px + var(--dsh-content-font-delta, 0px)) var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-h3-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-h4: 600 var(--dsh-content-font-size, 14px) / calc(24px + var(--dsh-content-font-delta, 0px)) var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-h4-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-base: var(--dsh-content-font-size, 14px) / calc(24px + var(--dsh-content-font-delta, 0px)) var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-base-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-base-strong: 600 var(--dsh-content-font-size, 14px) / calc(24px + var(--dsh-content-font-delta, 0px)) var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-base-strong-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-base-italic: italic var(--dsh-content-font-size, 14px) / calc(24px + var(--dsh-content-font-delta, 0px)) var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-base-italic-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-base-strong-italic: italic 600 var(--dsh-content-font-size, 14px) / calc(24px + var(--dsh-content-font-delta, 0px)) var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-base-strong-italic-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-table: var(--dsh-content-font-size-secondary, 13px) / calc(22px + var(--dsh-content-font-delta-secondary, 0px)) var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-table-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-table-head: 500 var(--dsh-content-font-size-secondary, 13px) / calc(22px + var(--dsh-content-font-delta-secondary, 0px)) var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-table-head-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-small: 12px / 20px var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-small-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-small-strong: 600 12px / 20px var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-small-strong-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-small-italic: italic 12px / 20px var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-small-italic-font-family: var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-small-strong-italic: italic 600 12px / 20px var(--dsh-font-family-prose-resolved);
  --dsw-font-markdown-small-strong-italic-font-family: var(--dsh-font-family-prose-resolved);
}

body[${FONTS_ACTIVE_ATTRIBUTE}] [data-slot='conversation.chat.user.content'] {
  font-family: var(--dsh-font-family-prose-resolved);
}
`.trim();
}
