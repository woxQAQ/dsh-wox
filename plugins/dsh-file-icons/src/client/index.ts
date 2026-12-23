/**
 * Browser client entry for `dsh-file-icons`.
 *
 * - Provides `ctx.fileIcons` so other Client plugins can register custom file icons.
 * - Registers Nix (`*.nix`, `flake.lock`) and Justfile (`justfile`, `.justfile`,
 *   `*.just`, `*.justfile`) icons reactively from synced volatile Host config.
 * - Bridges `@deepseek-ai/dsh-client-ui-primitives/client` exports inside `ctx.effect`
 *   for clean HMR reload and full teardown when disabled.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import { DEFAULT_FILE_ICONS_CONFIG, type FileIconsConfig } from '../types.ts'
import { createNixIconRule, JUSTFILE_ICON_RULE } from './artwork.ts'
import { installPrimitivesBridge, type MutablePrimitivesExports } from './bridge.tsx'
import { FileIconRegistry, type FileIconsService } from './registry.ts'

export { createNixIconRule, ICON_INSTANCE_ID_TOKEN, JUSTFILE_ICON_ARTWORK, JUSTFILE_ICON_RULE, NIX_ICON_ARTWORK } from './artwork.ts'
export { installPrimitivesBridge, type MutablePrimitivesExports } from './bridge.tsx'
export { FileIconRegistry, type FileIconRule, type FileIconsService } from './registry.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    fileIcons: FileIconsService
  }
}

// Keep a direct CJS `require` call (never `import * as`) so Bun does not wrap the
// module exports in a read-only `__toESM` proxy and we patch the live module table object.
declare const require: (specifier: string) => unknown

function resolvePrimitivesExports(): MutablePrimitivesExports {
  const mod = require('@deepseek-ai/dsh-client-ui-primitives/client')
  if (
    typeof mod !== 'object'
    || mod === null
    || typeof (mod as Record<string, unknown>).FileTypeIcon !== 'function'
    || typeof (mod as Record<string, unknown>).classifyFileType !== 'function'
  ) {
    throw new Error('dsh-file-icons: @deepseek-ai/dsh-client-ui-primitives/client did not expose FileTypeIcon/classifyFileType')
  }
  return mod as MutablePrimitivesExports
}

export const inject: readonly string[] = []

export function apply(ctx: ClientContext, config?: SyncedConfig<FileIconsConfig>): void {
  const primitives = resolvePrimitivesExports()
  const registry = new FileIconRegistry()

  ctx.effect(
    () => ctx.reflect.provide('fileIcons', registry),
    'dsh-file-icons: provide fileIcons service',
  )

  ctx.effect(
    () => installPrimitivesBridge(primitives, registry),
    'dsh-file-icons: bridge ui-primitives FileTypeIcon',
  )

  // Manage built-in Nix & Justfile rules reactively against synced volatile Host config.
  ctx.effect(() => {
    let disposeNix: (() => void) | undefined
    let disposeJust: (() => void) | undefined

    const syncBuiltins = () => {
      const enableNix = config?.enableNix?.get() ?? DEFAULT_FILE_ICONS_CONFIG.enableNix
      const matchFlakeLock = config?.matchFlakeLock?.get() ?? DEFAULT_FILE_ICONS_CONFIG.matchFlakeLock
      const enableJustfile = config?.enableJustfile?.get() ?? DEFAULT_FILE_ICONS_CONFIG.enableJustfile

      disposeNix?.()
      disposeNix = enableNix ? registry.register(createNixIconRule(matchFlakeLock)) : undefined

      disposeJust?.()
      disposeJust = enableJustfile ? registry.register(JUSTFILE_ICON_RULE) : undefined
    }

    syncBuiltins()

    const unsubs: Array<() => void> = []
    if (config?.enableNix !== undefined) unsubs.push(config.enableNix.subscribe(syncBuiltins))
    if (config?.matchFlakeLock !== undefined) unsubs.push(config.matchFlakeLock.subscribe(syncBuiltins))
    if (config?.enableJustfile !== undefined) unsubs.push(config.enableJustfile.subscribe(syncBuiltins))

    return () => {
      for (const unsub of unsubs) unsub()
      disposeNix?.()
      disposeJust?.()
    }
  }, 'dsh-file-icons: sync builtin Nix and Justfile rules')
}
