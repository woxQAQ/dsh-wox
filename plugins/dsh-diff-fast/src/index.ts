/**
 * Host half of `dsh-diff-fast`: exposes volatile configuration synced to the
 * browser client half by `@deepseek-ai/dsh-client-modules`.
 */

import type { Volatile } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { DEFAULT_DIFF_FAST_CONFIG, type DiffFastConfig } from "./types.ts";

export { DEFAULT_DIFF_FAST_CONFIG, type DiffFastConfig } from "./types.ts";

export const name = "diff-fast";

export type Config = { readonly [K in keyof DiffFastConfig]: Volatile<DiffFastConfig[K]> };

export const Config = Schema.object({
  overscanRows: Schema.number()
    .min(4)
    .max(80)
    .default(DEFAULT_DIFF_FAST_CONFIG.overscanRows)
    .volatile()
    .description("Extra virtualized rows kept mounted above and below the scroll viewport."),
  highlightBudgetMs: Schema.number()
    .min(1)
    .max(16)
    .default(DEFAULT_DIFF_FAST_CONFIG.highlightBudgetMs)
    .volatile()
    .description(
      "Per-frame millisecond budget for incremental syntax highlighting of visible rows.",
    ),
  highlightCacheSize: Schema.number()
    .min(500)
    .max(50000)
    .default(DEFAULT_DIFF_FAST_CONFIG.highlightCacheSize)
    .volatile()
    .description("Maximum LRU entries retained by the incremental syntax highlight cache."),
});

export function apply(): void {
  // All virtualized rendering and slot shadowing live in `./client`.
}
