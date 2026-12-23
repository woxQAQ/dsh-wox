/**
 * Fast, stat-cached plugin metadata reader matching `@deepseek-ai/dsh-app-boot`'s
 * `readPluginMeta()` contract while avoiding redundant per-locale ESM resolutions.
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, relative, resolve, sep, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ModuleLoader } from '@deepseek-ai/cordis-plugin-loader'
import type { LocalizedText, PluginLocalizedMeta } from '@deepseek-ai/dsh-package-manifest'

const LANGUAGE_ID = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u
const MAX_ICON_BYTES = 256 * 1024
const ICON_MEDIA_TYPES = new Map([
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
])

type DisplayFields = Record<'title' | 'description', string | undefined>

interface CachedJsonObject {
  readonly mtimeMs: number
  readonly size: number
  readonly value: Record<string, unknown>
}

interface PackageBoundary {
  readonly dir: string
  readonly manifest: Record<string, unknown>
}

/** Extract bare npm package name from a specifier, or undefined for relative/URL/absolute paths. */
function barePackageName(specifier: string): string | undefined {
  if (specifier.length === 0 || specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('#')) {
    return undefined
  }
  if (/^[A-Za-z][A-Za-z\d+.-]*:/u.test(specifier)) return undefined
  if (specifier.startsWith('@')) {
    const slash = specifier.indexOf('/')
    if (slash <= 1) return undefined
    const next = specifier.indexOf('/', slash + 1)
    const name = next === -1 ? specifier : specifier.slice(0, next)
    return name.length > slash + 1 ? name : undefined
  }
  const slash = specifier.indexOf('/')
  return slash === -1 ? specifier : specifier.slice(0, slash)
}

function realModuleFile(target: string): string {
  return realpathSync(target)
}

function resolvePluginResource(specifier: string, parentURL: string): string {
  const loader = ModuleLoader.fromInternal()
  if (loader === undefined) throw new Error('Plugin metadata requires the Node module resolver')
  const result = loader.version === 'v2'
    ? loader.resolveSync(parentURL, { specifier, attributes: {} })
    : loader.resolveSync(specifier, parentURL, {})
  return fileURLToPath(result.url)
}

function missingResource(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code
  return code === 'ERR_PACKAGE_PATH_NOT_EXPORTED' || code === 'ERR_MODULE_NOT_FOUND'
    || code === 'MODULE_NOT_FOUND' || code === 'ENOENT' || code === 'ENOTDIR'
}

function optionalResourcePath(specifier: string, parentURL: string): string | undefined {
  try {
    return resolvePluginResource(specifier, parentURL)
  } catch (error) {
    if (missingResource(error)) return undefined
    throw error
  }
}

function objectOf(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${path} must be an object`)
  }
  return value as Record<string, unknown>
}

function textOf(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${path} must be a non-empty string`)
  return value
}

