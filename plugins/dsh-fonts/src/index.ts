/**
 * Host half of `dsh-fonts`:
 * - Owns the volatile `uiFontFamily` setting under the `fonts` namespace
 * - Injects pre-paint `--dsh-font-family-ui` and UI/prose CSS separation before first paint
 * - Exposes authenticated `GET /api/fonts.system` (with `?refresh=1`) over `ctx.connection.fetch`
 * - Provides `ctx.systemFonts` for Host-side inspection or collaboration
 */

import type { Context, Volatile } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import type { IndexInjection } from "@deepseek-ai/dsh-host-webserver";
import type {} from "@deepseek-ai/dsh-settings";
import Schema from "@deepseek-ai/schemastery";
import {
  buildFontSeparationCss,
  FONTS_ACTIVE_ATTRIBUTE,
  FONTS_SETTINGS_NAMESPACE,
  normalizeFontFamily,
  SYSTEM_FONTS_PATH,
  UI_FONT_FAMILY_VARIABLE,
  type FontsSettings,
  type SystemFontInfo,
  type SystemFontsResponse,
} from "./shared.ts";
import { enumerateSystemFonts, SystemFontService } from "./system-fonts.ts";

export {
  buildFontSeparationCss,
  filterFontsForRole,
  FONTS_ACTIVE_ATTRIBUTE,
  FONTS_SETTINGS_NAMESPACE,
  FONTS_SLOT_PRIORITY,
  formatFontFamilyList,
  isMonospaceRole,
  matchesFontQuery,
  normalizeFontFamily,
  parseFontFamilyList,
  ROLE_FONT_SIZE_BOUNDS,
  SYSTEM_FONTS_PATH,
  SYSTEM_FONTS_ROUTE,
  UI_FONT_FAMILY_FIELD,
  UI_FONT_FAMILY_VARIABLE,
  type ExtendedFontRole,
  type FontsSettings,
  type SystemFontInfo,
  type SystemFontsResponse,
} from "./shared.ts";
export { inspectSfntMonospace } from "./sfnt.ts";
export {
  enumerateSystemFonts,
  parseAppKitOutput,
  parseFontconfigOutput,
  SystemFontService,
  type EnumerateFontsOptions,
  type FontconfigFamilyCandidate,
} from "./system-fonts.ts";

declare module "@deepseek-ai/cordis" {
  interface Context {
    systemFonts: SystemFontService;
  }
}

/** Stable Cordis plugin name (matches `id: fonts` in `cordis.patch.yml`). */
export const name = FONTS_SETTINGS_NAMESPACE;

/** Runtime preferences projected to the browser and persisted via Host settings. */
export interface Config {
  /** UI chrome font list; `''` keeps the built-in stack. */
  uiFontFamily: Volatile<string>;
}

/** Live UI font preference schema. */
export const Config = Schema.object({
  uiFontFamily: Schema.string()
    .default("")
    .volatile()
    .description("Interface (UI chrome) font-family list; leave empty for the default stack."),
});

/**
 * Build pre-paint HTML injections so UI font customization and UI/prose
 * separation apply before client scripts boot (zero FOUC).
 */
export function buildBootUiFontInjections(uiFontFamily: string): IndexInjection[] {
  const normalized = normalizeFontFamily(uiFontFamily);
  const lines = [`document.body.setAttribute(${JSON.stringify(FONTS_ACTIVE_ATTRIBUTE)}, '');`];
  if (normalized !== "") {
    lines.push(
      `document.body.style.setProperty(${JSON.stringify(UI_FONT_FAMILY_VARIABLE)}, ${JSON.stringify(normalized)});`,
    );
  }
  return [
    { kind: "style", text: buildFontSeparationCss() },
    { kind: "script", placement: "body", text: `(() => {\n  ${lines.join("\n  ")}\n})()` },
  ];
}

/** Serve `GET /api/fonts.system` (optional `?refresh=1` bypasses the in-memory cache). */
export async function handleSystemFontsRequest(
  service: SystemFontService,
  request: Request,
): Promise<Response> {
  const url = new URL(request.url, "http://127.0.0.1");
  const refresh = url.searchParams.get("refresh") === "1";
  const payload = await service.getFonts({ refresh });
  return Response.json(payload satisfies SystemFontsResponse, {
    headers: { "cache-control": "no-store" },
  });
}

export function apply(ctx: Context, config: Config): void {
  // Suppress auto-generated config page; our UI lives inside General Settings -> Font settings.
  ctx.inject(["settings"], (child) => {
    child.effect(
      () => child.settings.configure({ auto: false }, ctx.fiber),
      "dsh-fonts: settings auto=false",
    );
  });

  // Inject pre-paint UI font variable and CSS separation rules into HTML responses.
  ctx.on("webserver/index-inject", (table) => {
    table.push(...buildBootUiFontInjections(config.uiFontFamily.get()));
  });

  const service = new SystemFontService(() => enumerateSystemFonts());
  ctx.provide("systemFonts", service);

  // Register authenticated Host route inside Connection's trust fence.
  ctx.inject(["connection"], (child) => {
    child.effect(
      () =>
        child.connection.fetch.register({
          path: SYSTEM_FONTS_PATH,
          methods: ["GET"],
          requestBody: "buffered",
          fetch: (request) => handleSystemFontsRequest(service, request),
        }),
      "dsh-fonts: /api/fonts.system route",
    );
  });
}
