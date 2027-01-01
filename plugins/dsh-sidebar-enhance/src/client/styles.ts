/**
 * Stylesheet for `dsh-sidebar-enhance`, installed and cleaned up automatically
 * by DSH's `DocumentStyles` via `window.__ModuleLoader__.load({ meta })`.
 *
 * Uses only DSH theme tokens (`--dsw-*`, `--ds-*`) and sets the inherited
 * `--dsh-sidebar-*` CSS custom properties required by `sidebar.workspaces`.
 */

/** Attribute toggled on `document.documentElement` while a column resize drag is active. */
export const LAYOUT_RESIZING_ATTR = "data-dsh-layout-resizing";

/** Attribute toggled on the active `AppFrame` drag handle while preview-guide mode is dragging. */
export const LAYOUT_RESIZE_GUIDE_ATTR = "data-dsh-resize-guide";

export const SIDEBAR_ENHANCE_CSS = /* css */ `
.dse-root {
  --dsh-sidebar-inline-padding: 8px;
  --dsh-sidebar-row-padding: 12px;
  --dsh-sidebar-label-gap: 6px;
  --dsh-sidebar-paint-inset: 3px;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-secondary));
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  user-select: none;
  contain: layout style;
}

.dse-root.dse-collapsed {
  width: 56px;
}

[data-platform='darwin'] .dse-root {
  background: transparent;
}

.dse-root.dse-quiet-bars {
  --dsh-scrollbar-thumb: transparent;
  --dsh-scrollbar-thumb-hover: transparent;
  transition:
    --dsh-scrollbar-thumb 200ms linear 500ms,
    --dsh-scrollbar-thumb-hover 200ms linear 500ms;
}

.dse-root[data-sidebar-animating] {
  transition: width var(--ds-transition-duration-slow, 240ms) var(--ds-ease-in-out, ease);
}

.dse-darwin-strip {
  flex: none;
  height: 44px;
  box-sizing: border-box;
}

.dse-shell {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: row;
  overflow: hidden;
}

/* ---------------- L1 Fixed Activity Rail (56px) ---------------- */
.dse-rail {
  flex: 0 0 56px;
  width: 56px;
  min-width: 56px;
  height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: 10px 0 8px;
  gap: 4px;
  border-right: 0.5px solid var(--dsw-alias-border-l3);
  background: color-mix(in srgb, var(--dsw-alias-bg-base, transparent) 22%, transparent);
  contain: layout style;
}

.dse-rail.dse-rail-solo {
  border-right-color: transparent;
  background: transparent;
}

.dse-rail-top {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 40px;
}

.dse-rail-divider {
  flex: none;
  width: 24px;
  height: 1px;
  margin: 2px 0 4px;
  background: var(--dsw-alias-border-l3);
  opacity: 0.7;
}

.dse-rail-nav {
  flex: 1;
  min-height: 0;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  overflow-y: auto;
  overflow-x: hidden;
  scrollbar-width: none;
}

.dse-rail-nav::-webkit-scrollbar {
  display: none;
}

.dse-rail-item {
  position: relative;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.dse-rail-item::before {
  content: '';
  position: absolute;
  left: 0;
  top: 50%;
  width: 3px;
  height: 0;
  border-radius: 0 3px 3px 0;
  background: var(--dsw-alias-state-business-primary, #3b82f6);
  transform: translateY(-50%);
  opacity: 0;
  transition: height 150ms var(--ds-ease-in-out, ease), opacity 150ms var(--ds-ease-in-out, ease);
}

.dse-rail-item-active::before {
  height: 18px;
  opacity: 1;
}

.dse-rail-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  padding: 0;
  margin: 0;
  border: none;
  border-radius: var(--dsw-radius-md, 10px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  transition:
    background-color 140ms var(--ds-ease-in-out, ease),
    color 140ms var(--ds-ease-in-out, ease);
}

.dse-rail-item-active .dse-rail-btn,
.dse-rail-btn-open {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

@media (hover: hover) {
  .dse-rail-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}

.dse-rail-btn:focus-visible,
.dse-icon-btn:focus-visible,
.dse-new-session-btn:focus-visible,
.dse-leading-btn:focus-visible {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary, #3b82f6));
  outline-offset: -2px;
}

.dse-rail-brand {
  color: var(--dsw-alias-label-primary);
}

.dse-rail-mark,
.dse-rail-expand-icon,
.dse-rail-glyph {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.dse-rail-expand-icon {
  display: none;
}

@media (hover: hover) {
  .dse-rail-brand-collapsed:hover .dse-rail-mark {
    display: none;
  }
  .dse-rail-brand-collapsed:hover .dse-rail-expand-icon {
    display: inline-flex;
  }
}

.dse-rail-badge,
.dse-rail-toggle-badge {
  position: absolute;
  top: 3px;
  right: 3px;
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  font-size: 10px;
  line-height: 1;
}

.dse-rail-bottom {
  flex: none;
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding-top: 8px;
}

.dse-rail-bottom-sections,
.dse-rail-footer-actions,
.dse-rail-settings {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}

/* ---------------- L2 Contextual Menu Pane ---------------- */
.dse-pane {
  flex: 1 1 0;
  min-width: 0;
  height: 100%;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  padding: 6px var(--dsh-sidebar-inline-padding);
  overflow: hidden;
  contain: layout style;
  animation: dse-pane-in 160ms var(--ds-ease-in-out, ease);
}

.dse-pane[hidden] {
  display: none;
}

.dse-fading .dse-pane {
  opacity: 0;
  transition: opacity 150ms var(--ds-ease-in-out, ease);
}

@keyframes dse-pane-in {
  from { opacity: 0; }
}

.dse-pane-header {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 44px;
  padding: 4px 2px 4px 6px;
  box-sizing: border-box;
}

.dse-pane-title-wrap {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  overflow: hidden;
}

.dse-pane-title {
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  letter-spacing: 0.01em;
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dse-pane-header-actions {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 2px;
}

.dse-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

@media (hover: hover) {
  .dse-icon-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}

.dse-manage-btn {
  width: auto;
  padding-inline: 6px;
  font: inherit;
  font-size: 12px;
  -webkit-app-region: no-drag;
}

.dse-pane-workspaces {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.dse-pane-workspaces[hidden] {
  display: none;
}

.dse-new-session-row {
  flex: none;
  display: flex;
  align-items: center;
  gap: 6px;
  margin: 2px calc(var(--dsh-sidebar-paint-inset) + 1px) 6px;
}

.dse-new-session-btn {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 36px;
  padding: 6px 10px;
  margin: 0;
  box-sizing: border-box;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-button-elevated-fill, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  cursor: pointer;
  overflow: hidden;
}

@media (hover: hover) {
  .dse-new-session-btn:hover {
    background: var(--dsw-alias-button-floating-hover, var(--dsw-alias-interactive-bg-hover));
  }
}

.dse-new-session-main {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
}

.dse-new-session-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dse-new-session-shortcut {
  position: absolute;
  right: 10px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}

.dse-new-session-btn:focus-visible .dse-new-session-shortcut {
  opacity: 1;
}

@media (hover: hover) {
  .dse-new-session-btn:hover .dse-new-session-shortcut {
    opacity: 1;
  }
}

.dse-scroll-region {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  padding-top: 4px;
  box-sizing: border-box;
  container-type: size;
}

.dse-scroll-area {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.dse-workspaces-host {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.dse-scroll-fade {
  position: absolute;
  inset-inline: 0;
  bottom: 0;
  height: 24px;
  background: linear-gradient(to bottom, transparent, var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-secondary)));
  pointer-events: none;
}

[data-platform='darwin']:not([data-fullscreen]) .dse-scroll-fade {
  opacity: 0;
}

.dse-pane-extension {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 4px 2px 8px;
}

.dse-pane-empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px 12px;
  text-align: center;
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
}

/* ---------------- Leading Controls (shell.leading) ---------------- */
.dse-leading-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}

.dse-leading-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-sm, 8px);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

@media (hover: hover) {
  .dse-leading-btn:hover {
    background: var(--dsw-alias-interactive-bg-hover);
    color: var(--dsw-alias-label-primary);
  }
}

/* ---------------- Self-Contained Primitives ---------------- */
.dse-tooltip-wrap {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.dse-tooltip {
  position: fixed;
  z-index: 1200;
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 5px 9px;
  border-radius: var(--dsw-radius-sm, 8px);
  border: 0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l3));
  background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  white-space: nowrap;
  box-shadow: 0 6px 18px rgba(0, 0, 0, 0.18);
}

.dse-tooltip-right {
  transform: translateY(-50%);
}

.dse-tooltip-bottom {
  transform: translateX(-50%);
}

.dse-shortcuts {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  font-weight: 400;
}

.dse-kbd {
  font-family: inherit;
  font-size: 11px;
  line-height: 1;
}

.dse-popover-anchor {
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.dse-popover-menu {
  z-index: 1100;
  min-width: 220px;
  max-width: min(288px, calc(100vw - 24px));
  padding: 6px;
  border-radius: var(--dsw-radius-md, 12px);
  border: 0.5px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l3));
  background: var(--dsw-alias-bg-elevated, var(--dsw-alias-bg-base));
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dse-toast {
  position: fixed;
  left: 50%;
  bottom: 24px;
  transform: translateX(-50%);
  z-index: 1300;
  padding: 8px 14px;
  border-radius: var(--dsw-radius-md, 10px);
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary-inverted, var(--dsw-alias-bg-base));
  font-size: 13px;
  font-weight: 500;
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.22);
}

/* ---------------- Direct-DOM Layout Resize Isolation ---------------- */
html[${LAYOUT_RESIZING_ATTR}] {
  cursor: col-resize !important;
  user-select: none !important;
}

html[${LAYOUT_RESIZING_ATTR}] [data-dragging]:has(> [data-rightbar-col]) > :not([data-side]) {
  pointer-events: none !important;
}

html[${LAYOUT_RESIZING_ATTR}] [data-sidebar-animating],
html[${LAYOUT_RESIZING_ATTR}] [data-sidebar-right-panel],
html[${LAYOUT_RESIZING_ATTR}] [data-sidebar-right-panel] [data-dockkit-host='dock'],
html[${LAYOUT_RESIZING_ATTR}] [data-sidebar-right-panel] [data-dockkit-empty],
html[${LAYOUT_RESIZING_ATTR}] [data-sidebar-right-panel] [data-dockkit-divider] {
  transition: none !important;
}

[${LAYOUT_RESIZE_GUIDE_ATTR}] {
  will-change: transform;
  contain: layout style;
  z-index: 19 !important;
}

[${LAYOUT_RESIZE_GUIDE_ATTR}]::after {
  content: '';
  position: absolute;
  top: 0;
  bottom: 0;
  left: 3px;
  width: 2px;
  pointer-events: none;
  background: var(--dsw-alias-state-business-primary, #3b82f6);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--dsw-alias-state-business-primary, #3b82f6) 18%, transparent);
}

@media (prefers-reduced-motion: reduce) {
  .dse-root[data-sidebar-animating],
  .dse-pane,
  .dse-fading .dse-pane,
  .dse-rail-item::before,
  .dse-rail-btn {
    transition: none;
    animation: none;
  }
  .dse-root.dse-quiet-bars {
    transition-duration: 0s;
  }
}
`;
