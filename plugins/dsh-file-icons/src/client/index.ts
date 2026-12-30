/**
 * Browser client entry for `dsh-file-icons`.
 *
 * - Replaces all native DSH file icons (`FileTypeIcon`, `classifyFileType`,
 *   `classifyLinkPath`) with `@lobehub/assets-fileicon` SVGs served via DSH's
 *   native `./assets/*` package route.
 * - Replaces workspace `FileTree` directory icons with semantic closed/open
 *   `@lobehub/assets-fileicon` folder icons when `folderIcons` is enabled.
 * - Tracks DSH's active color scheme (`ctx.theme` + `body[data-ds-dark-theme]`)
 *   to switch `*_light.svg` variants automatically in light mode.
 * - Provides `ctx.fileIcons` so other Client plugins can register overrides.
 */

import type { Context as ClientContext } from "@deepseek-ai/cordis";
import type { SyncedConfig } from "@deepseek-ai/dsh-client-config/types";
import type { Config as FileIconsHostConfig } from "../index.ts";
import { DEFAULT_FILE_ICONS_CONFIG, type FileIconsConfig } from "../types.ts";
import { installPrimitivesBridge, type MutablePrimitivesExports } from "./bridge.tsx";
import {
  ASSET_PREFIX,
  hasLightVariant,
  hasLobeIcon,
  resolveLobeAssetUrl,
  type ColorScheme,
} from "./catalog.ts";
import { installFolderTreeIcons } from "./folder-tree.ts";
import { installMentionIcons } from "./mentions.tsx";
import {
  classifyLobeFileIcon,
  classifyLobeLinkKind,
  collectReferencedLobeIcons,
  DEFAULT_FILE_ICON,
  DEFAULT_FOLDER_ICON,
  DEFAULT_FOLDER_OPEN_ICON,
  FILE_EXTENSION_ICONS,
  FILE_NAME_ICONS,
  FILE_PREFIX_ICONS,
  FILE_SUFFIX_ICONS,
  FOLDER_NAME_ICONS,
  resolveLobeFolderIcon,
  resolveLobeIconForKind,
  STOCK_KIND_TO_LOBE_ICON,
} from "./lobe-map.ts";
import {
  FileIconRegistry,
  ICON_INSTANCE_ID_TOKEN,
  type FileIconRule,
  type FileIconsService,
  type ResolvedIconVisual,
} from "./registry.ts";

export {
  ASSET_PREFIX,
  classifyLobeFileIcon,
  classifyLobeLinkKind,
  collectReferencedLobeIcons,
  DEFAULT_FILE_ICON,
  DEFAULT_FOLDER_ICON,
  DEFAULT_FOLDER_OPEN_ICON,
  FILE_EXTENSION_ICONS,
  FILE_NAME_ICONS,
  FILE_PREFIX_ICONS,
  FILE_SUFFIX_ICONS,
  FileIconRegistry,
  FOLDER_NAME_ICONS,
  hasLightVariant,
  hasLobeIcon,
  ICON_INSTANCE_ID_TOKEN,
  installFolderTreeIcons,
  installPrimitivesBridge,
  resolveLobeAssetUrl,
  resolveLobeFolderIcon,
  resolveLobeIconForKind,
  STOCK_KIND_TO_LOBE_ICON,
  type ColorScheme,
  type FileIconRule,
  type FileIconsService,
  type MutablePrimitivesExports,
  type ResolvedIconVisual,
};

declare module "@deepseek-ai/cordis" {
  interface Context {
    fileIcons: FileIconsService;
  }
}

// Keep a direct CJS `require` call (never `import * as`) so Bun does not wrap the
// module exports in a read-only `__toESM` proxy and we patch the live module table object.
declare const require: (specifier: string) => unknown;

function resolvePrimitivesExports(): MutablePrimitivesExports {
  const mod = require("@deepseek-ai/dsh-client-ui-primitives/client");
  if (
    typeof mod !== "object" ||
    mod === null ||
    typeof (mod as Record<string, unknown>).FileTypeIcon !== "function" ||
    typeof (mod as Record<string, unknown>).classifyFileType !== "function"
  ) {
    throw new Error(
      "dsh-file-icons: @deepseek-ai/dsh-client-ui-primitives/client did not expose FileTypeIcon/classifyFileType",
    );
  }
  return mod as MutablePrimitivesExports;
}

