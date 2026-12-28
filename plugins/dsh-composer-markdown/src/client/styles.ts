export const MARKDOWN_CSS = `
.dsh-md-panel {
  min-width: 0; margin: 0 0 6px; padding: 4px 8px;
  border: 1px solid var(--dsw-alias-border-l3); border-radius: 14px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
}
.dsh-md-row, .dsh-md-tools { display: flex; align-items: center; gap: 2px; min-width: 0; }
.dsh-md-tools { flex: 1; overflow-x: auto; scrollbar-width: thin; padding: 2px; }
button.dsh-md-button {
  display: inline-flex; align-items: center; justify-content: center; flex: none;
  height: 32px; min-width: 32px; padding: 0 6px; border-radius: 9px;
  font: inherit; font-size: 14px; background: transparent; border: 0;
  color: var(--dsw-alias-label-secondary); cursor: pointer;
}
.dsh-md-button:hover:enabled, .dsh-md-button[aria-expanded=true], .dsh-md-button[aria-pressed=true] {
  color: var(--dsw-alias-state-business-primary); background: var(--dsw-alias-interactive-bg-hover);
}
.dsh-md-button[data-format=bold] { font-weight: bold; }
.dsh-md-button[data-format=italic] { font-style: italic; }
.dsh-md-button[data-format=strike] { text-decoration: line-through; }
.dsh-md-button:disabled { opacity: .5; cursor: default; }
.dsh-md-button:focus-visible, .dsh-md-preview:focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: -2px; }
.dsh-md-preview {
  max-height: min(30dvh, 320px); overflow: auto; overscroll-behavior: contain;
  padding: 10px 6px; border-top: 1px solid var(--dsw-alias-border-l3);
  font-size: 14px; overflow-wrap: anywhere; user-select: text;
}
`
