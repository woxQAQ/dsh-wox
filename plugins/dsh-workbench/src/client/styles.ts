// AppFrame exposes the host grid tracks on the frame, and a root overlay for additive UI.
// Inherit the tracks so that resizing either side never requires measuring the DOM.
export const css = `
[data-shell-overlay]:has(> .wb-grid) {grid-template-columns:inherit}
:has(> [data-shell-overlay] > .wb-grid) > :has(+ [data-rightbar-col]) {margin-block-start:36px}
[data-shell-overlay] > .wb-grid {position:absolute; inset:var(--dsh-windows-titlebar-height,0px) 0 auto;display:grid;grid-template-columns:inherit;pointer-events:none}
.wb-bar,.wb-home {--line:var(--dsw-alias-border-l3,currentColor);--base:var(--dsw-alias-bg-base,Canvas);--hover:color-mix(in srgb,currentColor 6%,transparent);color:var(--dsw-alias-label-primary,CanvasText);font-size:13px}
.wb-bar {grid-column:2;min-width:0;position:relative;display:flex;align-items:center;box-sizing:border-box;height:36px;padding-inline:var(--dsh-frame-leading-clearance,0px) 6px;pointer-events:auto;background:var(--dsw-specific-sidebar-fill,var(--base));border-block-end:1px solid var(--line)}
.wb-bar select {max-width:23%;padding:3px 4px;font:inherit;background:var(--base);color:inherit;border:1px solid var(--line);border-radius:5px;margin-inline:6px}
.wb-bar button,.wb-home button {background:none;border:0;color:inherit;font:inherit;cursor:pointer;padding:5px 7px;border-radius:5px;white-space:nowrap}
.wb-bar button:hover,.wb-home button:hover {background:var(--hover)}
.wb-tabs,.wb-tab,.wb-tab button {display:flex;align-items:center;height:100%;box-sizing:border-box}
.wb-tabs {overflow-x:auto;scrollbar-width:thin;min-width:0}
.wb-tab {flex:none;gap:2px;border-inline-start:1px solid var(--line);padding:3px;opacity:.78}
.wb-tab:last-child {border-inline-end:1px solid var(--line)}
.wb-tab[data-active] {opacity:1;background:var(--base);box-shadow:inset 0 2px var(--dsw-alias-state-business-primary)}
.wb-tab button {gap:6px}
.wb-tab i {width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-state-business-primary)}
.wb-tab i[data-status=running] {background:var(--dsw-alias-state-success-primary,currentColor)}
.wb-tab i[data-status=pending] {background:var(--dsw-alias-state-warning-primary,currentColor);border-radius:1px;transform:rotate(45deg)}
.wb-tab i[data-status=failed] {background:var(--dsw-alias-state-error-primary)}
.wb-name {max-width:165px;text-overflow:ellipsis;overflow:hidden}
.wb-bar .wb-new {font-size:19px;line-height:19px;padding:3px 8px}
.wb-bar .wb-launcher,.wb-bar .wb-error {position:absolute;inset-block-start:40px;inset-inline-end:6px;box-shadow:0 5px 22px #0002;border:1px solid var(--line);background:var(--base);border-radius:10px;padding:8px;max-width:calc(100% - 12px);max-height:70vh;overflow:auto;white-space:normal}
.wb-launcher {width:240px;box-sizing:border-box}
.wb-launcher strong {display:block;padding:8px;font-size:12px;opacity:.65}
.wb-launcher section {padding-block-end:5px}
.wb-launcher button {text-align:start;width:100%;display:block;overflow:hidden;text-overflow:ellipsis;padding:7px 10px}
.wb-home {display:flex;flex-direction:column;align-items:center;justify-content:safe center;overflow:auto;flex:1;padding:24px}
.wb-home h2 {font-size:16px;margin:0 0 16px;overflow-wrap:anywhere}
[data-rightbar-fullscreen] > [data-shell-overlay] > .wb-grid,[data-sidebar-drawer]:not([data-sidebar-collapsed]) > [data-shell-overlay] > .wb-grid {visibility:hidden}
`;