interface ThemeServiceLike {
  readonly getTheme?: () => { readonly active?: { readonly colorScheme?: ColorScheme } };
}

function readDomColorScheme(): ColorScheme {
  if (typeof document !== "undefined" && document.body !== null) {
    return document.body.hasAttribute("data-ds-dark-theme") ? "dark" : "light";
  }
  return "dark";
}

export const inject: readonly string[] = [];

export function apply(ctx: ClientContext, config?: SyncedConfig<FileIconsHostConfig>): void {
  const primitives = resolvePrimitivesExports();
  const registry = new FileIconRegistry();
  registry.setColorScheme(readDomColorScheme());

  ctx.effect(
    () => ctx.reflect.provide("fileIcons", registry),
    "dsh-file-icons: provide fileIcons service",
  );

  ctx.effect(
    () => installPrimitivesBridge(primitives, registry),
    "dsh-file-icons: bridge ui-primitives FileTypeIcon",
  );

  ctx.effect(
    () => installFolderTreeIcons(registry),
    "dsh-file-icons: semantic workspace folder icons",
  );

  // Sync volatile Host configuration reactively.
  ctx.effect(() => {
    const syncConfig = () => {
      registry.setFolderIconsEnabled(
        config?.folderIcons?.get() ?? DEFAULT_FILE_ICONS_CONFIG.folderIcons,
      );
      registry.setThemeAware(config?.themeAware?.get() ?? DEFAULT_FILE_ICONS_CONFIG.themeAware);
    };

    syncConfig();

    const unsubs: Array<() => void> = [];
    if (config?.folderIcons !== undefined) unsubs.push(config.folderIcons.subscribe(syncConfig));
    if (config?.themeAware !== undefined) unsubs.push(config.themeAware.subscribe(syncConfig));

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, "dsh-file-icons: sync volatile config");

  // Track DSH theme changes through `ctx.theme` when available, with DOM fallback.
  const maybeInject = (
    ctx as unknown as {
      inject?: (deps: readonly string[], callback: (sub: ClientContext) => void) => void;
    }
  ).inject;
  if (typeof maybeInject === "function") {
    maybeInject.call(ctx, ["inputTriggers"], (subCtx) => {
      subCtx.effect(
        () => installMentionIcons(subCtx.inputTriggers, registry),
        "dsh-file-icons: @ reference menu",
      );
    });
    maybeInject.call(ctx, ["theme"], (subCtx) => {
      const theme = subCtx.get("theme") as ThemeServiceLike | undefined;
      const active = theme?.getTheme?.()?.active?.colorScheme;
      if (active === "light" || active === "dark") {
        registry.setColorScheme(active);
      }
      const onThemeChange = (snapshot: {
        readonly active?: { readonly colorScheme?: ColorScheme };
      }) => {
        const next = snapshot?.active?.colorScheme;
        if (next === "light" || next === "dark") {
          registry.setColorScheme(next);
        }
      };
      const maybeOn = (
        subCtx as unknown as {
          on?: (
            event: string,
            listener: (snapshot: {
              readonly active?: { readonly colorScheme?: ColorScheme };
            }) => void,
          ) => () => void;
        }
      ).on;
      if (typeof maybeOn === "function") {
        subCtx.effect(
          () => maybeOn.call(subCtx, "theme/change", onThemeChange),
          "dsh-file-icons: watch theme changes",
        );
      }
    });
  } else if (
    typeof document !== "undefined" &&
    document.body !== null &&
    typeof MutationObserver !== "undefined"
  ) {
    ctx.effect(() => {
      const observer = new MutationObserver(() => {
        registry.setColorScheme(readDomColorScheme());
      });
      observer.observe(document.body, {
        attributes: true,
        attributeFilter: ["data-ds-dark-theme"],
      });
      return () => {
        observer.disconnect();
      };
    }, "dsh-file-icons: watch body dark-theme attribute");
  }
}
