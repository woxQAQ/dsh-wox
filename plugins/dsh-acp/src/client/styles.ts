/**
 * Stylesheet for `dsh-acp` browser surfaces.
 *
 * Uses only host `--dsw-alias-*` theme tokens and scopes native-control hiding
 * strictly to composer toolbars containing `[data-acp-composer-controls]`,
 * leaving non-ACP DSH sessions completely untouched.
 */

export const ACP_CSS = `
/* Hide DSH LLM-only model / sandbox-permission / plan controls inside ACP sessions */
:has([data-acp-composer-controls]) > [class*="model"],
div:has(> div > [data-acp-composer-controls]) > div:first-child > [class*="modes"] {
  display: none !important;
}

.dsh-acp-controls {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.dsh-acp-error {
  position: relative;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
}
.dsh-acp-error summary {
  max-width: 12ch;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  cursor: pointer;
  text-decoration: underline dotted;
}
.dsh-acp-error > span {
  position: absolute;
  inset-block-end: calc(100% + 6px);
  inset-inline-end: 0;
  width: min(280px, 65vw);
  padding: 8px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-base);
  white-space: normal;
  overflow-wrap: anywhere;
  z-index: 1;
}

.dsh-acp-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border-radius: var(--dsw-radius-md, 6px);
  border: 0.5px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.22));
  background: var(--dsw-alias-bg-surface-secondary, transparent);
  color: var(--dsw-alias-label-secondary, inherit);
  font-size: 12px;
  line-height: 1;
  white-space: nowrap;
}

.dsh-acp-dot {
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--dsw-alias-label-caption, #888);
  flex: none;
}

.dsh-acp-dot[data-connected="true"] {
  background: var(--dsw-alias-state-success-primary, #22c55e);
}

.dsh-acp-select {
  appearance: none;
  height: 26px;
  max-width: 180px;
  padding: 0 22px 0 8px;
  border-radius: var(--dsw-radius-md, 6px);
  border: 0.5px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.22));
  background: var(--dsw-alias-bg-surface-primary, transparent);
  color: var(--dsw-alias-label-primary, inherit);
  font-family: inherit;
  font-size: 12px;
  line-height: 24px;
  cursor: pointer;
  text-overflow: ellipsis;
  background-image: linear-gradient(45deg, transparent 50%, currentColor 50%),
    linear-gradient(135deg, currentColor 50%, transparent 50%);
  background-position: calc(100% - 11px) 10px, calc(100% - 7px) 10px;
  background-size: 4px 4px, 4px 4px;
  background-repeat: no-repeat;
}

.dsh-acp-select:hover:not(:disabled) {
  background-color: var(--dsw-alias-bg-hover, rgba(127, 127, 127, 0.1));
}

.dsh-acp-select:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.dsh-acp-perm-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px 16px;
  border-radius: var(--dsw-radius-xl, 12px);
  border: 0.5px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.25));
  background: var(--dsw-alias-bg-surface-elevated, var(--dsw-alias-bg-surface-primary, #1e1e1e));
  color: var(--dsw-alias-label-primary, inherit);
}

.dsh-acp-perm-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}

.dsh-acp-perm-title {
  font-size: 13px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, inherit);
}

.dsh-acp-perm-kind {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary, #888);
  text-transform: uppercase;
  letter-spacing: 0.04em;
}

.dsh-acp-perm-detail {
  padding: 8px 10px;
  border-radius: var(--dsw-radius-md, 6px);
  background: var(--dsw-alias-markdown-code-block, rgba(127, 127, 127, 0.08));
  font-family: var(--ds-font-family-code, ui-monospace, monospace);
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-label-secondary, inherit);
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 140px;
  overflow-y: auto;
}

.dsh-acp-perm-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 8px;
}

.dsh-acp-perm-btn {
  height: 30px;
  padding: 0 12px;
  border-radius: var(--dsw-radius-md, 6px);
  border: 0.5px solid var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.28));
  background: transparent;
  color: var(--dsw-alias-label-primary, inherit);
  font-family: inherit;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}

.dsh-acp-perm-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-hover, rgba(127, 127, 127, 0.12));
}

.dsh-acp-perm-btn[data-primary="true"] {
  border-color: transparent;
  background: var(--dsw-alias-brand-primary, #3b82f6);
  color: var(--dsw-alias-label-on-brand, #ffffff);
}

.dsh-acp-perm-btn[data-danger="true"] {
  color: var(--dsw-alias-state-error-primary, #ef4444);
}
`;