function fallbackText(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function localizedText(
  field: keyof DisplayFields,
  dictionaries: Map<string, DisplayFields>,
  fallback: string | undefined,
  finalFallback: string,
): LocalizedText | undefined {
  const entries = [...dictionaries].flatMap(([language, fields]): [string, string][] => {
    const value = fields[field]
    return value === undefined ? [] : [[language, value]]
  })
  if (entries.length === 0) return fallback
  return { en: fallback ?? finalFallback, ...Object.fromEntries(entries) }
}

/**
 * Checks whether a package's `exports` map directly maps `<subpath>/locale/*.json`
 * to a string target resolving to the exact same directory as `englishPath`.
 * When true, every sibling `*.json` file in `dirname(englishPath)` is guaranteed
 * to resolve identically without re-invoking Node's synchronous ESM resolver.
 */
function hasDirectLocaleWildcardExport(
  boundary: PackageBoundary | undefined,
  specifier: string,
  packageName: string,
  englishPath: string,
): boolean {
  if (boundary === undefined) return false
  const exportsField = boundary.manifest.exports
  if (typeof exportsField !== 'object' || exportsField === null || Array.isArray(exportsField)) return false
  const subpath = specifier === packageName ? '' : specifier.slice(packageName.length)
  const exportKey = `.${subpath}/locale/*.json`
  const target = (exportsField as Record<string, unknown>)[exportKey]
  if (typeof target !== 'string' || !target.startsWith('./') || !target.endsWith('/*.json')) return false
  const expectedDir = resolve(boundary.dir, target.slice(0, -'/*.json'.length))
  try {
    return realpathSync(expectedDir) === realpathSync(dirname(englishPath))
  } catch {
    return false
  }
}

/**
 * Cached metadata reader for DSH plugins. Reuses stat-validated `package.json`
 * parses and avoids 7+ redundant `ModuleLoader.resolveSync()` calls per plugin
 * when `exports` declares the standard `./locale/*.json` wildcard.
 */
export class FastPluginMetaReader {
  private readonly jsonCache = new Map<string, CachedJsonObject>()
  private readonly packageRootCache = new Map<string, PackageBoundary | null>()

  clear(): void {
    this.jsonCache.clear()
    this.packageRootCache.clear()
  }

  read(specifier: string, parentURL: string): PluginLocalizedMeta | undefined {
    const packageName = barePackageName(specifier)
    if (packageName === undefined) return undefined
    try {
      const englishPath = optionalResourcePath(`${specifier}/locale/en.json`, parentURL)
      const manifestPath = packageName === specifier
        ? optionalResourcePath(`${specifier}/package.json`, parentURL)
        : undefined
      const manifest = manifestPath === undefined ? undefined : this.readObject(manifestPath)
      const boundary = manifestPath !== undefined && manifest !== undefined
        ? { dir: dirname(manifestPath), manifest }
        : englishPath === undefined
          ? undefined
          : this.findOwningPackage(dirname(englishPath), packageName)
      const dictionaries = englishPath === undefined
        ? new Map<string, DisplayFields>()
        : this.dictionariesOf(englishPath, specifier, packageName, parentURL, boundary)
      const title = localizedText('title', dictionaries, fallbackText(manifest?.name), specifier)
      const description = localizedText('description', dictionaries, fallbackText(manifest?.description), '')
      const text = {
        ...title === undefined ? {} : { title },
        ...description === undefined ? {} : { description },
      }
      let icon: string | undefined
      try {
        icon = this.iconOf(specifier, packageName, parentURL, manifestPath, manifest?.icon)
      } catch (error) {
        return { ...text, error: `Plugin metadata for ${specifier}: ${String(error)}` }
      }
      if (title === undefined && description === undefined && icon === undefined) return undefined
      return { ...text, ...icon === undefined ? {} : { icon } }
    } catch (error) {
      return { error: `Plugin metadata for ${specifier}: ${String(error)}` }
    }
  }

  private readObject(file: string): Record<string, unknown> {
    let mtimeMs: number | undefined
    let size: number | undefined
    try {
      const stats = statSync(file)
      mtimeMs = stats.mtimeMs
      size = stats.size
      const cached = this.jsonCache.get(file)
      if (cached !== undefined && cached.mtimeMs === mtimeMs && cached.size === size) {
        return cached.value
      }
    } catch {
      this.jsonCache.delete(file)
    }

    let contents: unknown
    try {
      contents = JSON.parse(readFileSync(file, 'utf8'))
    } catch (error) {
      throw new Error(`${file}: ${String(error)}`)
    }
    const obj = objectOf(contents, file)
    if (mtimeMs !== undefined && size !== undefined) {
      this.jsonCache.set(file, { mtimeMs, size, value: obj })
    }
    return obj
  }

  private findOwningPackage(startDir: string, packageName: string): PackageBoundary | undefined {
    const cacheKey = `${startDir}\0${packageName}`
    const cached = this.packageRootCache.get(cacheKey)
    if (cached !== undefined) return cached ?? undefined

    for (let directory = startDir; ; directory = dirname(directory)) {
      const manifestPath = join(directory, 'package.json')
      if (existsSync(manifestPath)) {
        try {
          const manifest = this.readObject(manifestPath)
          if (manifest.name === packageName) {
            const found: PackageBoundary = { dir: directory, manifest }
            this.packageRootCache.set(cacheKey, found)
            return found
          }
        } catch {
          // Ignore unreadable ancestor package.json and continue walking up.
        }
      }
      if (dirname(directory) === directory) {
        this.packageRootCache.set(cacheKey, null)
        return undefined
      }
    }
  }

  private assertPackageOwned(file: string, name: string): void {
    const owner = this.findOwningPackage(dirname(file), name)
    if (owner === undefined) {
      throw new Error(`${file}: icon must remain inside its package directory`)
    }
  }

  private dictionariesOf(
    englishPath: string,
    specifier: string,
    packageName: string,
    parentURL: string,
    boundary: PackageBoundary | undefined,
  ): Map<string, DisplayFields> {
    const localeDir = dirname(englishPath)
    const directWildcard = hasDirectLocaleWildcardExport(boundary, specifier, packageName, englishPath)
    const dictionaries = new Map<string, DisplayFields>()
    for (const entry of readdirSync(localeDir, { withFileTypes: true })) {
      if (!entry.name.endsWith('.json')) continue
      const resource = `${specifier}/locale/${entry.name}`
      const language = entry.name.slice(0, -5)
      if (!LANGUAGE_ID.test(language)) throw new Error(`${resource} must use a language id as its filename`)
      const id = language.toLowerCase()
      if (dictionaries.has(id)) throw new Error(`${resource} duplicates locale ${id}`)
      let file: string
      if (directWildcard && entry.isFile()) {
        file = join(localeDir, entry.name)
      } else {
        file = resolvePluginResource(resource, parentURL)
        if (dirname(file) !== localeDir) {
          throw new Error(`${resource}: ${file} must share the English locale directory ${localeDir}`)
        }
      }
      const parsed = this.readObject(file)
      const meta = parsed.meta === undefined ? undefined : objectOf(parsed.meta, `${file}: meta`)
      dictionaries.set(id, {
        title: textOf(meta?.title, `${file}: meta.title`),
        description: textOf(meta?.description, `${file}: meta.description`),
      })
    }
    return dictionaries
  }

  private iconOf(
    specifier: string,
    packageName: string,
    parentURL: string,
    manifestPath: string | undefined,
    value: unknown,
  ): string | undefined {
    const icon = manifestPath === undefined ? undefined : textOf(value, `${manifestPath}: icon`)
    let target: string
    let label: string
    if (manifestPath !== undefined && icon !== undefined) {
      if (isAbsolute(icon) || win32.isAbsolute(icon) || /^[A-Za-z][A-Za-z\d+.-]*:/u.test(icon)) {
        throw new Error(`${manifestPath}: icon must be a relative file path`)
      }
      label = manifestPath
      const root = realpathSync(dirname(manifestPath))
      target = resolve(root, icon)
      const local = relative(root, realModuleFile(target))
      if (local === '..' || local.startsWith(`..${sep}`) || isAbsolute(local)) {
        throw new Error(`${label}: icon must remain inside its manifest directory`)
      }
    } else {
      const exported = optionalResourcePath(`${specifier}/icon`, parentURL)
      if (exported === undefined) return undefined
      target = label = exported
      this.assertPackageOwned(realModuleFile(target), packageName)
    }
    const mediaType = ICON_MEDIA_TYPES.get(extname(target).toLowerCase())
    if (mediaType === undefined) throw new Error(`${label}: icon must be SVG, PNG, JPEG, or WebP`)
    const file = realModuleFile(target)
    const stat = statSync(file)
    if (!stat.isFile()) throw new Error(`${label}: icon must be a regular file`)
    if (stat.size > MAX_ICON_BYTES) throw new Error(`${label}: icon exceeds 256 KiB`)
    const bytes = readFileSync(file)
    if (bytes.length > MAX_ICON_BYTES) throw new Error(`${label}: icon exceeds 256 KiB`)
    return `data:${mediaType};base64,${bytes.toString('base64')}`
  }
}
