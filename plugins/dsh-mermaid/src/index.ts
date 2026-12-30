/**
 * Host half of `dsh-mermaid`: exposes volatile configuration synced to the
 * browser client half by `@deepseek-ai/dsh-client-modules`.
 */

import type { Volatile } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { DEFAULT_MERMAID_CONFIG, type MermaidConfig } from "./types.ts";

export { DEFAULT_MERMAID_CONFIG, type MermaidConfig, type MermaidDefaultView } from "./types.ts";

export const name = "mermaid";

export type Config = { readonly [K in keyof MermaidConfig]: Volatile<MermaidConfig[K]> };

export const Config = Schema.object({
  defaultView: Schema.union([Schema.const("diagram"), Schema.const("source")])
    .default(DEFAULT_MERMAID_CONFIG.defaultView)
    .volatile()
    .description('Initial presentation mode for settled Mermaid fences ("diagram" or "source").'),
  maxInlineHeight: Schema.number()
    .min(0)
    .max(4000)
    .default(DEFAULT_MERMAID_CONFIG.maxInlineHeight)
    .volatile()
    .description(
      "Maximum inline diagram height in pixels before collapsing with an expand toggle (0 disables).",
    ),
});

export function apply(): void {
  // All rendering, slot registration, and document preview integration live in `./client`.
}
