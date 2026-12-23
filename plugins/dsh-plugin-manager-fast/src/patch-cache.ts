/**
 * Stat-validated cache for bundle overlay patches and their composed entries.
 * Eliminates repeated synchronous YAML parsing across `protectsManager()`,
 * `declaredRows()`, and consecutive `listBundles()` calls.
 */

import { statSync } from 'node:fs'
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import type { PatchOptions } from '@deepseek-ai/cordis-plugin-include'
import { bundlePatchPaths, composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import type { ProfileManifest } from '@deepseek-ai/dsh-app-boot'
import { flatten } from './patch.ts'

interface CachedFilePatches {
  readonly mtimeMs: number
  readonly size: number
  readonly patches: readonly PatchOptions[]
}

export interface BundlePatchSnapshot {
  readonly patches: readonly PatchOptions[]
  readonly rows: readonly EntryOptions[]
  readonly overrides: readonly string[]
}

interface CachedBundleSnapshot {
  readonly signature: string
  readonly snapshot: BundlePatchSnapshot
}

const EMPTY_SNAPSHOT: BundlePatchSnapshot = {
  patches: [],
  rows: [],
  overrides: [],
}

/**
 * Caches parsed `cordis.patch.yml` files and the composed rows/overrides per
 * bundle directory, automatically invalidating on file `mtimeMs` or `size` changes.
 */
export class OverlayPatchCache {
  private readonly files = new Map<string, CachedFilePatches>()
  private readonly bundles = new Map<string, CachedBundleSnapshot>()

  /** Load one overlay patch file, reusing the cached parse while its stat signature is unchanged. */
  loadFile(file: string): readonly PatchOptions[] {
    let mtimeMs: number
    let size: number
    try {
      const stats = statSync(file)
      mtimeMs = stats.mtimeMs
      size = stats.size
    } catch {
      // Let `loadOverlayPatches` produce the exact upstream diagnostic for missing/unreadable files.
      this.files.delete(file)
      return loadOverlayPatches('dsh', file)
    }

    const cached = this.files.get(file)
    if (cached !== undefined && cached.mtimeMs === mtimeMs && cached.size === size) {
      return cached.patches
    }

    const patches = loadOverlayPatches('dsh', file)
    this.files.set(file, { mtimeMs, size, patches })
    return patches
  }

  /**
   * Read and compose every overlay patch declared by `info.dsh.bundle` under `dir`.
   * Both `protectsManager()` and `declaredRows()` share this single cached snapshot.
   */
  readBundle(dir: string, info: ProfileManifest): BundlePatchSnapshot {
    const bundle = info.dsh?.bundle
    if (bundle === undefined) return EMPTY_SNAPSHOT
    const patchPaths = bundlePatchPaths(dir, bundle)
    if (patchPaths.length === 0) return EMPTY_SNAPSHOT

    const sigParts: string[] = []
    const allPatches: PatchOptions[] = []
    for (const file of patchPaths) {
      const patches = this.loadFile(file)
      const entry = this.files.get(file)
      sigParts.push(`${file}:${String(entry?.mtimeMs ?? -1)}:${String(entry?.size ?? -1)}`)
      allPatches.push(...patches)
    }
    const signature = sigParts.join('|')
    const cached = this.bundles.get(dir)
    if (cached !== undefined && cached.signature === signature) {
      return cached.snapshot
    }

    const rows = flatten(composeEntries([allPatches.filter(item => item.insert !== undefined)]))
    const declared = new Set<string>()
    for (const row of rows) {
      if (typeof row.id === 'string' && typeof row.name === 'string' && row.group !== true) {
        declared.add(row.id)
      }
    }
    const overrides = [...new Set(allPatches.flatMap(item =>
      item.insert === undefined && typeof item.id === 'string' && !declared.has(item.id) ? [item.id] : []))]
    const snapshot: BundlePatchSnapshot = { patches: allPatches, rows, overrides }
    this.bundles.set(dir, { signature, snapshot })
    return snapshot
  }

  clear(): void {
    this.files.clear()
    this.bundles.clear()
  }
}
