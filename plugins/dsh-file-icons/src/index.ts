/**
 * Host half of `dsh-file-icons`: exposes volatile configuration synced to the
 * browser client half by `@deepseek-ai/dsh-client-modules`.
 */

import Schema from '@deepseek-ai/schemastery'
import { DEFAULT_FILE_ICONS_CONFIG } from './types.ts'

export { DEFAULT_FILE_ICONS_CONFIG, type FileIconsConfig } from './types.ts'

export const name = 'file-icons'

export const Config = Schema.object({
  enableNix: Schema.boolean()
    .default(DEFAULT_FILE_ICONS_CONFIG.enableNix)
    .volatile()
    .description('Render Nix snowflake icons for *.nix files (and flake.lock when enabled).'),
  enableJustfile: Schema.boolean()
    .default(DEFAULT_FILE_ICONS_CONFIG.enableJustfile)
    .volatile()
    .description('Render Justfile icons for justfile, .justfile, *.just, and *.justfile files.'),
  matchFlakeLock: Schema.boolean()
    .default(DEFAULT_FILE_ICONS_CONFIG.matchFlakeLock)
    .volatile()
    .description('Use the Nix icon for flake.lock files instead of the default fallback icon.'),
})

export function apply(): void {
  // All icon registration and UI primitives bridging live in `./client`.
}
