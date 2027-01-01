// Shell slots are wrapped in display:contents anchors. The workbench is a descendant
// of the overlay, not its direct child. Only the bars, secondary views and grips take input.
export const css = `
[data-shell-overlay]:has(.wb-grid) ~ [data-shell-leading]{z-index:21}
[data-shell-overlay] .wb-grid {position:absolute;inset:0;pointer-events:none}
.wb-grid[data-integrated]{position:relative;flex:1;min-width:0;min-height:0;overflow:hidden}
.wb-grid[data-integrated] .wb-primary{display:flex;flex-direction:column;min-height:0}
.wb-grid[data-integrated] .wb-bar{flex:none;z-index:2}
.wb-grid[data-integrated] .wb-primary:has(>.wb-bar){--dsh-frame-leading-clearance:0px}
.wb-grid[data-integrated] .wb-primary>.wb-bar{padding-inline-start:var(--wb-leading,0px)}
.wb-grid[data-integrated]{--wb-leading:var(--dsh-frame-leading-clearance,0px)}
.wb-center,.wb-primary,.wb-side {position:absolute;min-width:0;min-height:0}
.wb-primary,.wb-side {container-type:size}
.wb-primary {z-index:2}
.wb-side {pointer-events:auto;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base,Canvas)}
.wb-side:has(.wb-launcher){z-index:4}
.wb-primary:has(.wb-launcher){z-index:4}
.wb-side > .wb-bar {flex:none;padding-inline-start:3px}
.wb-body {display:flex;flex-direction:column;min-height:0;min-width:0;flex:1;overflow:hidden;position:relative}
.wb-divider {position:absolute;width:8px;transform:translateX(-50%);cursor:col-resize;touch-action:none;pointer-events:auto;z-index:3}
.wb-divider[data-down] {height:8px;transform:translateY(-50%);cursor:row-resize}
.wb-divider::after {content:'';display:block;margin:auto;width:1px;height:100%;background:var(--dsw-alias-border-l1,GrayText)}
.wb-divider[data-down]::after {width:100%;height:1px;margin-top:3px}
.wb-divider:is(:hover,:focus-visible,:active)::after {background:var(--dsw-alias-state-business-primary,Highlight);box-shadow:0 0 0 1px var(--dsw-alias-state-business-primary,Highlight)}
.wb-bar,.wb-home {--line:var(--dsw-alias-border-l3,currentColor);--base:var(--dsw-alias-bg-base,Canvas);--hover:color-mix(in srgb,currentColor 6%,transparent);color:var(--dsw-alias-label-primary,CanvasText);font-size:13px}
.wb-bar {grid-column:2;min-width:0;position:relative;display:flex;align-items:center;box-sizing:border-box;height:36px;padding-inline:var(--dsh-frame-leading-clearance,0px) 6px;pointer-events:auto;background:var(--dsw-specific-sidebar-fill,var(--base));border-block-end:1px solid var(--line)}
.wb-bar button,.wb-home button {background:none;border:0;color:inherit;font:inherit;cursor:pointer;padding:5px 7px;border-radius:5px;white-space:nowrap}
.wb-bar button:enabled:hover,.wb-home button:hover {background:var(--hover)}
.wb-bar button:disabled {opacity:.4;cursor:default}
@container (max-width:460px){.wb-bar button,.wb-bar .wb-new {padding-inline:4px}.wb-bar .wb-name{max-width:92px}}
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
.wb-bar .wb-launcher,.wb-bar .wb-error {position:absolute;z-index:1;inset-block-start:40px;inset-inline-end:6px;box-shadow:0 5px 22px #0002;border:1px solid var(--line);background:var(--base);border-radius:10px;padding:8px;max-width:calc(100% - 12px);max-height:70vh;overflow:auto;white-space:normal}
.wb-side .wb-bar .wb-launcher {max-height:min(70vh,calc(100cqh - 46px))}
.wb-launcher {width:240px;box-sizing:border-box}
.wb-launcher strong {display:block;padding:8px;font-size:12px;opacity:.65}
.wb-launcher section {padding-block-end:5px}
.wb-launcher button {text-align:start;width:100%;display:block;overflow:hidden;text-overflow:ellipsis;padding:7px 10px}
.wb-home {display:flex;flex-direction:column;align-items:center;justify-content:safe center;overflow:auto;flex:1;padding:24px}
.wb-home h2 {font-size:16px;margin:0 0 16px;overflow-wrap:anywhere}
[data-rightbar-fullscreen] > [data-shell-overlay] .wb-grid,[data-sidebar-drawer]:not([data-sidebar-collapsed]) > [data-shell-overlay] .wb-grid {visibility:hidden}
`;
