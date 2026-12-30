/**
 * Scoped stylesheet for `dsh-file-picker`, delivered via DSH's client module
 * `meta().stylesheets` contract and styled strictly with `--dsw-*` tokens to
 * match DSH's native Miller-column DirectoryBrowser.
 */

export const FILE_PICKER_CSS = `
.dsh-fp-dialog.dsh-fp-dialog {
  width: min(740px, calc(100vw - 32px));
  height: min(540px, calc(100dvh - 32px));
  padding: 0;
  gap: 0;
  --dsh-scrollbar-thumb: var(--dsw-alias-scrollbar-bg-l2);
  --dsh-scrollbar-thumb-hover: var(--dsw-alias-scrollbar-hover-l2);
}

.dsh-fp-scope {
  display: contents;
}

.dsh-fp-header {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex: none;
  padding: 16px 16px 10px 24px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
}

.dsh-fp-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 28px;
}

.dsh-fp-title {
  margin: 0;
  font-size: 16px;
  line-height: 24px;
  font-weight: 510;
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-shortcuts {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
}

.dsh-fp-shortcut-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  font-size: 12px;
  line-height: 18px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

.dsh-fp-shortcut-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-shortcut-btn[data-active='true'] {
  background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover));
  border-color: var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-shortcut-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.dsh-fp-nav-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.dsh-fp-crumb-bar {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 1 1 0;
  min-width: 0;
  box-sizing: border-box;
  min-height: 26px;
  margin-left: -9px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-sm);
}

.dsh-fp-crumb-bar:has(.dsh-fp-edit-zone:focus-visible),
.dsh-fp-crumb-bar:has(.dsh-fp-path-input) {
  border-color: var(--dsw-alias-border-l2);
}

@media (hover: hover) {
  .dsh-fp-crumb-bar:has(.dsh-fp-edit-zone:enabled:hover) {
    border-color: var(--dsw-alias-border-l2);
  }
}

.dsh-fp-crumb-trail {
  display: flex;
  align-items: center;
  gap: 4px;
  flex: 0 1 auto;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.dsh-fp-crumb-seat {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  min-width: 0;
}

.dsh-fp-crumb {
  border: none;
  background: transparent;
  padding: 0;
  max-width: 150px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

.dsh-fp-crumb:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-crumb:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}

.dsh-fp-crumb-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-fp-edit-zone {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex: 1 0 32px;
  min-width: 32px;
  height: 22px;
  padding: 0;
  border: none;
  background: transparent;
  cursor: text;
  outline: none;
}

.dsh-fp-edit-glyph {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-fp-edit-zone:enabled:hover .dsh-fp-edit-glyph,
.dsh-fp-edit-zone:focus-visible .dsh-fp-edit-glyph {
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-path-input {
  box-sizing: border-box;
  flex: 1 1 0;
  min-width: 0;
  height: 22px;
  padding: 0;
  border: none;
  outline: none;
  background: transparent;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-filter-box {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex: 0 0 180px;
  height: 26px;
  padding: 0 8px;
  box-sizing: border-box;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-fp-filter-box:focus-within {
  border-color: var(--dsw-alias-border-l2);
}

.dsh-fp-filter-input {
  flex: 1 1 0;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  padding: 0;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-filter-input::placeholder {
  color: var(--dsw-alias-label-caption);
}

.dsh-fp-filter-clear {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-xs, 4px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

.dsh-fp-filter-clear:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-content {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  min-height: 0;
  position: relative;
  padding: 14px 16px 14px 24px;
}

.dsh-fp-miller-row {
  display: flex;
  align-items: stretch;
  flex: 1 1 0;
  min-height: 0;
  gap: 12px;
  overflow-x: auto;
  scrollbar-width: none;
}

.dsh-fp-column {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 0;
  min-width: 260px;
  overflow-y: auto;
  padding-right: 8px;
}

.dsh-fp-divider {
  flex: none;
  width: 0.5px;
  background: var(--dsw-alias-border-l3);
}

.dsh-fp-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 1 1 0;
  padding: 20px 8px;
  font-size: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-fp-row-seat {
  display: flex;
  align-items: center;
  flex: none;
  border-radius: var(--dsw-radius-sm);
  min-width: 0;
}

.dsh-fp-row-seat[data-active='true'] {
  background: var(--dsw-alias-interactive-bg-active, var(--dsw-alias-interactive-bg-hover));
}

.dsh-fp-row-seat[data-selected='true'] {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 12%, transparent);
}

@media (hover: hover) {
  .dsh-fp-row-seat:not([data-disabled='true']):not([data-selected='true']):not([data-active='true']):hover {
    background: var(--dsw-alias-interactive-bg-hover);
  }
}

.dsh-fp-row {
  flex: 1 1 0;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 4px 6px;
  border: none;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  text-align: left;
  cursor: pointer;
}

.dsh-fp-row:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.dsh-fp-row:focus-visible {
  outline: var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: -2px;
}

.dsh-fp-row-icon {
  flex: none;
  color: var(--dsw-alias-label-secondary);
}

.dsh-fp-row-icon-active {
  flex: none;
  color: var(--dsw-alias-button-info-fill, var(--dsw-alias-state-business-primary));
}

.dsh-fp-row-name {
  flex: 1 1 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-row-meta {
  flex: none;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  font-variant-numeric: tabular-nums;
}

.dsh-fp-row-check {
  flex: none;
  color: var(--dsw-alias-state-business-primary);
}

.dsh-fp-row-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-fp-folder-pick {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  margin-right: 3px;
  padding: 0;
  border: 0.5px solid transparent;
  border-radius: var(--dsw-radius-xs, 4px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  opacity: 0;
  cursor: pointer;
}

.dsh-fp-row-seat:hover .dsh-fp-folder-pick,
.dsh-fp-row-seat:focus-within .dsh-fp-folder-pick,
.dsh-fp-folder-pick[aria-pressed='true'] {
  opacity: 1;
}

.dsh-fp-folder-pick:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l3);
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-folder-pick[aria-pressed='true'] {
  color: var(--dsw-alias-state-business-primary);
  border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 40%, transparent);
}

.dsh-fp-status,
.dsh-fp-error {
  padding: 4px;
  padding-right: 120px;
  font-size: 12px;
  line-height: 18px;
}

.dsh-fp-status {
  color: var(--dsw-alias-label-secondary);
}

.dsh-fp-error {
  color: var(--dsw-alias-state-error-primary);
}

.dsh-fp-loading-float {
  position: absolute;
  right: 16px;
  bottom: 8px;
  padding: 2px 8px;
  background: var(--dsw-alias-bg-layer-2);
}

.dsh-fp-tray {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding: 8px 24px;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 45%, transparent);
}

.dsh-fp-tray-chips {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 0;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;
}

.dsh-fp-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  max-width: 200px;
  height: 24px;
  padding: 0 6px 0 7px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-chip-name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-fp-chip-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 16px;
  height: 16px;
  padding: 0;
  border: none;
  border-radius: var(--dsw-radius-xs, 4px);
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}

.dsh-fp-chip-remove:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-tray-clear {
  flex: none;
  border: none;
  background: transparent;
  padding: 2px 4px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

.dsh-fp-tray-clear:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex: none;
  padding: 14px 24px;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
}

.dsh-fp-show-hidden {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  padding: 0;
  font-size: 13px;
  line-height: 20px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  white-space: nowrap;
}

.dsh-fp-show-hidden:hover:not(:disabled),
.dsh-fp-show-hidden[aria-pressed='true'] {
  color: var(--dsw-alias-label-primary);
}

.dsh-fp-show-hidden:disabled {
  color: var(--dsw-alias-label-caption);
  cursor: default;
}

.dsh-fp-hint {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-fp-footer-gap {
  flex: 1 1 0;
}

.dsh-fp-footer-action {
  min-width: 72px;
}
`.trim();
