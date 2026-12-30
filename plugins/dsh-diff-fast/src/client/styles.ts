/**
 * Token-driven stylesheet for `dsh-diff-fast`.
 *
 * Uses flat Flexbox rows and precomputed scroll widths (zero nested CSS Grid
 * and zero `minmax(max-content, 100%)` layout bottlenecks), inheriting all
 * colors and typography from DSH's `--dsw-*` and `--shiki-*` design tokens.
 */

export const DIFF_FAST_CSS = /* css */ `
.dsh-diff-root {
  --dsh-diff-empty-fill: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 45%, transparent);
  --dsh-diff-bg: var(--dsw-alias-bg-base);
  --dsh-diff-surface: var(--dsw-alias-card-fill);
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--dsh-diff-bg);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
}

/* Shared toolbars & headers */
.dsh-diff-header {
  display: flex;
  flex: none;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  min-height: 38px;
  padding: 4px 8px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
}

.dsh-diff-subbar {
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

.dsh-diff-spacer {
  flex: 1 1 auto;
  min-width: 4px;
}

.dsh-diff-selector-btn {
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

.dsh-diff-selector-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dsh-diff-select-chip {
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

.dsh-diff-select-chip:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dsh-diff-select-chip[data-active] {
  background: var(--dsw-alias-interactive-bg-hover);
  border-color: var(--dsw-alias-border-l2);
}

.dsh-diff-select-chip:disabled {
  opacity: 0.5;
  cursor: default;
}

.dsh-diff-tools {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 2px;
}

.dsh-diff-icon-btn {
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

.dsh-diff-icon-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dsh-diff-icon-btn[aria-pressed='true'] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dsh-diff-icon-btn:disabled {
  color: var(--dsw-alias-label-tertiary);
  cursor: default;
}

.dsh-diff-icon-btn svg {
  width: 15px;
  height: 15px;
}

.dsh-diff-compare-rotated {
  transform: rotate(90deg);
}

.dsh-diff-counts {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
  font-family: var(--ds-font-family-code);
  font-size: 12px;
  white-space: nowrap;
}

.dsh-diff-added {
  color: var(--dsw-alias-state-success-primary);
}

.dsh-diff-deleted {
  color: var(--dsw-alias-state-error-primary);
}

.dsh-diff-muted {
  color: var(--dsw-alias-label-tertiary);
}

.dsh-diff-menu-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  width: 100%;
  min-width: 220px;
  max-width: 380px;
}

.dsh-diff-menu-path {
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
.dsh-diff-status {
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

.dsh-diff-banner {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsh-diff-surface);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.dsh-diff-banner-toast {
  background: color-mix(in srgb, var(--dsw-alias-state-business-primary) 10%, var(--dsh-diff-bg));
  color: var(--dsw-alias-label-primary);
}

/* Main split layout (optional file tree + virtual viewport) */
.dsh-diff-body {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  position: relative;
}

.dsh-diff-tree {
  display: flex;
  flex-direction: column;
  flex: 0 0 240px;
  width: 240px;
  min-width: 180px;
  max-width: 340px;
  min-height: 0;
  border-right: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsh-diff-bg);
}

.dsh-diff-tree-filter {
  padding: 6px 8px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
}

.dsh-diff-tree-input {
  width: 100%;
  box-sizing: border-box;
  height: 26px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsh-diff-surface);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  outline: none;
}

.dsh-diff-tree-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.dsh-diff-tree-list {
  flex: 1 1 auto;
  overflow-y: auto;
  padding: 4px;
}

.dsh-diff-tree-branch {
  min-width: 0;
}

.dsh-diff-tree-row {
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

.dsh-diff-tree-row svg {
  flex: none;
}

.dsh-diff-tree-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.dsh-diff-tree-row[data-active] {
  background: var(--dsw-alias-interactive-bg-hover);
  font-weight: 500;
}

.dsh-diff-tree-row[data-viewed] .dsh-diff-tree-name {
  color: var(--dsw-alias-label-tertiary);
}

.dsh-diff-tree-row[data-viewed] > :not(.dsh-diff-tree-chevron):not(.dsh-diff-tree-name) {
  opacity: 0.55;
}

.dsh-diff-tree-dir-row {
  color: var(--dsw-alias-label-secondary);
}

.dsh-diff-tree-chevron {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 12px;
  width: 12px;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-diff-tree-folder {
  display: inline-flex;
  align-items: center;
  flex: none;
  color: var(--dsw-alias-label-secondary);
}

.dsh-diff-tree-name {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-diff-tree-empty {
  padding: 12px 8px;
  color: var(--dsw-alias-label-secondary);
  text-align: center;
}

/* Virtualized diff viewport */
.dsh-diff-viewport-host {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  position: relative;
  outline: none;
}

.dsh-diff-search-bar {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
  padding: 4px 8px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsh-diff-surface);
}

.dsh-diff-search-icon {
  color: var(--dsw-alias-label-tertiary);
  flex: none;
}

.dsh-diff-search-input {
  flex: 1 1 auto;
  min-width: 100px;
  height: 24px;
  padding: 0 6px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsh-diff-bg);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  outline: none;
}

.dsh-diff-search-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.dsh-diff-search-count {
  flex: none;
  padding: 0 6px;
  font-family: var(--ds-font-family-code);
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
}

.dsh-diff-pinned-header {
  flex: none;
  z-index: 3;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsh-diff-bg);
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.08);
}

.dsh-diff-scroller {
  flex: 1 1 auto;
  min-height: 0;
  min-width: 0;
  overflow-y: auto;
  overflow-x: auto;
  contain: strict;
  font: var(--dsw-font-markdown-code-block);
}

.dsh-diff-scroller.dsh-diff-mode-split {
  overflow-x: hidden;
}

.dsh-diff-track {
  position: relative;
  width: 100%;
  box-sizing: border-box;
}

/* Positioned via layout top rather than transform so sticky file headers
   inside cards resolve against their true scrollport offset. */
.dsh-diff-window {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
}

.dsh-diff-slot {
  width: 100%;
  box-sizing: border-box;
}

/* File headers inside multi-file virtual list */
.dsh-diff-file-header-wrap {
  box-sizing: border-box;
  height: 38px;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: linear-gradient(var(--dsw-alias-interactive-bg-hover), var(--dsw-alias-interactive-bg-hover)), var(--dsh-diff-bg);
}

/* Only round real file boundaries, even when a window starts mid-file. */
.dsh-diff-file-card {
  position: relative;
  margin-inline: var(--dsh-diff-card-inset);
  overflow: clip;
}

.dsh-diff-file-card[data-start] {
  margin-top: var(--dsh-diff-card-gap);
  border-radius: 12px 12px 0 0;
}

.dsh-diff-file-card[data-end] {
  border-bottom-left-radius: 12px;
  border-bottom-right-radius: 12px;
}

/* Overlay the outline so it never adds height to measured rows. */
.dsh-diff-file-card::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 2;
  pointer-events: none;
  border: 1px solid var(--dsw-alias-border-l2);
  border-block-width: 0;
  border-radius: inherit;
}

.dsh-diff-file-card[data-start]::after {
  border-top-width: 1px;
}

.dsh-diff-file-card[data-end]::after {
  border-bottom-width: 1px;
}

/* A partial first card still needs its sticky title without shifting the rows. */
.dsh-diff-file-card:not([data-start]) {
  margin-top: calc(-1 * var(--dsh-diff-header-height));
}

.dsh-diff-file-card > .dsh-diff-file-header-wrap {
  position: sticky;
  top: 0;
  z-index: 1;
  height: var(--dsh-diff-header-height);
  border-top: 0;
}

.dsh-diff-file-header {
  display: flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  height: 37px;
  padding: 0 8px;
  font-family: var(--ds-font-family-sans, inherit);
  font-size: 12px;
}

.dsh-diff-file-path-btn {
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

.dsh-diff-file-path-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dsh-diff-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  transition: transform 100ms ease;
}

.dsh-diff-chevron-collapsed {
  transform: rotate(-90deg);
}

.dsh-diff-badge {
  flex: none;
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--dsh-diff-surface);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
}

.dsh-diff-viewed-chip {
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

.dsh-diff-viewed-chip[data-checked] {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-state-business-primary);
}

/* Hunk headers, notices, gaps */
.dsh-diff-hunk-header {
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

.dsh-diff-notice-row {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  height: 30px;
  padding: 0 14px;
  font-family: var(--ds-font-family-sans, inherit);
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.dsh-diff-notice-warning {
  color: var(--dsw-alias-state-warning-primary, var(--dsw-alias-label-secondary));
}

.dsh-diff-gap-btn,
.dsh-diff-gap-bar {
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

.dsh-diff-gap-btn {
  cursor: pointer;
}

.dsh-diff-gap-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dsh-diff-gap-step,
.dsh-diff-gap-all {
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

.dsh-diff-gap-step:hover:not(:disabled),
.dsh-diff-gap-all:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.dsh-diff-gap-label {
  flex: 1 1 auto;
}

/* Flat Flexbox diff rows (zero nested grid) */
.dsh-diff-row {
  display: flex;
  align-items: stretch;
  box-sizing: border-box;
  min-height: var(--dsh-diff-line-h, 22px);
  line-height: var(--dsh-diff-line-h, 22px);
  width: 100%;
}

.dsh-diff-unified-row {
  white-space: pre;
}

.dsh-diff-unified-row.dsh-diff-wrap {
  white-space: pre-wrap;
}

.dsh-diff-split-row {
  white-space: pre;
}

.dsh-diff-split-row.dsh-diff-wrap {
  white-space: pre-wrap;
}

.dsh-diff-split-cell {
  display: flex;
  align-items: stretch;
  flex: 1 1 50%;
  width: 50%;
  min-width: 0;
  box-sizing: border-box;
}

.dsh-diff-split-cell + .dsh-diff-split-cell {
  border-left: 0.5px solid var(--dsw-alias-border-l3);
}

.dsh-diff-split-code-clip {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
}

.dsh-diff-split-code-inner {
  display: inline-block;
  transform: translate3d(calc(-1 * var(--dsh-diff-scroll-x, 0px)), 0, 0);
}

.dsh-diff-split-cell.dsh-diff-wrap .dsh-diff-split-code-inner {
  display: inline;
  transform: none;
}

.dsh-diff-gutter {
  flex: 0 0 var(--dsh-diff-gutter-w, calc(3ch + 20px));
  width: var(--dsh-diff-gutter-w, calc(3ch + 20px));
  box-sizing: border-box;
  padding: 0 8px 0 10px;
  text-align: right;
  white-space: nowrap;
  color: var(--dsw-alias-label-tertiary);
  user-select: none;
}

.dsh-diff-gutter-btn {
  cursor: pointer;
}

.dsh-diff-gutter-btn:hover {
  color: var(--dsw-alias-label-primary);
  text-decoration: underline;
}

.dsh-diff-sign {
  flex: 0 0 18px;
  width: 18px;
  text-align: center;
  user-select: none;
}

.dsh-diff-code {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0 16px 0 6px;
}

.dsh-diff-split-cell .dsh-diff-code {
  padding: 0 16px 0 10px;
}

.dsh-diff-wrap .dsh-diff-code {
  overflow-wrap: anywhere;
  word-break: break-word;
}

/* Diff line colors (exact DSH tokens) */
.dsh-diff-kind-add {
  background: var(--dsw-alias-file-diff-added-bg);
}

.dsh-diff-kind-add > .dsh-diff-gutter {
  background: var(--dsw-alias-file-diff-added-gutter);
  color: var(--dsw-alias-file-diff-added-marker);
}

.dsh-diff-kind-add > .dsh-diff-gutter:first-child {
  box-shadow: inset 3px 0 0 var(--dsw-alias-file-diff-added-marker);
}

.dsh-diff-kind-add > .dsh-diff-sign {
  color: var(--dsw-alias-file-diff-added-marker);
}

.dsh-diff-kind-del {
  background: var(--dsw-alias-file-diff-deleted-bg);
}

.dsh-diff-kind-del > .dsh-diff-gutter {
  background: var(--dsw-alias-file-diff-deleted-gutter);
  color: var(--dsw-alias-file-diff-deleted-marker);
}

.dsh-diff-kind-del > .dsh-diff-gutter:first-child {
  box-shadow: inset 3px 0 0 var(--dsw-alias-file-diff-deleted-marker);
}

.dsh-diff-kind-del > .dsh-diff-sign {
  color: var(--dsw-alias-file-diff-deleted-marker);
}

.dsh-diff-kind-context .dsh-diff-code {
  color: var(--dsw-alias-label-secondary);
}

.dsh-diff-kind-empty {
  background: var(--dsh-diff-empty-fill);
}

.dsh-diff-selected {
  box-shadow: inset 0 0 0 9999px color-mix(in srgb, var(--dsw-alias-state-business-primary) 14%, transparent);
}

.dsh-diff-search-hit {
  background: color-mix(in srgb, #f59e0b 45%, transparent);
  color: inherit;
  border-radius: 2px;
}

.dsh-diff-search-current {
  outline: 1px solid var(--dsw-alias-state-business-primary);
  outline-offset: -1px;
}

/* Split nowrap synchronized horizontal scrollbar */
.dsh-diff-hscroll-bar {
  display: flex;
  flex: none;
  align-items: center;
  height: 18px;
  padding: 0 8px;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsh-diff-surface);
}

.dsh-diff-hscroll-range {
  width: 100%;
  height: 8px;
  margin: 0;
  cursor: ew-resize;
}

/* Inline review comment */
.dsh-diff-inline-comment {
  position: sticky;
  left: var(--dsh-diff-card-inset, 0px);
  width: var(--dsh-diff-comment-width, 100%);
  box-sizing: border-box;
  padding: 10px;
  font: var(--dsw-font-xs-13);
  font-family: Inter, var(--dsw-font-family);
  white-space: normal;
}

.dsh-diff-composer {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: 12px;
  border: .5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
}

.dsh-diff-composer-head {
  color: var(--dsw-alias-label-secondary);
  margin-bottom: 12px;
  overflow-wrap: anywhere;
}

.dsh-diff-composer-textarea {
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

.dsh-diff-composer-textarea::placeholder {
  color: var(--dsw-alias-label-dimmed);
}

.dsh-diff-composer:focus-within {
  border-color: var(--dsw-alias-border-l4);
}

.dsh-diff-composer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 10px;
  padding-top: 10px;
  border-top: .5px solid var(--dsw-alias-border-l2);
}

.dsh-diff-composer-actions button:first-child { margin-inline-end: auto; }

/* In-session inline diff cards (tool-call DiffBlock + Markdown diff/patch fences) */
.dsh-diff-inline-card {
  --dsh-diff-empty-fill: color-mix(in srgb, var(--dsw-alias-interactive-bg-hover) 45%, transparent);
  --dsh-diff-bg: var(--dsw-alias-bg-base);
  --dsh-diff-surface: var(--dsw-alias-card-fill);
  display: flex;
  flex-direction: column;
  width: 100%;
  box-sizing: border-box;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsh-diff-bg);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  overflow: hidden;
}

.dsh-diff-inline-header {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  box-sizing: border-box;
  min-height: 32px;
  padding: 2px 8px 2px 10px;
  border-bottom: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-markdown-code-block-banner, var(--dsh-diff-surface));
}

.dsh-diff-inline-title {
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

.dsh-diff-inline-lang {
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code);
  font-size: 11px;
  font-weight: 500;
  text-transform: lowercase;
}

.dsh-diff-inline-btn {
  width: 24px;
  height: 24px;
}

.dsh-diff-inline-btn svg {
  width: 14px;
  height: 14px;
}

.dsh-diff-inline-viewport {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-height: 0;
  overflow: hidden;
}

.dsh-diff-inline-footer {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 26px;
  padding: 0 10px;
  border: 0;
  border-top: 0.5px solid var(--dsw-alias-border-l3);
  background: var(--dsw-alias-markdown-code-block-banner, var(--dsh-diff-surface));
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.dsh-diff-inline-footer:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
`;
