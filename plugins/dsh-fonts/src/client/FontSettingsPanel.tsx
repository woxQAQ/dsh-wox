/**
 * Enhanced Font Settings panel shadowing stock `settings.general.item` (`id: 'font-size'`).
 *
 * Preserves stock disclosure rhythm (text size row with expander) while adding:
 * 1. Independent UI chrome font picker (all system fonts)
 * 2. Conversation text font picker (all system fonts)
 * 3. Code font picker (monospace system fonts only) + code font size
 * 4. Terminal font picker (monospace system fonts only) + terminal font size
 */

import { useCallback, useId, useState, useSyncExternalStore } from "react";
import {
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { FontRole } from "@deepseek-ai/dsh-client-ui-theme/client";
import type { PropsLocale, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots/client";
import type {} from "@deepseek-ai/dsh-client-ui-settings/client";
import { isMonospaceRole, ROLE_FONT_SIZE_BOUNDS, type ExtendedFontRole } from "../shared.ts";
import { FontFamilyPicker } from "./FontFamilyPicker.tsx";
import type { FontsTranslator } from "./locales.ts";
import type { FontSettingsViewStore, SystemFontsStore } from "./state.ts";

export interface FontSettingsPanelDeps {
  readonly viewStore: FontSettingsViewStore;
  readonly systemFonts: SystemFontsStore;
  readonly setUiFontFamily: (value: string) => void;
  readonly setRoleFontFamily: (role: FontRole, value: string) => void;
  readonly setRoleFontSize: (role: FontRole, px: number) => void;
}

interface SizeRowProps {
  readonly role: FontRole;
  readonly fontSize: number;
  readonly t: FontsTranslator;
  readonly onChange: (px: number) => void;
  readonly expander?:
    | {
        readonly open: boolean;
        readonly controls: string;
        readonly onToggle: () => void;
      }
    | undefined;
}

function FontSizeRow({ role, fontSize, t, onChange, expander }: SizeRowProps) {
  const { min, max } = ROLE_FONT_SIZE_BOUNDS[role];
  return (
    <div className="dsh-fonts-row">
      <div className="dsh-fonts-row-text">
        <div className="dsh-fonts-title">{t(`fontSize.${role}.title`)}</div>
        <div className="dsh-fonts-desc">{t(`fontSize.${role}.description`)}</div>
      </div>
      <div className="dsh-fonts-size-control">
        <div className="dsh-fonts-stepper">
          <span className="dsh-fonts-stepper-value">{fontSize}</span>
          <span className="dsh-fonts-stepper-arrows">
            <button
              type="button"
              className="dsh-fonts-stepper-arrow"
              aria-label={t(`fontSize.${role}.increase`)}
              disabled={fontSize >= max}
              onClick={() => {
                onChange(fontSize + 1);
              }}
            >
              <IconChevronUpOutlineRegular size={9} />
            </button>
            <button
              type="button"
              className="dsh-fonts-stepper-arrow"
              aria-label={t(`fontSize.${role}.decrease`)}
              disabled={fontSize <= min}
              onClick={() => {
                onChange(fontSize - 1);
              }}
            >
              <IconChevronDownOutlineRegular size={9} />
            </button>
          </span>
        </div>
        <span className="dsh-fonts-stepper-unit">{t("fontSize.unit")}</span>
        {expander !== undefined && (
          <button
            type="button"
            className="dsh-fonts-expander"
            aria-label={t("fontSize.more")}
            title={t("fontSize.more")}
            aria-expanded={expander.open}
            aria-controls={expander.controls}
            onClick={expander.onToggle}
          >
            <IconChevronDownOutlineRegular size={12} />
          </button>
        )}
      </div>
    </div>
  );
}

export function createFontSettingsPanel(deps: FontSettingsPanelDeps) {
  return function FontSettingsPanel(
    props: PropsRuntime<"settings.general.item"> & PropsLocale<"dsh-fonts">,
  ) {
    const { t } = props;
    const [open, setOpen] = useState(false);
    const regionId = useId();
    const Portal = props.useDocumentPortal();

    const view = useSyncExternalStore(
      deps.viewStore.subscribe,
      deps.viewStore.getSnapshot,
      deps.viewStore.getSnapshot,
    );
    const systemFontsState = useSyncExternalStore(
      deps.systemFonts.subscribe,
      deps.systemFonts.getSnapshot,
      deps.systemFonts.getSnapshot,
    );

    const toggleOpen = useCallback(() => {
      setOpen((prev) => {
        const next = !prev;
        if (next) deps.systemFonts.ensureLoaded();
        return next;
      });
    }, []);

    const ensureLoaded = useCallback(() => {
      deps.systemFonts.ensureLoaded();
    }, []);
    const refreshFonts = useCallback(() => {
      deps.systemFonts.refresh();
    }, []);

    const renderFamilyRow = (role: ExtendedFontRole) => {
      const title = t(`fontFamily.${role}.title`);
      const value = role === "ui" ? view.uiFontFamily : view.fontFamilies[role];
      const onChange =
        role === "ui"
          ? deps.setUiFontFamily
          : (next: string) => {
              deps.setRoleFontFamily(role, next);
            };

      return (
        <div key={`family-${role}`} className="dsh-fonts-row dsh-fonts-row-stacked">
          <div className="dsh-fonts-row-text">
            <div className="dsh-fonts-title-line">
              <div className="dsh-fonts-title">{title}</div>
              {isMonospaceRole(role) && (
                <span className="dsh-fonts-mono-tag">{t("fontFamily.monoBadge")}</span>
              )}
            </div>
            <div className="dsh-fonts-desc">{t(`fontFamily.${role}.description`)}</div>
          </div>
          <FontFamilyPicker
            role={role}
            value={value}
            ariaLabel={title}
            systemFonts={systemFontsState}
            t={t}
            Portal={Portal}
            onEnsureLoaded={ensureLoaded}
            onRefresh={refreshFonts}
            onChange={onChange}
          />
        </div>
      );
    };

    return (
      <div className="dsh-fonts-group" data-dsh-fonts-panel="">
        <FontSizeRow
          role="text"
          fontSize={view.fontSizes.text}
          t={t}
          onChange={(px) => {
            deps.setRoleFontSize("text", px);
          }}
          expander={{ open, controls: regionId, onToggle: toggleOpen }}
        />
        {view.uiFontSaveFailed && (
          <div className="dsh-fonts-desc" role="alert">
            {t("fontFamily.ui.saveError")}
          </div>
        )}
        {open && (
          <div id={regionId}>
            {renderFamilyRow("ui")}
            {renderFamilyRow("text")}
            {renderFamilyRow("code")}
            <FontSizeRow
              role="code"
              fontSize={view.fontSizes.code}
              t={t}
              onChange={(px) => {
                deps.setRoleFontSize("code", px);
              }}
            />
            {renderFamilyRow("terminal")}
            <FontSizeRow
              role="terminal"
              fontSize={view.fontSizes.terminal}
              t={t}
              onChange={(px) => {
                deps.setRoleFontSize("terminal", px);
              }}
            />
          </div>
        )}
      </div>
    );
  };
}
