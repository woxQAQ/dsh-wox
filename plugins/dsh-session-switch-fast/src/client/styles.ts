/**
 * Stylesheet injected by `dsh-session-switch-fast` via `window.__ModuleLoader__.load({ meta })`.
 *
 * Scoped strictly to `html[data-dsh-session-switching]`, which is held only for the
 * paint frame(s) of a session or main-panel switch so manual sidebar open/close
 * animations keep their stock 240ms easing untouched.
 */

export const SESSION_SWITCHING_ATTR = "data-dsh-session-switching";

export const SESSION_SWITCH_FAST_CSS = /* css */ `
html[${SESSION_SWITCHING_ATTR}] [data-animating]:has(> [data-rightbar-col]),
html[${SESSION_SWITCHING_ATTR}] [data-animating]:has(> [data-rightbar-col]) [data-side],
html[${SESSION_SWITCHING_ATTR}] [data-sidebar-animating],
html[${SESSION_SWITCHING_ATTR}] [data-sidebar-right-panel] [data-dockkit-host='dock'],
html[${SESSION_SWITCHING_ATTR}] [data-sidebar-right-panel] [data-dockkit-empty],
html[${SESSION_SWITCHING_ATTR}] [data-sidebar-right-panel] [data-dockkit-divider] {
  transition: none !important;
}
`;
