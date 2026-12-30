/** Scoped CSS for `dsh-mermaid` using only DSH `--dsw-alias-*` design tokens. */

export const MERMAID_CSS = `
.dsh-mermaid-card {
  position: relative;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
}

.dsh-mermaid-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  min-height: 34px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
  line-height: 1.2;
}

.dsh-mermaid-title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  color: var(--dsw-alias-label-secondary);
  font-weight: 500;
  user-select: none;
  min-width: 0;
}

.dsh-mermaid-kind {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.dsh-mermaid-sep {
  opacity: 0.45;
}

.dsh-mermaid-actions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

.dsh-mermaid-segment {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  gap: 2px;
}

.dsh-mermaid-seg-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 22px;
  padding: 0 7px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease;
}

.dsh-mermaid-seg-btn:hover {
  color: var(--dsw-alias-label-primary);
}

.dsh-mermaid-seg-btn[data-active="true"] {
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.dsh-mermaid-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 24px;
  padding: 0 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}

.dsh-mermaid-btn:hover {
  background: var(--dsw-alias-bg-layer-1);
  border-color: var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-primary);
}

.dsh-mermaid-btn:focus-visible,
.dsh-mermaid-seg-btn:focus-visible,
.dsh-mermaid-collapse-btn:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}

.dsh-mermaid-stage {
  position: relative;
  padding: 16px 14px;
  overflow-x: auto;
  overflow-y: hidden;
  display: flex;
  justify-content: center;
  background: var(--dsw-alias-bg-layer-1);
}

.dsh-mermaid-stage[data-collapsed="true"] {
  overflow-y: hidden;
}

.dsh-mermaid-svg {
  display: block;
  max-width: 100%;
  height: auto;
  flex-shrink: 0;
}

.dsh-mermaid-fade {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 52px;
  pointer-events: none;
  background: linear-gradient(to bottom, transparent, var(--dsw-alias-bg-layer-1));
}

.dsh-mermaid-footer {
  display: flex;
  justify-content: center;
  padding: 6px 10px 10px;
  background: var(--dsw-alias-bg-layer-1);
}

.dsh-mermaid-collapse-btn {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 12px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: color 0.12s ease, border-color 0.12s ease;
}

.dsh-mermaid-collapse-btn:hover {
  color: var(--dsw-alias-label-primary);
  border-color: var(--dsw-alias-border-l2);
}

.dsh-mermaid-source-wrap {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dsh-mermaid-source-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  font-size: 12px;
}

/* Lightbox modal */
.dsh-mermaid-lightbox {
  position: fixed;
  inset: 0;
  z-index: 9999;
  display: flex;
  flex-direction: column;
  background: color-mix(in srgb, var(--dsw-alias-bg-base) 86%, transparent);
  backdrop-filter: blur(8px);
  color: var(--dsw-alias-label-primary);
}

.dsh-mermaid-lightbox-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 16px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-overlay);
}

.dsh-mermaid-lightbox-zoom {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.dsh-mermaid-lightbox-canvas {
  flex: 1;
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  user-select: none;
  padding: 24px;
}

.dsh-mermaid-lightbox-canvas[data-dragging="true"] {
  cursor: grabbing;
}

.dsh-mermaid-lightbox-surface {
  padding: 24px;
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  transform-origin: center center;
}

/* Document preview pane (.mmd / .mermaid) */
.dsh-mermaid-doc {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
}

.dsh-mermaid-doc-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dsh-mermaid-doc-notice {
  padding: 8px 12px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
}

.dsh-mermaid-doc-pre {
  margin: 0;
  padding: 14px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.55;
  overflow: auto;
  white-space: pre;
}
`;
