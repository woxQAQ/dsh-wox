/**
 * Stylesheet manager for `dsh-fonts`: installs both the UI/prose CSS token
 * separation rules and scoped styles (`dsh-fonts-*`) for the font settings rows and
 * searchable system font picker, using only DSH `--dsw-*` design tokens.
 */

import type { Context as ClientContext } from "@deepseek-ai/cordis";
import { buildFontSeparationCss } from "../shared.ts";

const STYLE_ATTR = "data-dsh-fonts-style";

const COMPONENT_CSS = `
/* Font settings group matching stock FontSettingsGroup divider rhythm. */
.dsh-fonts-group {
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}

.dsh-fonts-group > :only-child,
.dsh-fonts-group > :nth-child(2) > :last-child {
  border-bottom: 0;
}

.dsh-fonts-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 16px 0;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}

.dsh-fonts-row-text {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-right: 48px;
}

@media (max-width: 767px) {
  html:not([data-windows-titlebar]):not([data-platform='darwin']) .dsh-fonts-row:not(.dsh-fonts-row-stacked) .dsh-fonts-row-text {
    padding-right: 16px;
  }

  .dsh-fonts-row-stacked {
    flex-direction: column;
    align-items: stretch;
  }

  .dsh-fonts-row-stacked .dsh-fonts-row-text {
    flex: none;
    padding-right: 0;
  }

  .dsh-fonts-picker-anchor {
    flex-basis: auto;
    width: 100%;
  }
}

.dsh-fonts-title-line {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dsh-fonts-title {
  font-size: 14px;
  font-weight: 400;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
}

.dsh-fonts-mono-tag {
  display: inline-flex;
  align-items: center;
  height: 18px;
  padding: 0 6px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
  font-family: var(--ds-font-family-code);
  white-space: nowrap;
}

.dsh-fonts-desc {
  font-size: 12px;
  font-weight: 400;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}

/* Font-size stepper matching stock FontSizeRow geometry. */
.dsh-fonts-size-control {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.dsh-fonts-stepper {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 72px;
  height: 36px;
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-module-platform);
}

.dsh-fonts-stepper-value {
  min-width: 18px;
  text-align: center;
  font-size: 14px;
  line-height: 22px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-primary);
}

.dsh-fonts-stepper-unit {
  font-size: 14px;
  line-height: 22px;
  color: var(--dsw-alias-label-secondary);
}

.dsh-fonts-stepper-arrows {
  position: absolute;
  right: 8px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  opacity: 0;
}

@media (hover: hover) {
  .dsh-fonts-stepper:hover .dsh-fonts-stepper-arrows {
    opacity: 1;
  }
}

.dsh-fonts-stepper:focus-within .dsh-fonts-stepper-arrows {
  opacity: 1;
}

@media (hover: none) {
  .dsh-fonts-stepper-arrows {
    opacity: 1;
  }
}

.dsh-fonts-stepper-arrow {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 17px;
  height: 12px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-xs);
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 75%, transparent);
  color: var(--dsw-alias-label-primary);
  cursor: pointer;
}

@media (hover: hover) {
  .dsh-fonts-stepper-arrow:hover:not(:disabled) {
    background: var(--dsw-alias-bg-layer-1);
  }
}

.dsh-fonts-stepper-arrow:disabled {
  color: var(--dsw-alias-label-caption);
  cursor: default;
}

.dsh-fonts-expander {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-xs);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

@media (hover: hover) {
  .dsh-fonts-expander:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.dsh-fonts-expander svg {
  transition: transform var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.dsh-fonts-expander[aria-expanded='true'] svg {
  transform: rotate(180deg);
}

/* Searchable system font picker trigger. */
.dsh-fonts-picker-anchor {
  position: relative;
  flex: 0 1 260px;
  min-width: 0;
  display: flex;
  align-items: center;
}

.dsh-fonts-picker-control {
  position: relative;
  display: flex;
  align-items: center;
  width: 100%;
  height: 36px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
  transition: border-color var(--ds-transition-duration-fast) var(--ds-ease-in-out),
    background-color var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.dsh-fonts-picker-control[data-open='true'] {
  border-color: var(--dsw-alias-state-business-primary);
}

html:not([data-input-modality='pointer']) .dsh-fonts-picker-control:has(.dsh-fonts-picker-trigger:focus-visible) {
  border-color: var(--dsw-alias-state-business-primary);
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -1px;
}

.dsh-fonts-picker-trigger {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 100%;
  padding: 0 10px 0 12px;
  border: none;
  border-radius: inherit;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}

.dsh-fonts-picker-trigger:focus,
.dsh-fonts-picker-trigger:focus-visible {
  outline: none;
}

@media (hover: hover) {
  .dsh-fonts-picker-trigger:hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.dsh-fonts-picker-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fonts-picker-label-placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.dsh-fonts-picker-extra {
  flex: none;
  padding: 0 5px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
  font-variant-numeric: tabular-nums;
}

.dsh-fonts-picker-clear-spacer {
  flex: none;
  width: 22px;
  height: 1px;
}

.dsh-fonts-picker-clear {
  position: absolute;
  right: 28px;
  top: 50%;
  transform: translateY(-50%);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-xs);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

.dsh-fonts-picker-clear:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -1px;
}

@media (hover: hover) {
  .dsh-fonts-picker-clear:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}

.dsh-fonts-picker-chevron {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  color: var(--dsw-alias-label-tertiary);
  transition: transform var(--ds-transition-duration-fast) var(--ds-ease-in-out);
}

.dsh-fonts-picker-trigger[aria-expanded='true'] .dsh-fonts-picker-chevron {
  transform: rotate(180deg);
}

/* Floating dropdown menu (matches DSH MenuSurface + Menu tokens). */
.dsh-fonts-popover {
  position: fixed;
  z-index: 1200;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  padding: 4px;
  border: 0;
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-menu-surface-fill, var(--dsw-alias-bg-overlay));
  backdrop-filter: var(--dsw-menu-backdrop-filter, none);
  --dsw-elevation-stroke-color: var(--dsw-alias-border-l1);
  box-shadow: var(--dsw-elevation-prominent);
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
}

.dsh-fonts-popover-header {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 2px 2px 4px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}

.dsh-fonts-search-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
}

.dsh-fonts-search-wrap:focus-within {
  border-color: var(--dsw-alias-state-business-primary);
}

.dsh-fonts-search-icon {
  flex: none;
  display: inline-flex;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-fonts-search-input {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-family: var(--dsw-font-family);
  font-size: 13px;
  line-height: 20px;
}

.dsh-fonts-search-input:focus-visible {
  outline: none;
}

.dsh-fonts-search-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

@media (pointer: coarse) {
  .dsh-fonts-search-input {
    font-size: 16px;
  }
}

.dsh-fonts-refresh-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

@media (hover: hover) {
  .dsh-fonts-refresh-btn:hover:not(:disabled) {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}

.dsh-fonts-refresh-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.dsh-fonts-popover-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px 2px;
  font-size: 11px;
  line-height: 15px;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-fonts-list {
  position: relative;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 2px 0;
}

.dsh-fonts-option {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 34px;
  padding: 0 8px;
  border: none;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
  box-sizing: border-box;
}

.dsh-fonts-option[data-active='true'] {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dsh-fonts-option-default {
  color: var(--dsw-alias-label-secondary);
}

.dsh-fonts-option-custom {
  color: var(--dsw-alias-state-business-primary);
}

.dsh-fonts-option-names {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: baseline;
  gap: 6px;
  overflow: hidden;
}

.dsh-fonts-option-primary {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fonts-option-secondary {
  flex: 0 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
  font-family: var(--dsw-font-family);
}

.dsh-fonts-option-check {
  flex: none;
  display: inline-flex;
  color: var(--dsw-alias-label-primary);
}

.dsh-fonts-status {
  padding: 12px 10px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
  text-align: center;
}
`;

export function buildClientStylesheet(): string {
  return `${buildFontSeparationCss()}\n${COMPONENT_CSS}`;
}

/**
 * Install the plugin stylesheet onto `document.head` and remove it automatically
 * when the plugin context disposes.
 */
export function installFontStyles(ctx: ClientContext): void {
  if (typeof document === "undefined") return;
  ctx.effect(() => {
    const style = document.createElement("style");
    style.setAttribute(STYLE_ATTR, "");
    style.textContent = buildClientStylesheet();
    document.head.append(style);
    return () => {
      style.remove();
    };
  }, "dsh-fonts: stylesheet");
}
