/**
 * End-to-end plugin contract & behavioral tests for `dsh-file-icons`:
 * 1. Manifest, locale metadata, icon SVG, and Host volatile Config contract
 * 2. Compiled `lib/client.js` execution inside a DSH `window.__ModuleLoader__` harness
 *    with a realistic mutable `@deepseek-ai/dsh-client-ui-primitives/client` module table:
 *    - Nix & Justfile matching across `FileTree` (`kind={classifyFileType(name)}`),
 *      `PresentedFileCard` / `FileCard` (`path={file.path}`), and `classifyLinkPath`
 *    - Prototype-safety & passthrough for built-in DSH file types
 *    - Live volatile config toggles (`enableNix`, `enableJustfile`, `matchFlakeLock`)
 *    - Third-party extensibility through `ctx.fileIcons.register(...)`
 *    - Clean HMR / disable teardown restoring original `ui-primitives` exports
 */

import { describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { FileIconsService, MutablePrimitivesExports } from '../src/client/index.ts'
import type { FileIconsConfig } from '../src/types.ts'

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

interface FakeElement {
  readonly type: unknown
  readonly props: Record<string, unknown>
}

interface ReactiveField<T> {
  get(): T
  set(next: T): void
  subscribe(listener: () => void): () => void
}

function createReactiveField<T>(initial: T): ReactiveField<T> {
  let current = initial
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set(next: T) {
      if (Object.is(current, next)) return
      current = next
      for (const listener of [...listeners]) listener()
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

function renderElement(node: unknown): FakeElement {
  let current = node as FakeElement
  while (typeof current.type === 'function') {
    current = (current.type as (props: Record<string, unknown>) => FakeElement)(current.props)
  }
  return current
}

interface BuiltHarness {
  readonly moduleId: string
  readonly requestedExternals: readonly string[]
  readonly primitives: MutablePrimitivesExports
  readonly originalClassifyFileType: MutablePrimitivesExports['classifyFileType']
  readonly originalFileTypeIcon: MutablePrimitivesExports['FileTypeIcon']
  readonly originalClassifyLinkPath: NonNullable<MutablePrimitivesExports['classifyLinkPath']>
  readonly providedServices: Map<string, unknown>
  readonly config: {
    readonly enableNix: ReactiveField<boolean>
    readonly enableJustfile: ReactiveField<boolean>
    readonly matchFlakeLock: ReactiveField<boolean>
  }
  readonly disposeAll: () => void
}

function bootBuiltClientPlugin(initialConfig?: Partial<FileIconsConfig>): BuiltHarness {
  const clientPath = join(pluginRoot, 'lib', 'client.js')
  expect(existsSync(clientPath)).toBe(true)
  const source = readFileSync(clientPath, 'utf8')

  let captured:
    | {
        id: string
        factory: (req: (id: string) => unknown) => {
          inject?: readonly string[]
          apply: (ctx: unknown, config?: unknown) => void
        }
      }
    | undefined

  const runner = new Function('window', source)
  runner({
    __ModuleLoader__: {
      load(entry: NonNullable<typeof captured>) {
        captured = entry
      },
    },
  })
  expect(captured).toBeDefined()

  const originalClassifyFileType: MutablePrimitivesExports['classifyFileType'] = (path) => {
    const base = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1).toLowerCase()
    if (base === 'package.json') return 'node'
    if (base === 'makefile') return 'makefile'
    if (base.endsWith('.rs')) return 'rust'
    if (base.endsWith('.json')) return 'json'
    if (base.endsWith('.md')) return 'markdown'
    return 'other'
  }

  const originalFileTypeIcon: MutablePrimitivesExports['FileTypeIcon'] = (props) =>
    ({
      type: 'stock-file-type-icon',
      props: {
        resolved: 'path' in props ? originalClassifyFileType(props.path, props.context) : props.kind,
        size: props.size ?? 28,
        className: props.className,
      },
    }) as unknown as ReturnType<MutablePrimitivesExports['FileTypeIcon']>

  const originalClassifyLinkPath: NonNullable<MutablePrimitivesExports['classifyLinkPath']> = (path) => {
    const lower = path.toLowerCase()
    if (lower.endsWith('.rs') || lower.endsWith('.ts') || lower.endsWith('.json')) return 'code'
    return 'other'
  }

  // Mutable CJS exports object matching `@deepseek-ai/dsh-client-ui-primitives/client`.
  const primitives: MutablePrimitivesExports = {
    FileTypeIcon: originalFileTypeIcon,
    classifyFileType: originalClassifyFileType,
    classifyLinkPath: originalClassifyLinkPath,
  }

  let idCounter = 0
  const fakeReact = {
    useId: () => `:r${++idCounter}:`,
    useSyncExternalStore: <T,>(_sub: unknown, get: () => T) => get(),
  }
  const fakeJsxRuntime = {
    jsx: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
    jsxs: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
  }

  const requestedExternals: string[] = []
  const clientExports = captured!.factory((specifier) => {
    requestedExternals.push(specifier)
    if (specifier === 'react') return fakeReact
    if (specifier === 'react/jsx-runtime') return fakeJsxRuntime
    if (specifier === '@deepseek-ai/dsh-client-ui-primitives/client') return primitives
    throw new Error(`Unexpected browser runtime require: ${specifier}`)
  })

  expect(clientExports.inject).toEqual([])
  expect(typeof clientExports.apply).toBe('function')

  const providedServices = new Map<string, unknown>()
  const cleanups: Array<() => void> = []

  const fakeCtx = {
    effect(fn: () => void | (() => void)) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    reflect: {
      provide(serviceName: string, service: unknown) {
        providedServices.set(serviceName, service)
        return () => {
          providedServices.delete(serviceName)
        }
      },
    },
  }

  const config = {
    enableNix: createReactiveField(initialConfig?.enableNix ?? true),
    enableJustfile: createReactiveField(initialConfig?.enableJustfile ?? true),
    matchFlakeLock: createReactiveField(initialConfig?.matchFlakeLock ?? true),
  }

  clientExports.apply(fakeCtx, config)

  return {
    moduleId: captured!.id,
    requestedExternals,
    primitives,
    originalClassifyFileType,
    originalFileTypeIcon,
    originalClassifyLinkPath,
    providedServices,
    config,
    disposeAll() {
      for (let i = cleanups.length - 1; i >= 0; i--) {
        cleanups[i]!()
      }
    },
  }
}

describe('dsh-file-icons bundle & manifest contract', () => {
  it('declares valid package metadata, patch, locales, safe SVG artwork, and Host volatile config', async () => {
    const pkg = JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8'))
    expect(pkg.name).toBe('dsh-file-icons')
    expect(pkg.exports['.']).toBe('./lib/index.js')
    expect(pkg.exports['./client']).toBe('./lib/client.js')
    expect(pkg.exports['./icon']).toBe('./icon.svg')
    expect(pkg.dsh.bundle.patch).toBe('./cordis.patch.yml')
    expect(pkg.dsh.client.platform).toBe('web')
    expect(pkg.dsh.client.immediately).toBe(true)
    expect(pkg.dsh.client.inject).toContain('@deepseek-ai/dsh-client-ui-primitives')
    expect(pkg.dsh.client.external).toContain('@deepseek-ai/dsh-client-ui-primitives/client')

    const patch = readFileSync(join(pluginRoot, 'cordis.patch.yml'), 'utf8')
    expect(patch).toContain('id: file-icons')
    expect(patch).toContain('name: dsh-file-icons')

    const enLocale = JSON.parse(readFileSync(join(pluginRoot, 'locale', 'en.json'), 'utf8'))
    const zhLocale = JSON.parse(readFileSync(join(pluginRoot, 'locale', 'zh.json'), 'utf8'))
    expect(enLocale.meta.title.length).toBeGreaterThan(0)
    expect(zhLocale.meta.title.length).toBeGreaterThan(0)

    const iconSvg = readFileSync(join(pluginRoot, 'icon.svg'), 'utf8')
    expect(iconSvg).toContain('viewBox="0 0 36 36"')
    expect(iconSvg).not.toMatch(/<script|onload|onerror|<style/i)

    const hostPath = join(pluginRoot, 'lib', 'index.js')
    expect(existsSync(hostPath)).toBe(true)
    const hostMod = await import(hostPath)
    expect(hostMod.name).toBe('file-icons')
    expect(typeof hostMod.apply).toBe('function')

    const defaults = hostMod.Config({})
    expect(defaults.enableNix.get()).toBe(true)
    expect(defaults.enableJustfile.get()).toBe(true)
    expect(defaults.matchFlakeLock.get()).toBe(true)

    const custom = hostMod.Config({ enableNix: false, matchFlakeLock: false })
    expect(custom.enableNix.get()).toBe(false)
    expect(custom.enableJustfile.get()).toBe(true)
    expect(custom.matchFlakeLock.get()).toBe(false)
  })
})

describe('dsh-file-icons runtime behavior on built lib/client.js', () => {
  it('renders Nix and Justfile icons across FileTree, path-based FileTypeIcon, and link classification while preserving stock icons', () => {
    const h = bootBuiltClientPlugin()
    expect(h.moduleId).toBe('dsh-file-icons')
    expect(new Set(h.requestedExternals)).toEqual(
      new Set(['react', 'react/jsx-runtime', '@deepseek-ai/dsh-client-ui-primitives/client']),
    )

    // Nix paths (case-insensitive, nested POSIX & Windows paths, plus flake.lock).
    for (const path of ['flake.nix', 'default.nix', 'nix/packages/dsh-shell.nix', 'FLAKE.NIX', 'C:\\repo\\shell.nix', 'flake.lock']) {
      expect(h.primitives.classifyFileType(path)).toBe('nix')
      expect(h.primitives.classifyLinkPath!(path)).toBe('code')

      // FileTree pattern: <FileTypeIcon kind={classifyFileType(entry.name)} size={16} />
      const treeIcon = renderElement(
        h.primitives.FileTypeIcon({ kind: h.primitives.classifyFileType(path) as never, size: 16, className: 'tree-icon' }),
      )
      expect(treeIcon.type).toBe('svg')
      expect(treeIcon.props.width).toBe(16)
      expect(treeIcon.props.height).toBe(16)
      expect(treeIcon.props.viewBox).toBe('0 0 20 20')
      expect(treeIcon.props.className).toBe('tree-icon')
      const html = (treeIcon.props.dangerouslySetInnerHTML as { __html: string }).__html
      expect(html).toContain('#5277C3')
      expect(html).toContain('#7EBAE4')
      expect(html).not.toMatch(/<script|onload|onerror/i)

      // PresentedFileCard / FileCard pattern: <FileTypeIcon path={file.path} /> (defaults to size 28)
      const cardIcon = renderElement(h.primitives.FileTypeIcon({ path }))
      expect(cardIcon.type).toBe('svg')
      expect(cardIcon.props.width).toBe(28)
      expect((cardIcon.props.dangerouslySetInnerHTML as { __html: string }).__html).toContain('#5277C3')
    }

    // Justfile paths (exact, dotfile, .just extension, and *.justfile suffix).
    for (const path of ['justfile', 'Justfile', 'JUSTFILE', '.justfile', 'scripts/ci.just', 'dev.justfile', 'repo/ops/Justfile']) {
      expect(h.primitives.classifyFileType(path)).toBe('just')
      expect(h.primitives.classifyLinkPath!(path)).toBe('code')

      const treeIcon = renderElement(
        h.primitives.FileTypeIcon({ kind: h.primitives.classifyFileType(path) as never, size: 16 }),
      )
      expect(treeIcon.type).toBe('svg')
      expect(treeIcon.props.width).toBe(16)
      const html = (treeIcon.props.dangerouslySetInnerHTML as { __html: string }).__html
      expect(html).toContain('#D95F1E')
      expect(html).not.toMatch(/<script|onload|onerror/i)
    }

    // Stock DSH file types & Object.prototype-named files pass straight through untouched.
    expect(h.primitives.classifyFileType('package.json')).toBe('node')
    expect(h.primitives.classifyFileType('Makefile')).toBe('makefile')
    expect(h.primitives.classifyFileType('src/main.rs')).toBe('rust')
    expect(h.primitives.classifyFileType('README.md')).toBe('markdown')
    expect(h.primitives.classifyFileType('constructor')).toBe('other')
    expect(h.primitives.classifyFileType('__proto__')).toBe('other')

    const stockIcon = renderElement(h.primitives.FileTypeIcon({ path: 'src/main.rs', size: 20 }))
    expect(stockIcon.type).toBe('stock-file-type-icon')
    expect(stockIcon.props.resolved).toBe('rust')
    expect(stockIcon.props.size).toBe(20)

    h.disposeAll()
  })

  it('reacts live to volatile Host config toggles and restores original ui-primitives exports on teardown', () => {
    const h = bootBuiltClientPlugin()

    expect(h.primitives.classifyFileType('flake.lock')).toBe('nix')
    expect(h.primitives.classifyFileType('flake.nix')).toBe('nix')
    expect(h.primitives.classifyFileType('justfile')).toBe('just')

    // Disable flake.lock override while keeping *.nix enabled.
    h.config.matchFlakeLock.set(false)
    expect(h.primitives.classifyFileType('flake.lock')).toBe('other')
    expect(h.primitives.classifyFileType('flake.nix')).toBe('nix')

    // Disable Justfile live -> falls back to stock classifier.
    h.config.enableJustfile.set(false)
    expect(h.primitives.classifyFileType('justfile')).toBe('other')
    expect(h.primitives.classifyFileType('ci.just')).toBe('other')

    // Re-enable Justfile live -> immediately active again.
    h.config.enableJustfile.set(true)
    expect(h.primitives.classifyFileType('justfile')).toBe('just')

    // Third-party plugin extensibility through `ctx.fileIcons`.
    const fileIcons = h.providedServices.get('fileIcons') as FileIconsService
    expect(fileIcons).toBeDefined()
    const disposeTypst = fileIcons.register({
      id: 'typst',
      extensions: ['typ'],
      artwork: '<defs><linearGradient id="__DSH_FILE_ICON_INSTANCE__g"/></defs><rect x="1" y="1" width="18" height="18" rx="4" fill="#239DAD"/>',
    })

    expect(h.primitives.classifyFileType('paper.typ')).toBe('typst')
    const typstSvg = renderElement(h.primitives.FileTypeIcon({ path: 'paper.typ', size: 16 }))
    const typstHtml = (typstSvg.props.dangerouslySetInnerHTML as { __html: string }).__html
    expect(typstHtml).toContain('#239DAD')
    expect(typstHtml).not.toContain('__DSH_FILE_ICON_INSTANCE__')
    expect(typstHtml).toMatch(/id="dsh-file-icon-r\d+g"/)

    disposeTypst()
    expect(h.primitives.classifyFileType('paper.typ')).toBe('other')

    // Full plugin teardown (disable / HMR reload) restores exact original exports and drops service.
    h.disposeAll()
    expect(h.providedServices.has('fileIcons')).toBe(false)
    expect(h.primitives.classifyFileType).toBe(h.originalClassifyFileType)
    expect(h.primitives.FileTypeIcon).toBe(h.originalFileTypeIcon)
    expect(h.primitives.classifyLinkPath).toBe(h.originalClassifyLinkPath)
  })
})
