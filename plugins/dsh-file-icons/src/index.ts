/**
 * Host half of `dsh-file-icons`: exposes volatile configuration synced to the
 * browser client half by `@deepseek-ai/dsh-client-modules`.
 */

import type { Volatile } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import { DEFAULT_FILE_ICONS_CONFIG, type FileIconsConfig } from "./types.ts";

export { DEFAULT_FILE_ICONS_CONFIG, type FileIconsConfig } from "./types.ts";

export const name = "file-icons";

export type Config = { readonly [K in keyof FileIconsConfig]: Volatile<FileIconsConfig[K]> };

export const Config = Schema.object({
  folderIcons: Schema.boolean()
    .default(DEFAULT_FILE_ICONS_CONFIG.folderIcons)
    .volatile()
    .description(
      "Use semantic @lobehub/assets-fileicon folder icons in the workspace tree and @ menu.",
    ),
  themeAware: Schema.boolean()
    .default(DEFAULT_FILE_ICONS_CONFIG.themeAware)
    .volatile()
    .description(
      "Automatically switch icons with dedicated *_light.svg variants when DSH uses a light theme.",
    ),
});

export function apply(): void {
  // All icon resolution, asset serving, and UI primitives bridging live in `./client`.
}
