/**
 * Configuration schema for the `dsh-shell` Host plugin.
 */

import z from "@deepseek-ai/schemastery";

export interface Config {
  /** Open the native shell window after startup settles (bound to `--no-open` via `webStartup`). */
  open: boolean;
  /** Request graceful `dsh` shutdown via `ctx.appExit(0)` when the native window closes normally. */
  exitOnClose: boolean;
  /** Optional executable override for the desktop viewer (bypasses `lib/runtime.json` and `electron`). */
  command?: string;
  /** Extra CLI arguments forwarded to the viewer process. */
  args: string[];
}

export const Config: z<Partial<Config>, Config> = z.object({
  open: z.boolean().default(true),
  exitOnClose: z.boolean().default(true),
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
}) as unknown as z<Partial<Config>, Config>;
