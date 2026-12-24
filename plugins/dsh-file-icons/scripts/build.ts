/**
 * Build & typecheck driver for `dsh-file-icons`.
 *
 * Produces:
 * - `lib/index.js` (+ sourcemap): Host ESM entry
 * - `lib/client.js`: DSH browser ModuleLoader bundle
 * - `lib/assets/<rev>/*.svg`: `@lobehub/assets-fileicon` SVG assets served via
 *   DSH's native `./assets/*` package export route
 */

import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks } from '../../../scripts/peers.ts'
import { collectReferencedLobeIcons } from '../src/client/lobe-map.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const checkOnly = process.argv.includes('--check')

ensurePeerSymlinks()

if (checkOnly) {
  const tsc = spawnSync('tsc', ['-p', join(root, 'tsconfig.json'), '--noEmit'], { stdio: 'inherit' })
  if (tsc.error) {
    console.error('tsc not found on PATH; run inside `nix develop` or install typescript')
    process.exit(1)
  }
  process.exit(tsc.status ?? 1)
}

function resolveLobePackage(): { readonly version: string; readonly assetsDir: string } {
  const req = createRequire(import.meta.url)
  let pkgPath: string
  try {
    pkgPath = req.resolve('@lobehub/assets-fileicon/package.json')
  } catch {
    throw new Error(
      'dsh-file-icons: cannot resolve @lobehub/assets-fileicon; run `bun install` at the workspace root',
    )
  }
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { readonly version?: string }
  const version = typeof pkg.version === 'string' && pkg.version.length > 0 ? pkg.version : '0.0.0'
  const assetsDir = join(dirname(pkgPath), 'assets')
  if (!existsSync(join(assetsDir, 'file.svg'))) {
    throw new Error(`dsh-file-icons: @lobehub/assets-fileicon assets directory missing at ${assetsDir}`)
  }
  return { version, assetsDir }
}

const { version: lobeVersion, assetsDir: sourceAssetsDir } = resolveLobePackage()
const svgFiles = readdirSync(sourceAssetsDir)
  .filter(name => name.endsWith('.svg'))
  .sort()

if (svgFiles.length === 0) {
  throw new Error(`No SVG files found in ${sourceAssetsDir}`)
}

// Compute a deterministic content revision across all packaged SVGs so DSH's
// immutable package-asset route invalidates cleanly on icon set updates.
const revisionHash = createHash('sha1')
revisionHash.update(`@lobehub/assets-fileicon@${lobeVersion}\n`)

const availableIcons: string[] = []
const lightVariants: string[] = []
const svgStemSet = new Set<string>()

for (const fileName of svgFiles) {
  const stem = fileName.slice(0, -4)
  svgStemSet.add(stem)
  if (stem.endsWith('_light')) {
    lightVariants.push(stem.slice(0, -6))
  } else {
    availableIcons.push(stem)
  }
  revisionHash.update(fileName)
  revisionHash.update('\0')
  revisionHash.update(readFileSync(join(sourceAssetsDir, fileName)))
  revisionHash.update('\0')
}

// Verify every single icon referenced by `lobe-map.ts` exists in `@lobehub/assets-fileicon`.
const missingIcons = collectReferencedLobeIcons().filter(icon => !svgStemSet.has(icon))
if (missingIcons.length > 0) {
  console.error(`dsh-file-icons: missing SVG assets in @lobehub/assets-fileicon: ${missingIcons.join(', ')}`)
  process.exit(1)
}

const assetRev = `lobe-${lobeVersion}-${revisionHash.digest('hex').slice(0, 8)}`
const assetPrefix = `plugins/dsh-file-icons/assets/${assetRev}/`

rmSync(join(root, 'lib'), { recursive: true, force: true })
const outAssetsDir = join(root, 'lib', 'assets', assetRev)
mkdirSync(outAssetsDir, { recursive: true })

for (const fileName of svgFiles) {
  copyFileSync(join(sourceAssetsDir, fileName), join(outAssetsDir, fileName))
}

// 1. Build Host half (Node ESM).
const hostResult = await Bun.build({
  entrypoints: [join(root, 'src', 'index.ts')],
  outdir: join(root, 'lib'),
  target: 'node',
  format: 'esm',
  packages: 'external',
  sourcemap: 'linked',
})

if (!hostResult.success) {
  for (const log of hostResult.logs) console.error(log)
  process.exit(1)
}

// 2. Build Client half (CJS body wrapped for DSH's `window.__ModuleLoader__`).
const clientResult = await Bun.build({
  entrypoints: [join(root, 'src', 'client', 'index.ts')],
  target: 'browser',
  format: 'cjs',
  minify: false,
  external: [
    'react',
    'react/jsx-runtime',
    'react-dom',
    'react-dom/client',
    '@deepseek-ai/dsh-client-ui-primitives/client',
  ],
  define: {
    'process.env.NODE_ENV': '"production"',
    __LOBE_ASSET_PREFIX__: JSON.stringify(assetPrefix),
    __LOBE_AVAILABLE_ICONS__: JSON.stringify(availableIcons),
    __LOBE_LIGHT_VARIANTS__: JSON.stringify(lightVariants),
  },
})

if (!clientResult.success || clientResult.outputs.length === 0) {
  for (const log of clientResult.logs) console.error(log)
  process.exit(1)
}

const clientBody = await clientResult.outputs[0]!.text()

const wrappedClient = [
  '/* Built by dsh-file-icons scripts/build.ts */',
  ';(() => {',
  '  window.__ModuleLoader__.load({',
  '    id: "dsh-file-icons",',
  '    factory: (require) => {',
  '      var module = { exports: {} };',
  '      var exports = module.exports;',
  clientBody,
  '      return module.exports;',
  '    },',
  '  });',
  '})();',
  '',
].join('\n')

writeFileSync(join(root, 'lib', 'client.js'), wrappedClient, 'utf8')
console.log(
  `dsh-file-icons: built lib/index.js + lib/client.js + ${svgFiles.length} @lobehub/assets-fileicon SVGs (${assetRev})`,
)
