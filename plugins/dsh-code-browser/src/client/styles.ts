/**
 * Cohesive VS Code-inspired theme-token stylesheet for `dsh-code-browser`.
 *
 * Uses DSH semantic CSS variables (`--dsw-alias-*`, `--dsw-specific-*`,
 * `--shiki-*`) exclusively for surfaces, borders, text, and syntax colors so
 * light and dark themes switch automatically without contrast regressions.
 */

export const CODE_BROWSER_CSS = /* css */ `
/* =================== Shared Micro Controls =================== */
.dcb-input {
  width: 100%;
  min-width: 0;
  height: 26px;
  padding: 0 8px;
  box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  border-radius: 6px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  outline: none;
}

.dcb-input:focus {
  border-color: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-mini-btn,
.dcb-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

.dcb-icon-btn {
  width: 26px;
  height: 26px;
}

.dcb-mini-btn:hover:not(:disabled),
.dcb-icon-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent));
  color: var(--dsw-alias-label-primary);
}

.dcb-mini-btn.active,
.dcb-icon-btn.active {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 15%, transparent);
  color: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-mini-btn:disabled,
.dcb-icon-btn:disabled {
  opacity: 0.38;
  cursor: default;
}

.dcb-text-btn {
  height: 22px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  border-radius: 5px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 11px;
  cursor: pointer;
}

.dcb-text-btn:hover {
  background: var(--dsw-alias-bg-layer-2);
}

.dcb-badge-count {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 15px;
  padding: 0 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 10%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
  font-weight: 600;
  line-height: 1;
}

.dcb-pill-ext {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 16%, transparent);
  color: var(--dsw-alias-state-warn-primary, #f59e0b);
  font-size: 10px;
  font-weight: 500;
  line-height: 14px;
}

.dcb-file-icon,
.dcb-folder-img,
.dcb-folder-svg {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.dcb-folder-svg {
  color: var(--dsw-alias-label-secondary);
}

/* Symbol kind micro badges */
.dcb-sym-badge {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 15px;
  height: 15px;
  border-radius: 3px;
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 10px;
  font-weight: 700;
  line-height: 1;
}

.dcb-sym-type {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 18%, transparent);
  color: var(--dsw-alias-state-warn-primary, #f59e0b);
}

.dcb-sym-fn {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 18%, transparent);
  color: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-sym-const {
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #10b981) 18%, transparent);
  color: var(--dsw-alias-state-success-primary, #10b981);
}

.dcb-sym-mod {
  background: color-mix(in srgb, var(--dsw-alias-label-secondary) 16%, transparent);
  color: var(--dsw-alias-label-primary);
}

.dcb-sym-prop,
.dcb-sym-var {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 11%, transparent);
  color: var(--dsw-alias-label-secondary);
}

/* =================== L2 Explorer Sidebar =================== */
.dcb-sidebar {
  flex: 1 1 auto;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  gap: 6px;
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  user-select: none;
  overflow: hidden;
}

.dcb-ws-picker {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 0 2px;
}

.dcb-ws-trigger {
  width: 100%;
  height: 30px;
  padding: 0 8px;
  box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  border-radius: 7px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  gap: 7px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.dcb-ws-trigger:hover {
  background: var(--dsw-alias-bg-layer-1);
  border-color: var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
}

.dcb-ws-trigger.open {
  border-color: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-ws-trigger-icon {
  flex: none;
  color: var(--dsw-alias-label-secondary);
}

.dcb-ws-trigger-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcb-ws-trigger-chevron {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  transition: transform 140ms ease;
}

.dcb-ws-trigger.open .dcb-ws-trigger-chevron {
  transform: rotate(180deg);
}

.dcb-ws-menu {
  position: fixed;
  z-index: 1250;
  max-width: min(320px, calc(100vw - 16px));
  padding: 4px;
  box-sizing: border-box;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.22);
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dcb-ws-menu-list {
  max-height: 240px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.dcb-ws-option {
  width: 100%;
  padding: 6px 8px;
  box-sizing: border-box;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  gap: 8px;
  font: inherit;
  font-size: 12.5px;
  text-align: left;
  cursor: pointer;
}

.dcb-ws-option:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent));
}

.dcb-ws-option.selected {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 11%, transparent);
}

.dcb-ws-option-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.dcb-ws-option-title {
  font-size: 12.5px;
  font-weight: 500;
  line-height: 1.3;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcb-ws-option-path {
  font-size: 11px;
  line-height: 1.25;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcb-ws-option-check {
  flex: none;
  width: 14px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-ws-menu-sep {
  height: 1px;
  margin: 3px 4px;
  background: var(--dsw-alias-border-l1);
}

.dcb-ws-option-action {
  padding: 6px 8px;
}

.dcb-ws-action-icon {
  flex: none;
  color: var(--dsw-alias-label-secondary);
}

.dcb-ws-custom-form {
  display: flex;
}

.dcb-mode-tabs {
  flex: none;
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 2px;
  padding: 2px;
  border-radius: 7px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 5%, transparent);
}

.dcb-mode-tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 24px;
  padding: 0 6px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;
}

.dcb-mode-tab.active {
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

.dcb-explorer-split {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.dcb-tree-toolbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 0 2px 6px;
}

.dcb-filter-input {
  flex: 1 1 auto;
}

.dcb-tree-scroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding-bottom: 6px;
}

.dcb-tree-row {
  width: 100%;
  height: 24px;
  padding-right: 8px;
  box-sizing: border-box;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  gap: 5px;
  text-align: left;
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}

.dcb-tree-row:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent));
}

.dcb-tree-row.active {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 15%, transparent);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.dcb-tree-row.dcb-tree-ignored {
  color: var(--dsw-alias-label-secondary);
}

.dcb-tree-row.dcb-tree-ignored .dcb-tree-label {
  color: var(--dsw-alias-label-secondary);
  opacity: 0.62;
}

.dcb-tree-row.dcb-tree-ignored .dcb-tree-icon,
.dcb-tree-row.dcb-tree-ignored .dcb-tree-chevron {
  opacity: 0.55;
}

.dcb-tree-chevron {
  width: 14px;
  height: 14px;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
}

.dcb-tree-icon {
  flex: none;
  display: inline-flex;
  align-items: center;
}

.dcb-tree-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcb-tree-note {
  padding: 4px 10px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
}

.dcb-tree-error {
  color: var(--dsw-alias-state-error-primary, #ef4444);
}

.dcb-sidebar-empty {
  padding: 20px 10px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.5;
}

/* Outline accordion inside L2 Explorer */
.dcb-outline-section {
  flex: none;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--dsw-alias-border-l1);
  max-height: 38%;
}

.dcb-section-bar {
  flex: none;
  height: 26px;
  padding: 0 6px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  cursor: pointer;
}

.dcb-section-bar:hover {
  color: var(--dsw-alias-label-primary);
}

.dcb-section-bar-left {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.dcb-outline-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding-bottom: 4px;
}

.dcb-outline-row {
  width: 100%;
  height: 22px;
  padding-right: 8px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  gap: 6px;
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.dcb-outline-row:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent));
}

.dcb-outline-row.active {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 12%, transparent);
}

.dcb-outline-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcb-outline-line {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 10.5px;
}

/* Search & Symbols sidebar modes */
.dcb-search-pane {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dcb-search-controls {
  flex: none;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 0 2px;
}

.dcb-search-results {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dcb-search-group {
  display: flex;
  flex-direction: column;
  margin-bottom: 4px;
}

.dcb-search-file-row {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 3px 6px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.dcb-search-file-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcb-search-hit-row {
  width: 100%;
  padding: 3px 8px 3px 20px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  display: flex;
  align-items: baseline;
  gap: 6px;
  text-align: left;
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11.5px;
  cursor: pointer;
}

.dcb-search-hit-row:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent));
  color: var(--dsw-alias-label-primary);
}

.dcb-search-lineno {
  flex: none;
  min-width: 28px;
  color: var(--dsw-alias-label-secondary);
  text-align: right;
  opacity: 0.75;
}

.dcb-search-preview {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcb-ws-sym-row {
  width: 100%;
  padding: 5px 8px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: flex-start;
  gap: 7px;
  text-align: left;
  cursor: pointer;
}

.dcb-ws-sym-row:hover {
  background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent));
}

.dcb-ws-sym-text {
  flex: 1 1 auto;
  min-width: 0;
}

.dcb-ws-sym-name {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcb-ws-sym-container {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 400;
}

.dcb-ws-sym-path {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* =================== Main VS Code-like IDE Panel =================== */
.dcb-ide {
  position: relative;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  overflow: hidden;
}

/* Tab Bar */
.dcb-tabbar {
  flex: none;
  overflow-x: auto;
  scrollbar-width: thin;
  height: 36px;
  display: flex;
  align-items: stretch;
  background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1));
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  user-select: none;
}

.dcb-tabbar-nav {
  flex: none;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 0 6px;
  border-right: 1px solid var(--dsw-alias-border-l1);
}

.dcb-tabs-strip {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  align-items: stretch;
  overflow-x: auto;
  scrollbar-width: none;
}

.dcb-tabs-strip::-webkit-scrollbar {
  display: none;
}

.dcb-tab {
  position: relative;
  flex: none;
  max-width: 220px;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 8px 0 10px;
  border-right: 1px solid var(--dsw-alias-border-l1);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  cursor: pointer;
}

.dcb-tab:hover {
  background: color-mix(in srgb, var(--dsw-alias-bg-base) 55%, transparent);
  color: var(--dsw-alias-label-primary);
}

.dcb-tab.active {
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}

.dcb-tab.active::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  height: 2px;
  background: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-tab.preview .dcb-tab-label {
  font-style: italic;
}

.dcb-tab-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcb-tab-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  opacity: 0;
  cursor: pointer;
}

.dcb-tab:hover .dcb-tab-close,
.dcb-tab.active .dcb-tab-close {
  opacity: 0.75;
}

.dcb-tab-close:hover {
  opacity: 1 !important;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 10%, transparent);
  color: var(--dsw-alias-label-primary);
}

.dcb-tabbar-actions {
  flex: none;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 0 8px;
  border-left: 1px solid var(--dsw-alias-border-l1);
}

.dcb-md-mode-group {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  margin-right: 4px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
  gap: 1px;
}

.dcb-md-mode-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

.dcb-md-mode-btn:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
  color: var(--dsw-alias-label-primary);
}

.dcb-md-mode-btn.active {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 15%, transparent);
  color: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-readonly-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 7px;
  margin-right: 4px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-secondary) 12%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 500;
}

/* Breadcrumbs */
.dcb-breadcrumbs {
  flex: none;
  height: 24px;
  padding: 0 12px;
  display: flex;
  align-items: center;
  gap: 3px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
  font-size: 11.5px;
  overflow-x: auto;
  scrollbar-width: none;
  user-select: none;
}

.dcb-breadcrumbs::-webkit-scrollbar {
  display: none;
}

.dcb-crumb {
  flex: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}

.dcb-crumb-sep {
  color: var(--dsw-alias-label-secondary);
  opacity: 0.55;
}

.dcb-crumb-dir {
  color: var(--dsw-alias-label-secondary);
}

.dcb-crumb-file {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.dcb-crumb-sym-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 5px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  cursor: pointer;
}

.dcb-crumb-sym-btn:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
}

/* Editor Stage */
.dcb-editor-stage {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
}

/* Welcome Empty State */
.dcb-welcome {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 32px;
  text-align: center;
}

.dcb-welcome-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.dcb-welcome-sub {
  margin: 0;
  max-width: 440px;
  font-size: 13px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
}

.dcb-welcome-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 8px;
  margin-top: 4px;
}

.dcb-primary-btn,
.dcb-secondary-btn {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding: 0 12px;
  border-radius: 7px;
  font: inherit;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
}

.dcb-primary-btn {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 50%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 14%, transparent);
  color: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-primary-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 22%, transparent);
}

.dcb-secondary-btn {
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
}

.dcb-secondary-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}

.dcb-primary-btn:disabled,
.dcb-secondary-btn:disabled {
  opacity: 0.45;
  cursor: default;
}

.dcb-welcome-shortcuts {
  margin-top: 12px;
  display: grid;
  grid-template-columns: repeat(2, minmax(180px, 1fr));
  gap: 8px 24px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.dcb-shortcut-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.dcb-kbd {
  display: inline-flex;
  align-items: center;
  padding: 2px 6px;
  border-radius: 4px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 10.5px;
  line-height: 1.2;
}

.dcb-stage-message {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}

.dcb-stage-error {
  color: var(--dsw-alias-state-error-primary, #ef4444);
}

.dcb-stage-meta {
  font-size: 12px;
  opacity: 0.78;
}

/* Image Preview */
.dcb-image-preview {
  flex: 1 1 auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 24px;
  overflow: auto;
}

/* Markdown Preview & Split View */
.dcb-md-split {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.dcb-md-split-pane {
  flex: 1 1 50%;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.dcb-md-split-source {
  border-right: 1px solid var(--dsw-alias-border-l1);
}

.dcb-md-preview {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  padding: 28px 36px 72px;
  box-sizing: border-box;
  user-select: text;
}

.dcb-md-preview-compact {
  padding: 20px 24px 56px;
}

.dcb-md-preview-doc {
  width: 100%;
  max-width: 840px;
  margin: 0 auto;
}

.dcb-md-preview-doc > :first-child {
  margin-top: 0;
}

.dcb-md-preview-doc h1:first-child,
.dcb-md-preview-doc h2:first-child,
.dcb-md-preview-doc h3:first-child {
  margin-top: 0;
}

.dcb-md-frontmatter {
  margin: 0 0 20px;
  padding: 10px 14px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 4px 16px;
  font-size: 12px;
  line-height: 1.5;
}

.dcb-md-fm-row {
  display: contents;
}

.dcb-md-fm-key {
  font-family: var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  color: var(--dsw-alias-label-secondary);
  font-weight: 500;
}

.dcb-md-fm-val {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  word-break: break-word;
}

.dcb-image-el {
  max-width: 90%;
  max-height: 75%;
  object-fit: contain;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
}

.dcb-image-meta {
  display: flex;
  gap: 14px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

/* =================== Virtualized Code Viewport =================== */
.dcb-viewport-wrap {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.dcb-code-scroll {
  container-type: inline-size;
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  outline: none;
  font-family: var(--dsw-font-code, var(--dsw-font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace));
  font-size: var(--dsw-font-size-code, 13px);
  line-height: 21px;
  tab-size: 2;
  background: var(--dsw-alias-bg-base);
}

.dcb-code-canvas {
  min-width: 100%;
  width: max-content;
  padding: 8px 0 40px;
}

.dcb-wrap .dcb-code-canvas {
  width: 100%;
}

.dcb-code-row {
  display: flex;
  align-items: flex-start;
  box-sizing: border-box;
  padding-right: 24px;
}

.dcb-code-row-active {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 4.5%, transparent);
}

.dcb-gutter {
  position: sticky;
  left: 0;
  flex: none;
  padding: 0 14px 0 8px;
  box-sizing: border-box;
  text-align: right;
  color: var(--dsw-alias-label-secondary);
  opacity: 0.55;
  background: var(--dsw-alias-bg-base);
  user-select: none;
  z-index: 1;
}

.dcb-code-row-active .dcb-gutter {
  color: var(--dsw-alias-label-primary);
  opacity: 0.92;
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 4.5%, var(--dsw-alias-bg-base));
}

.dcb-comment-line {
  border: 0;
  font: inherit;
  cursor: pointer;
  opacity: 1;
  color: var(--dsw-alias-brand-primary);
}

.dcb-comment-line:hover,
.dcb-comment-selected,
.dcb-comment-selected .dcb-gutter {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 14%, var(--dsw-alias-bg-base));
}

.dcb-comment-hint {
  flex: none;
  padding: 8px 12px;
  font-size: 12px;
  border-top: 1px solid var(--dsw-alias-border-l1);
}

.dcb-inline-comment {
  position: sticky;
  left: 0;
  width: 100cqi;
  box-sizing: border-box;
  padding: 10px;
  font: var(--dsw-font-xs-13);
  font-family: Inter, var(--dsw-font-family);
  white-space: normal;
}

.dcb-inline-comment form {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 12px;
  border: .5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
}

.dcb-comment-title {
  color: var(--dsw-alias-label-secondary);
  margin-bottom: 12px;
  overflow-wrap: anywhere;
}

.dcb-inline-comment textarea {
  box-sizing: border-box;
  width: 100%;
  height: 88px;
  min-height: 88px;
  max-height: 48vh;
  resize: vertical;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  outline: none;
}

.dcb-inline-comment textarea::placeholder {
  color: var(--dsw-alias-label-dimmed);
}

.dcb-inline-comment form:focus-within {
  border-color: var(--dsw-alias-border-l4);
}

.dcb-comment-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: .5px solid var(--dsw-alias-border-l2);
}

.dcb-comment-actions button:first-child { margin-inline-end: auto; }

.dcb-code-text {
  flex: 1 1 auto;
  min-width: 0;
  white-space: pre;
  color: var(--dsw-alias-label-primary);
}

.dcb-wrap .dcb-code-text {
  white-space: pre-wrap;
  word-break: break-word;
}

.dcb-hl-read {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 18%, transparent);
  border-radius: 2px;
}

.dcb-hl-write {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 24%, transparent);
  border-radius: 2px;
}

.dcb-find-match {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 30%, transparent);
  border-radius: 2px;
}

.dcb-find-current {
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #f59e0b) 62%, transparent);
  outline: 1px solid var(--dsw-alias-state-warn-primary, #f59e0b);
  border-radius: 2px;
}

.dcb-lsp-link {
  text-decoration: underline;
  text-underline-offset: 2px;
  color: var(--dsw-alias-brand-primary, #3b82f6) !important;
  cursor: pointer;
}

.dcb-cmd-mode .dcb-code-text {
  cursor: pointer;
}

/* Floating Find-in-File bar */
.dcb-find-bar {
  position: absolute;
  top: 8px;
  right: 18px;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 5px 7px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.22);
}

.dcb-find-input {
  width: 190px;
  height: 24px;
  padding: 0 7px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  border-radius: 5px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  outline: none;
}

.dcb-find-input:focus {
  border-color: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-find-toggle,
.dcb-find-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 24px;
  height: 24px;
  padding: 0 5px;
  border: 1px solid transparent;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 11px;
  cursor: pointer;
}

.dcb-find-toggle:hover,
.dcb-find-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  color: var(--dsw-alias-label-primary);
}

.dcb-find-toggle.active {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 55%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 15%, transparent);
  color: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-find-btn:disabled {
  opacity: 0.35;
  cursor: default;
}

.dcb-find-count {
  min-width: 48px;
  text-align: center;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}

/* =================== LSP Hover Card =================== */
.dcb-hover-card {
  position: fixed;
  z-index: 1200;
  min-width: 180px;
  max-height: min(360px, 48vh);
  display: flex;
  flex-direction: column;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.22);
  font-size: 12.5px;
  line-height: 1.5;
  overflow: hidden;
  user-select: text;
}

.dcb-hover-body {
  padding: 8px 10px;
  overflow-y: auto;
  overscroll-behavior: contain;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dcb-hover-loading {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.dcb-hover-code {
  margin: 0;
  padding: 0;
  border: none;
  background: transparent;
  font-family: var(--dsw-font-code, var(--dsw-font-mono, ui-monospace, monospace));
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  word-break: break-word;
}

.dcb-hover-code code,
.dcb-hover-code-line {
  white-space: inherit;
}

.dcb-hover-para {
  margin: 0;
  white-space: pre-wrap;
  word-break: break-word;
  color: var(--dsw-alias-label-primary);
}

.dcb-hover-heading {
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  line-height: 1.4;
}

.dcb-hover-h1 { font-size: 13.5px; }
.dcb-hover-h2 { font-size: 13px; }
.dcb-hover-h3 { font-size: 12.5px; }

.dcb-hover-quote {
  margin: 0;
  padding-left: 8px;
  border-left: 2px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  color: var(--dsw-alias-label-secondary);
}

.dcb-hover-list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dcb-hover-jsdoc {
  display: block;
  line-height: 1.5;
  word-break: break-word;
}

.dcb-hover-jsdoc-tag {
  font-style: italic;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  margin-right: 5px;
}

.dcb-hover-jsdoc-deprecated .dcb-hover-jsdoc-tag {
  color: var(--dsw-alias-state-warn-primary, #f59e0b);
}

.dcb-hover-jsdoc-name {
  font-family: var(--dsw-font-code, var(--dsw-font-mono, ui-monospace, monospace));
  font-size: 11.5px;
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
  margin-right: 5px;
}

.dcb-hover-jsdoc-sep {
  color: var(--dsw-alias-label-secondary);
  margin-right: 5px;
}

.dcb-hover-jsdoc-desc {
  color: var(--dsw-alias-label-primary);
}

.dcb-hover-inline-code {
  padding: 0 3px;
  border-radius: 3px;
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 11.5px;
}

.dcb-hover-link,
.dcb-hover-file-link {
  color: var(--dsw-alias-brand-primary, #3b82f6);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.dcb-hover-file-link {
  border: none;
  padding: 0;
  background: transparent;
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 11.5px;
  cursor: pointer;
}

.dcb-hover-hr {
  border: none;
  border-top: 1px solid var(--dsw-alias-border-l1);
  margin: 2px 0;
}

.dcb-hover-footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  padding: 4px 8px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: transparent;
  font-size: 11px;
}

.dcb-hover-action {
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-weight: 500;
  padding: 2px 6px;
  border-radius: 4px;
  cursor: pointer;
}

.dcb-hover-action:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  color: var(--dsw-alias-label-primary);
}

/* Right-click Context Menu */
.dcb-context-menu {
  position: fixed;
  z-index: 1200;
  min-width: 205px;
  padding: 5px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  box-shadow: 0 12px 30px rgba(0, 0, 0, 0.28);
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.dcb-ctx-item {
  width: 100%;
  height: 28px;
  padding: 0 9px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.dcb-ctx-item:hover {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 15%, transparent);
}

.dcb-ctx-kbd {
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 10.5px;
}

.dcb-ctx-sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--dsw-alias-border-l1);
}

/* =================== Bottom Drawer =================== */
.dcb-drawer {
  flex: none;
  height: 220px;
  min-height: 120px;
  max-height: 45%;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  background: var(--dsw-alias-bg-layer-1);
}

.dcb-drawer-header {
  flex: none;
  height: 32px;
  padding: 0 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}

.dcb-drawer-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
}

.dcb-drawer-tab {
  position: relative;
  height: 32px;
  padding: 0 8px;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.dcb-drawer-tab.active {
  color: var(--dsw-alias-label-primary);
}

.dcb-drawer-tab.active::after {
  content: '';
  position: absolute;
  left: 6px;
  right: 6px;
  bottom: 0;
  height: 2px;
  background: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-drawer-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.dcb-drawer-subtitle {
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 11px;
}

.dcb-drawer-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 6px 8px;
}

.dcb-drawer-empty {
  padding: 20px 12px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.dcb-ref-list {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.dcb-ref-group {
  margin-bottom: 6px;
}

.dcb-ref-file-header {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px;
  font-size: 12px;
}

.dcb-ref-file-name {
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.dcb-ref-file-path {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcb-ref-row {
  width: 100%;
  padding: 3px 8px 3px 22px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  gap: 8px;
  text-align: left;
  font-size: 12px;
  cursor: pointer;
}

.dcb-ref-row:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 7%, transparent);
}

.dcb-ref-lineno {
  flex: none;
  min-width: 44px;
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}

.dcb-ref-preview {
  flex: 1 1 auto;
  min-width: 0;
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dcb-sym-row-name {
  font-weight: 500;
}

.dcb-sym-row-container {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}

/* LSP Server List */
.dcb-lsp-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dcb-lsp-row {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 7px 10px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
}

.dcb-lsp-main {
  flex: 1 1 auto;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.dcb-lsp-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.dcb-lsp-label {
  font-weight: 600;
}

.dcb-lsp-cmd {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-1);
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}

.dcb-lsp-state {
  font-size: 11px;
  font-weight: 500;
}

.dcb-lsp-state-ready { color: var(--dsw-alias-state-success-primary, #10b981); }
.dcb-lsp-state-starting { color: var(--dsw-alias-state-warn-primary, #f59e0b); }
.dcb-lsp-state-error { color: var(--dsw-alias-state-error-primary, #ef4444); }
.dcb-lsp-state-available { color: var(--dsw-alias-brand-primary, #3b82f6); }
.dcb-lsp-state-unavailable { color: var(--dsw-alias-label-secondary); }

.dcb-lsp-meta {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}

.dcb-lsp-exts {
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
}

.dcb-lsp-error {
  font-size: 11.5px;
  color: var(--dsw-alias-state-error-primary, #ef4444);
}

.dcb-lsp-stderr {
  margin: 4px 0 0;
  padding: 6px;
  max-height: 90px;
  overflow: auto;
  border-radius: 4px;
  background: var(--dsw-alias-bg-layer-1);
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary);
}

.dcb-lsp-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  margin-top: 5px;
}

.dcb-statusbar .dcb-lsp-dot {
  margin-top: 0;
}

.dcb-lsp-dot-ready { background: var(--dsw-alias-state-success-primary, #10b981); }
.dcb-lsp-dot-starting { background: var(--dsw-alias-state-warn-primary, #f59e0b); }
.dcb-lsp-dot-error { background: var(--dsw-alias-state-error-primary, #ef4444); }
.dcb-lsp-dot-available { background: var(--dsw-alias-brand-primary, #3b82f6); }
.dcb-lsp-dot-unavailable { background: var(--dsw-alias-state-idle-primary, #9ca3af); }

/* =================== Status Bar =================== */
.dcb-statusbar {
  flex: none;
  overflow-x: auto;
  scrollbar-width: thin;
  height: 24px;
  padding: 0 10px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-specific-sidebar-fill, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  user-select: none;
}

.dcb-status-left,
.dcb-status-right {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  white-space: nowrap;
}

.dcb-status-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}

.dcb-status-ws {
  font-weight: 600;
  color: var(--dsw-alias-label-primary);
}

.dcb-status-lang {
  text-transform: lowercase;
}

.dcb-status-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 5px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
}

.dcb-status-btn:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary) 8%, transparent);
  color: var(--dsw-alias-label-primary);
}

/* =================== Quick Picker Modal =================== */
.dcb-picker-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1250;
  background: rgba(0, 0, 0, 0.28);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: min(14vh, 100px);
}

.dcb-picker-dialog {
  width: min(620px, calc(100vw - 32px));
  max-height: min(460px, 68vh);
  display: flex;
  flex-direction: column;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.34);
  overflow: hidden;
}

.dcb-picker-input-row {
  flex: none;
  padding: 8px 10px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}

.dcb-picker-input {
  width: 100%;
  height: 30px;
  padding: 0 8px;
  box-sizing: border-box;
  border: 1px solid var(--dsw-alias-border-l2, var(--dsw-alias-border-l1));
  border-radius: 6px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  outline: none;
}

.dcb-picker-input:focus {
  border-color: var(--dsw-alias-brand-primary, #3b82f6);
}

.dcb-picker-list {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 5px;
  display: flex;
  flex-direction: column;
  gap: 1px;
}

.dcb-picker-item {
  width: 100%;
  padding: 6px 9px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  display: flex;
  align-items: center;
  gap: 8px;
  text-align: left;
  font: inherit;
  font-size: 12.5px;
  cursor: pointer;
}

.dcb-picker-item.active,
.dcb-picker-item:hover {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #3b82f6) 16%, transparent);
}

.dcb-picker-primary {
  font-weight: 500;
  white-space: nowrap;
}

.dcb-picker-container {
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  white-space: nowrap;
}

.dcb-picker-secondary {
  flex: 1 1 auto;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: right;
}

.dcb-picker-lineno {
  margin-left: auto;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-font-mono, ui-monospace, monospace);
  font-size: 11px;
}

.dcb-picker-empty {
  padding: 18px 10px;
  text-align: center;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

/* Toast */
.dcb-toast {
  position: absolute;
  left: 50%;
  bottom: 36px;
  transform: translateX(-50%);
  z-index: 1300;
  padding: 6px 12px;
  border-radius: 7px;
  background: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-bg-base);
  font-size: 12px;
  font-weight: 500;
  box-shadow: 0 8px 20px rgba(0, 0, 0, 0.24);
  pointer-events: none;
}
`;
