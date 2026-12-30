/**
 * Runtime asset catalog for `@lobehub/assets-fileicon` SVGs served through
 * DSH's native package asset route (`plugins/dsh-file-icons/assets/<rev>/<name>.svg`).
 *
 * Build-time constants (`__LOBE_ASSET_PREFIX__`, `__LOBE_AVAILABLE_ICONS__`,
 * `__LOBE_LIGHT_VARIANTS__`) are injected by `scripts/build.ts` directly from
 * the packaged `@lobehub/assets-fileicon` assets directory.
 */

export type ColorScheme = "light" | "dark";

declare const __LOBE_ASSET_PREFIX__: string | undefined;
declare const __LOBE_AVAILABLE_ICONS__: readonly string[] | undefined;
declare const __LOBE_LIGHT_VARIANTS__: readonly string[] | undefined;

const DEFAULT_ASSET_PREFIX = "plugins/dsh-file-icons/assets/";

const FALLBACK_LIGHT_VARIANTS: readonly string[] = [
  "auto",
  "blink",
  "browserlist",
  "bun",
  "chess",
  "circleci",
  "code-climate",
  "crystal",
  "deno",
  "drone",
  "folder-intellij-open",
  "folder-intellij",
  "folder-jinja-open",
  "folder-jinja",
  "hcl",
  "huff",
  "jinja",
  "nano-staged",
  "netlify",
  "next",
  "openapi",
  "payload",
  "pnpm",
  "remix",
  "rubocop",
  "semantic-release",
  "snowpack",
  "stitches",
  "stylelint",
  "tldraw",
  "turborepo",
  "uml",
  "vercel",
  "wakatime",
];

export const ASSET_PREFIX: string =
  typeof __LOBE_ASSET_PREFIX__ === "string" && __LOBE_ASSET_PREFIX__.length > 0
    ? __LOBE_ASSET_PREFIX__
    : DEFAULT_ASSET_PREFIX;

const AVAILABLE_ICON_LIST: readonly string[] =
  typeof __LOBE_AVAILABLE_ICONS__ !== "undefined" && Array.isArray(__LOBE_AVAILABLE_ICONS__)
    ? __LOBE_AVAILABLE_ICONS__
    : [];

const LIGHT_VARIANT_LIST: readonly string[] =
  typeof __LOBE_LIGHT_VARIANTS__ !== "undefined" && Array.isArray(__LOBE_LIGHT_VARIANTS__)
    ? __LOBE_LIGHT_VARIANTS__
    : FALLBACK_LIGHT_VARIANTS;

const AVAILABLE_ICON_SET: ReadonlySet<string> = new Set(AVAILABLE_ICON_LIST);
const LIGHT_VARIANT_SET: ReadonlySet<string> = new Set(LIGHT_VARIANT_LIST);

/** Check whether an icon name exists in the bundled `@lobehub/assets-fileicon` catalog. */
export function hasLobeIcon(iconName: string): boolean {
  if (AVAILABLE_ICON_SET.size === 0) return false;
  return AVAILABLE_ICON_SET.has(iconName);
}

/** Check whether an icon has a dedicated `*_light.svg` variant for light themes. */
export function hasLightVariant(iconName: string): boolean {
  return LIGHT_VARIANT_SET.has(iconName);
}

/**
 * Resolve the document-relative SVG URL for one `@lobehub/assets-fileicon` entry,
 * picking the `*_light.svg` variant when in light theme and enabled.
 */
export function resolveLobeAssetUrl(
  iconName: string,
  colorScheme: ColorScheme,
  themeAware: boolean,
): string {
  const fileStem =
    themeAware && colorScheme === "light" && LIGHT_VARIANT_SET.has(iconName)
      ? `${iconName}_light`
      : iconName;
  return `${ASSET_PREFIX}${fileStem}.svg`;
}
