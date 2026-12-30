/**
 * Browser Client half of `dsh-fonts`:
 * - Installs UI/prose CSS separation and scoped picker styles
 * - Owns `UiFontController` syncing `fonts.uiFontFamily` with `document.body`
 * - Lazily loads Host-enumerated system fonts from `GET api/fonts.system`
 * - Shadows `settings.general.item` `id: 'font-size'` (`order: 11`, `priority: -10`)
 *   reversibly with the searchable font picker + independent UI font setting
 */

import type { Context as ClientContext } from "@deepseek-ai/cordis";
import type { SyncedConfig } from "@deepseek-ai/dsh-client-config/types";
import type { Config as FontsHostConfig } from "../index.ts";
import type {} from "@deepseek-ai/dsh-client-connection/client";
import type {} from "@deepseek-ai/dsh-client-locale/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-settings/client";
import type { FontRole, ThemeSnapshot } from "@deepseek-ai/dsh-client-ui-theme/client";
import { FONTS_SETTINGS_NAMESPACE, FONTS_SLOT_PRIORITY, type FontsSettings } from "../shared.ts";
import { createFontSettingsPanel } from "./FontSettingsPanel.tsx";
import {
  de,
  en,
  es,
  FONTS_LOCALE_NS,
  formatLocaleParams,
  fr,
  ja,
  pt,
  ru,
  zh,
  type FontsLocaleKey,
} from "./locales.ts";
import { FontSettingsViewStore, SystemFontsStore, UiFontController } from "./state.ts";
import { buildClientStylesheet, installFontStyles } from "./styles.ts";

export { createFontSettingsPanel } from "./FontSettingsPanel.tsx";
export { FontFamilyPicker } from "./FontFamilyPicker.tsx";
export { FontSettingsViewStore, SystemFontsStore, UiFontController } from "./state.ts";
export { buildClientStylesheet, installFontStyles } from "./styles.ts";
export { FONTS_LOCALE_NS, zh, en } from "./locales.ts";

export const inject = ["slots", "locale", "remote", "configForms", "theme"];

export function apply(ctx: ClientContext, config?: SyncedConfig<FontsHostConfig>): void {
  installFontStyles(ctx);

  const dictionaries = { zh, en, ja, es, fr, de, ru, pt };
  ctx.effect(() => ctx.locale.register(FONTS_LOCALE_NS, dictionaries), "dsh-fonts: locale");

  const rawTranslate = ctx.locale.bind(FONTS_LOCALE_NS);
  const translate = (key: FontsLocaleKey, params?: Record<string, string | number>): string =>
    formatLocaleParams(rawTranslate(key as never, params), params);

  const form = ctx.configForms.get<FontsSettings>(FONTS_SETTINGS_NAMESPACE);
  const uiFont = new UiFontController({
    form,
    fallbackInitial: config?.uiFontFamily?.get(),
  });
  ctx.effect(
    () => () => {
      uiFont.dispose();
    },
    "dsh-fonts: ui font presenter",
  );

  const systemFonts = new SystemFontsStore();
  ctx.effect(
    () => () => {
      systemFonts.dispose();
    },
    "dsh-fonts: system fonts store",
  );
  ctx.on("connection/reset", () => {
    systemFonts.reset();
  });

  const viewStore = new FontSettingsViewStore(ctx.theme.getTheme(), uiFont.getSnapshot());
  ctx.on("theme/change", (snapshot: ThemeSnapshot) => {
    viewStore.syncTheme(snapshot);
  });
  ctx.effect(
    () =>
      uiFont.subscribe(() => {
        viewStore.syncUiFont(uiFont.getSnapshot());
      }),
    "dsh-fonts: sync ui font",
  );

  const Panel = createFontSettingsPanel({
    viewStore,
    systemFonts,
    t: translate,
    setUiFontFamily: (value: string) => {
      uiFont.setUiFontFamily(value);
    },
    setRoleFontFamily: (role: FontRole, value: string) => {
      ctx.theme.setFontFamily(role, value);
    },
    setRoleFontSize: (role: FontRole, px: number) => {
      ctx.theme.setFontSize(role, px);
    },
  });

  ctx.effect(
    () =>
      ctx.slots.inject("settings.general.item", () =>
        ctx.slots.register(
          {
            name: "settings.general.item",
            id: "font-size",
            order: 11,
            priority: FONTS_SLOT_PRIORITY,
          },
          Panel,
        ),
      ),
    "dsh-fonts: shadow settings.general.item font-size",
  );
}
