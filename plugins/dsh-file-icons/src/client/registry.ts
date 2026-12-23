/**
 * Data-driven file-type icon registry.
 *
 * Matching precedence mirrors `@deepseek-ai/dsh-client-ui-primitives`:
 * exact filename -> prefix -> suffix -> extension, all case-insensitive.
 * Uses Maps instead of plain objects so basenames like `constructor` or
 * `__proto__` never hit `Object.prototype`.
 */

import type { LinkIconKind } from '@deepseek-ai/dsh-client-ui-primitives/client'

export interface FileIconRule {
  /** Unique file-type identifier returned by `classifyFileType` (e.g. `'nix'`, `'just'`). */
  readonly id: string
  /** Exact lowercase basenames (e.g. `['justfile', '.justfile']`). */
  readonly fileNames?: readonly string[]
  /** Lowercase basename prefixes (e.g. `['dockerfile.']`). */
  readonly prefixes?: readonly string[]
  /** Lowercase basename suffixes (e.g. `['.justfile']`). */
  readonly suffixes?: readonly string[]
  /** Lowercase extensions without leading dot (e.g. `['nix']`, `['just']`). */
  readonly extensions?: readonly string[]
  /** Link category returned by `classifyLinkPath` (defaults to `'code'`). */
  readonly linkKind?: LinkIconKind
  /** Inner SVG markup rendered inside the standard `20x20` `CodeFileIcon` viewport. */
  readonly artwork: string
}

export interface FileIconsService {
  /** Register one custom file-type icon rule; returns a disposer. */
  register(rule: FileIconRule): () => void
  /** Resolve the registered rule matching a file path or basename, if any. */
  matchPath(path: string): FileIconRule | undefined
  /** Look up a registered rule by its resolved kind id. */
  getByKind(kind: string): FileIconRule | undefined
  /** Snapshot of all currently active rules in registration order. */
  list(): readonly FileIconRule[]
  /** Observe registry mutations (for reactive React consumers). */
  subscribe(listener: () => void): () => void
  /** Monotonic revision counter advanced on every mutation. */
  getVersion(): number
}

interface CompiledIndex {
  readonly byId: ReadonlyMap<string, FileIconRule>
  readonly byFileName: ReadonlyMap<string, FileIconRule>
  readonly byPrefix: readonly (readonly [string, FileIconRule])[]
  readonly bySuffix: readonly (readonly [string, FileIconRule])[]
  readonly byExtension: ReadonlyMap<string, FileIconRule>
  readonly rules: readonly FileIconRule[]
}

function basename(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

function extensionOf(lowerName: string): string {
  const dot = lowerName.lastIndexOf('.')
  return dot < 0 ? '' : lowerName.slice(dot + 1)
}

function normalizeRule(rule: FileIconRule): FileIconRule {
  return {
    id: rule.id.trim().toLowerCase(),
    ...(rule.fileNames !== undefined ? { fileNames: rule.fileNames.map(s => s.toLowerCase()) } : {}),
    ...(rule.prefixes !== undefined ? { prefixes: rule.prefixes.map(s => s.toLowerCase()) } : {}),
    ...(rule.suffixes !== undefined ? { suffixes: rule.suffixes.map(s => s.toLowerCase()) } : {}),
    ...(rule.extensions !== undefined ? { extensions: rule.extensions.map(s => s.replace(/^\./, '').toLowerCase()) } : {}),
    linkKind: rule.linkKind ?? 'code',
    artwork: rule.artwork,
  }
}

export class FileIconRegistry implements FileIconsService {
  private readonly entries: Array<{ readonly token: symbol; readonly rule: FileIconRule }> = []
  private readonly listeners = new Set<() => void>()
  private version = 0
  private index: CompiledIndex = {
    byId: new Map(),
    byFileName: new Map(),
    byPrefix: [],
    bySuffix: [],
    byExtension: new Map(),
    rules: [],
  }

  register(rule: FileIconRule): () => void {
    const normalized = normalizeRule(rule)
    if (normalized.id.length === 0) {
      throw new Error('dsh-file-icons: rule id must be non-empty')
    }
    const token = Symbol(normalized.id)
    this.entries.push({ token, rule: normalized })
    this.rebuild()

    let disposed = false
    return () => {
      if (disposed) return
      disposed = true
      const idx = this.entries.findIndex(entry => entry.token === token)
      if (idx >= 0) {
        this.entries.splice(idx, 1)
        this.rebuild()
      }
    }
  }

  matchPath(path: string): FileIconRule | undefined {
    const lowerName = basename(path).toLowerCase()
    if (lowerName.length === 0) return undefined

    const exact = this.index.byFileName.get(lowerName)
    if (exact !== undefined) return exact

    for (const [prefix, rule] of this.index.byPrefix) {
      if (lowerName.startsWith(prefix)) return rule
    }
    for (const [suffix, rule] of this.index.bySuffix) {
      if (lowerName.endsWith(suffix)) return rule
    }

    const ext = extensionOf(lowerName)
    if (ext.length === 0) return undefined
    return this.index.byExtension.get(ext)
  }

  getByKind(kind: string): FileIconRule | undefined {
    return this.index.byId.get(kind)
  }

  list(): readonly FileIconRule[] {
    return this.index.rules
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getVersion = (): number => this.version

  private rebuild(): void {
    const byId = new Map<string, FileIconRule>()
    const byFileName = new Map<string, FileIconRule>()
    const byPrefix: Array<readonly [string, FileIconRule]> = []
    const bySuffix: Array<readonly [string, FileIconRule]> = []
    const byExtension = new Map<string, FileIconRule>()
    const rules: FileIconRule[] = []

    // Later registrations win on conflicts, matching Cordis override expectations.
    for (const { rule } of this.entries) {
      rules.push(rule)
      byId.set(rule.id, rule)
      for (const name of rule.fileNames ?? []) byFileName.set(name, rule)
      for (const ext of rule.extensions ?? []) byExtension.set(ext, rule)
    }
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const rule = this.entries[i]!.rule
      for (const prefix of rule.prefixes ?? []) byPrefix.push([prefix, rule])
      for (const suffix of rule.suffixes ?? []) bySuffix.push([suffix, rule])
    }

    this.index = { byId, byFileName, byPrefix, bySuffix, byExtension, rules }
    this.version += 1
    for (const listener of [...this.listeners]) listener()
  }
}
