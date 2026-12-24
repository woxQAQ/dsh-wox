/**
 * Token-driven stylesheet for `dsh-diff-fast`.
 *
 * Uses flat Flexbox rows and precomputed scroll widths (zero nested CSS Grid
 * and zero `minmax(max-content, 100%)` layout bottlenecks), inheriting all
 * colors and typography from DSH's `--dsw-*` and `--shiki-*` design tokens.
 */

export const DIFF_FAST_CSS = /* css */ `
.df-root {
  --df-empty-fill: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 45%, transparent);
  --df-bg: var(--dsw-alias-bg-base);
  --df-surface: var(--dsw-alias-card-fill);
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--df-bg);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
}

/* Shared toolbars & headers */
.df-header {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  min-height: 38px;
  padding: 4px 8px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
}

.df-subbar {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  box-sizing: border-box;
  min-height: 34px;
  padding: 4px 8px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
}

.df-spacer {
  flex: 1 1 auto;
  min-width: 4px;
}

.df-selector-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 100%;
  height: 28px;
  padding: 0 8px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.df-selector-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.df-select-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 26px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  white-space: nowrap;
}

.df-select-chip:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.df-select-chip[data-active] {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l2);
}

.df-select-chip:disabled {
  opacity: 0.5;
  cursor: default;
}

.df-tools {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 2px;
}

.df-icon-btn {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}

.df-icon-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.df-icon-btn[aria-pressed='true'] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.df-icon-btn:disabled {
  color: var(--dsw-alias-label-tertiary);
  cursor: default;
}

.df-icon-btn svg {
  width: 15px;
  height: 15px;
}

.df-compare-rotated {
  transform: rotate(90deg);
}

.df-counts {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  font-family: var(--ds-font-family-code);
  font-size: 12px;
  white-space: nowrap;
}

.df-added {
  color: var(--dsw-alias-state-success-primary);
}

.df-deleted {
  color: var(--dsw-alias-state-error-primary);
}

.df-muted {
  color: var(--dsw-alias-label-tertiary);
}

.df-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  min-width: 220px;
  max-width: 380px;
}

.df-menu-path {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* Status & notices */
.df-status {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 24px;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  text-align: center;
}

.df-banner {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--df-surface);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.df-banner-toast {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, var(--df-bg));
  color: var(--dsw-alias-label-primary);
}

/* Main split layout (optional file tree + virtual viewport) */
.df-body {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  position: relative;
}

.df-tree {
  display: flex;
  flex-direction: column;
  flex: 0 0 240px;
  width: 240px;
  min-width: 180px;
  max-width: 340px;
  min-height: 0;
  border-right: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--df-bg);
}

.df-tree-filter {
  padding: 6px 8px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
}

.df-tree-input {
  width: 100%;
  box-sizing: border-box;
  height: 26px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--df-surface);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  outline: none;
}

.df-tree-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.df-tree-list {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 4px;
}

.df-tree-branch {
  min-width: 0;
}

.df-tree-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  box-sizing: border-box;
  min-height: 26px;
  padding: 4px 6px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.df-tree-row svg {
  flex: none;
}

.df-tree-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.df-tree-row[data-active] {
  background: var(--dsw-alias-interactive-bg-hover);
  font-weight: 500;
}

.df-tree-row[data-viewed] .df-tree-name {
  color: var(--dsw-alias-label-tertiary);
}

.df-tree-row[data-viewed] > :not(.df-tree-chevron):not(.df-tree-name) {
  opacity: 0.55;
}

.df-tree-dir-row {
  color: var(--dsw-alias-label-secondary);
}

.df-tree-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 12px;
  width: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.df-tree-folder {
  display: inline-flex;
  align-items: center;
  flex: none;
  color: var(--dsw-alias-label-secondary);
}

.df-tree-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.df-tree-empty {
  padding: 12px 8px;
  color: var(--dsw-alias-label-secondary);
  text-align: center;
}

/* Virtualized diff viewport */
.df-viewport-host {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  position: relative;
  outline: none;
}

.df-search-bar {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--df-surface);
}

.df-search-icon {
  color: var(--dsw-alias-label-tertiary);
  flex: none;
}

.df-search-input {
  flex: 1 1 auto;
  min-width: 100px;
  height: 24px;
  padding: 0 6px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--df-bg);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  outline: none;
}

.df-search-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.df-search-count {
  flex: none;
  padding: 0 6px;
  font-family: var(--ds-font-family-code);
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
}

.df-pinned-header {
  flex: none;
  z-index: 3;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--df-bg);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
}

.df-scroller {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overflow-x: auto;
  contain: strict;
  font: var(--dsw-font-markdown-code-block);
}

.df-scroller.df-mode-split {
  overflow-x: hidden;
}

.df-track {
  position: relative;
  width: 100%;
  box-sizing: border-box;
}

.df-window {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  will-change: transform;
}

.df-slot {
  width: 100%;
  box-sizing: border-box;
}

/* File headers inside multi-file virtual list */
.df-file-header-wrap {
  box-sizing: border-box;
  height: 38px;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: linear-gradient(var(--dsw-alias-interactive-bg-hover), var(--dsw-alias-interactive-bg-hover)), var(--df-bg);
}

.df-file-header {
  display: flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  height: 37px;
  padding: 0 8px;
  font-family: var(--ds-font-family-sans, inherit);
  font-size: 12px;
}

.df-file-path-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 1 1 auto;
  min-width: 0;
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
}

.df-file-path-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.df-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  transition: transform 100ms ease;
}

.df-chevron-collapsed {
  transform: rotate(-90deg);
}

.df-badge {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--df-surface);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
}

.df-viewed-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  white-space: nowrap;
}

.df-viewed-chip[data-checked] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-state-business-primary);
}

/* Hunk headers, notices, gaps */
.df-hunk-header {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  height: 26px;
  padding: 0 14px;
  color: var(--dsw-alias-label-tertiary);
  background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 35%, transparent);
  white-space: pre;
  user-select: none;
}

.df-notice-row {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  height: 30px;
  padding: 0 14px;
  font-family: var(--ds-font-family-sans, inherit);
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.df-notice-warning {
  color: var(--dsw-alias-state-warning-primary, var(--dsw-alias-label-secondary));
}

.df-gap-btn,
.df-gap-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  box-sizing: border-box;
  height: 28px;
  padding: 0 12px;
  border: 0;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 35%, transparent);
  color: var(--dsw-alias-label-tertiary);
  font-family: var(--ds-font-family-sans, inherit);
  font-size: 11px;
}

.df-gap-btn {
  cursor: pointer;
}

.df-gap-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.df-gap-step,
.df-gap-all {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 20px;
  padding: 0 6px;
  border: 0;
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  cursor: pointer;
}

.df-gap-step:hover:not(:disabled),
.df-gap-all:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.df-gap-label {
  flex: 1 1 auto;
}

/* Flat Flexbox diff rows (zero nested grid) */
.df-row {
  display: flex;
  align-items: stretch;
  box-sizing: border-box;
  min-height: var(--df-line-h, 22px);
  line-height: var(--df-line-h, 22px);
  width: 100%;
}

.df-unified-row {
  white-space: pre;
}

.df-unified-row.df-wrap {
  white-space: pre-wrap;
}

.df-split-row {
  white-space: pre;
}

.df-split-row.df-wrap {
  white-space: pre-wrap;
}

.df-split-cell {
  display: flex;
  align-items: stretch;
  flex: 1 1 50%;
  width: 50%;
  min-width: 0;
  box-sizing: border-box;
}

.df-split-cell + .df-split-cell {
  border-left: 0.5px solid var(--dsw-alias-border-l3);
}

.df-split-code-clip {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.df-split-code-inner {
  display: inline-block;
  transform: translate3d(calc(-1 * var(--df-scroll-x, 0px)), 0, 0);
}

.df-split-cell.df-wrap .df-split-code-inner {
  display: inline;
  transform: none;
}

.df-gutter {
  flex: 0 0 var(--df-gutter-w, calc(3ch + 20px));
  width: var(--df-gutter-w, calc(3ch + 20px));
  box-sizing: border-box;
  padding: 0 8px 0 10px;
  text-align: right;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
  user-select: none;
}

.df-gutter-btn {
  cursor: pointer;
}

.df-gutter-btn:hover {
  color: var(--dsw-alias-label-primary);
  text-decoration: underline;
}

.df-sign {
  flex: 0 0 18px;
  width: 18px;
  text-align: center;
  user-select: none;
}

.df-code {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0 16px 0 6px;
}

.df-split-cell .df-code {
  padding: 0 16px 0 10px;
}

.df-wrap .df-code {
  overflow-wrap: anywhere;
  word-break: break-word;
}

/* Diff line colors (exact DSH tokens) */
.df-kind-add {
  background: var(--dsw-alias-file-diff-added-bg);
}

.df-kind-add > .df-gutter {
  background: var(--dsw-alias-file-diff-added-gutter);
  color: var(--dsw-alias-file-diff-added-marker);
}

.df-kind-add > .df-gutter:first-child {
  box-shadow: inset 3px 0 0 var(--dsw-alias-file-diff-added-marker);
}

.df-kind-add > .df-sign {
  color: var(--dsw-alias-file-diff-added-marker);
}

.df-kind-del {
  background: var(--dsw-alias-file-diff-deleted-bg);
}

.df-kind-del > .df-gutter {
  background: var(--dsw-alias-file-diff-deleted-gutter);
  color: var(--dsw-alias-file-diff-deleted-marker);
}

.df-kind-del > .df-gutter:first-child {
  box-shadow: inset 3px 0 0 var(--dsw-alias-file-diff-deleted-marker);
}

.df-kind-del > .df-sign {
  color: var(--dsw-alias-file-diff-deleted-marker);
}

.df-kind-context .df-code {
  color: var(--dsw-alias-label-secondary);
}

.df-kind-empty {
  background: var(--df-empty-fill);
}

.df-selected {
  box-shadow: inset 0 0 0 9999px color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent);
}

.df-search-hit {
  background: color-mix(in srgb, #f59e0b 45%, transparent);
  color: inherit;
  border-radius: 2px;
}

.df-search-current {
  outline: 1px solid var(--dsw-alias-state-business-primary);
  outline-offset: -1px;
}

/* Split nowrap synchronized horizontal scrollbar */
.df-hscroll-bar {
  display: flex;
  flex: none;
  align-items: center;
  height: 18px;
  padding: 0 8px;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--df-surface);
}

.df-hscroll-range {
  width: 100%;
  height: 8px;
  margin: 0;
  cursor: ew-resize;
}

/* Comment / Quote composer overlay */
.df-composer {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--df-surface);
}

.df-composer-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 500;
}

.df-composer-textarea {
  width: 100%;
  box-sizing: border-box;
  min-height: 54px;
  padding: 6px 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--df-bg);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  resize: vertical;
  outline: none;
}

.df-composer-textarea:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.df-composer-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
}

/* In-session inline diff cards (tool-call DiffBlock + Markdown diff/patch fences) */
.df-inline-card {
  --df-empty-fill: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 45%, transparent);
  --df-bg: var(--dsw-alias-bg-base);
  --df-surface: var(--dsw-alias-card-fill);
  display: flex;
  flex-direction: column;
  width: 100%;
  box-sizing: border-box;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--df-bg);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  overflow: hidden;
}

.df-inline-header {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  min-height: 32px;
  padding: 2px 8px 2px 10px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-markdown-code-block-banner, var(--df-surface));
}

.df-inline-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  max-width: 65%;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.df-inline-lang {
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code);
  font-size: 11px;
  font-weight: 500;
  text-transform: lowercase;
}

.df-inline-btn {
  width: 24px;
  height: 24px;
}

.df-inline-btn svg {
  width: 14px;
  height: 14px;
}

.df-inline-viewport {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 0;
  overflow: hidden;
}

.df-inline-footer {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-markdown-code-block-banner, var(--df-surface));
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.df-inline-footer:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
`
