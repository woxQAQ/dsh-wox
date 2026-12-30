/**
 * Host half of `dsh-session-switch-fast`: exposes volatile configuration synced
 * to the browser client half by `@deepseek-ai/dsh-client-modules`.
 */

import type { Volatile } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { DEFAULT_SESSION_SWITCH_FAST_CONFIG, type SessionSwitchFastConfig } from "./types.ts";

export { DEFAULT_SESSION_SWITCH_FAST_CONFIG, type SessionSwitchFastConfig } from "./types.ts";

export const name = "session-switch-fast";

export type Config = {
  readonly [K in keyof SessionSwitchFastConfig]: Volatile<SessionSwitchFastConfig[K]>;
};

export const Config = Schema.object({
  suppressTrackAnimation: Schema.boolean()
    .default(DEFAULT_SESSION_SWITCH_FAST_CONFIG.suppressTrackAnimation)
    .volatile()
    .description(
      "Suppress AppFrame grid-template-columns transition while switching sessions or main panels.",
    ),
  prealignRightbar: Schema.boolean()
    .default(DEFAULT_SESSION_SWITCH_FAST_CONFIG.prealignRightbar)
    .volatile()
    .description(
      "Pre-align ctx.layout rightbar track synchronously before React renders the incoming session.",
    ),
});

export function apply(): void {
  // All DOM transition guarding and pre-render layout alignment live in `./client`.
}
