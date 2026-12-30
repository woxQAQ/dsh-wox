/** Shared configuration contract between Host and Client halves of `dsh-session-switch-fast`. */

export interface SessionSwitchFastConfig {
  /** Suppress `AppFrame`'s 240ms `grid-template-columns` transition during session/panel switches. */
  readonly suppressTrackAnimation: boolean;
  /** Pre-align `ctx.layout` right-sidebar track state before React renders the target session. */
  readonly prealignRightbar: boolean;
}

export const DEFAULT_SESSION_SWITCH_FAST_CONFIG: SessionSwitchFastConfig = {
  suppressTrackAnimation: true,
  prealignRightbar: true,
};
