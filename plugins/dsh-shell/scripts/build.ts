/**
 * Build & typecheck driver for `dsh-shell`.
 *
 * Emits `lib/index.js`, `lib/runtime.json`, and (when building outside Nix or
 * when `--viewer-only` is passed) the Electron viewer bundles under `app/dist/`:
 * - When `DSH_SHELL_VIEWER_BIN` is set (Nix plugin build), `lib/runtime.json`
 *   records the immutable viewer executable path so pnpm copies only the small
 *   plugin package while Nix tracks the Electron closure dependency.
 * - Otherwise (local checkout development), `app/dist/{main,preload}.cjs` are
 *   built alongside the plugin and `lib/runtime.json` records `devAppDir`.
 */

import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks } from '../../../scripts/peers.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const appDir = join(root, 'app')
const checkOnly = process.argv.includes('--check')
const viewerOnly = process.argv.includes('--viewer-only')

function runTypecheck(tsconfigPath: string): void {
  const tsc = spawnSync('tsc', ['-p', tsconfigPath, '--noEmit'], { stdio: 'inherit' })
  if (tsc.error) {
    console.error('tsc not found on PATH; run inside `nix develop` or install typescript')
    process.exit(1)
  }
  if ((tsc.status ?? 1) !== 0) {
    process.exit(tsc.status ?? 1)
  }
}

async function buildViewerApp(): Promise<void> {
  const outdir = join(appDir, 'dist')
  rmSync(outdir, { recursive: true, force: true })
  const result = await Bun.build({
    entrypoints: [
      join(appDir, 'src', 'main.ts'),
      join(appDir, 'src', 'preload.ts'),
    ],
    outdir,
    target: 'node',
    format: 'cjs',
    naming: '[name].cjs',
    external: ['electron'],
    sourcemap: 'linked',
  })

  if (!result.success) {
    for (const log of result.logs) console.error(log)
    process.exit(1)
  }
}

if (checkOnly) {
  ensurePeerSymlinks()
  runTypecheck(join(root, 'tsconfig.json'))
  if (existsSync(join(appDir, 'tsconfig.json'))) {
    runTypecheck(join(appDir, 'tsconfig.json'))
  }
  process.exit(0)
}

if (viewerOnly) {
  await buildViewerApp()
  console.log('dsh-shell: built app/dist/{main,preload}.cjs')
  process.exit(0)
}

rmSync(join(root, 'lib'), { recursive: true, force: true })
const result = await Bun.build({
  entrypoints: [join(root, 'src', 'index.ts')],
  outdir: join(root, 'lib'),
  target: 'node',
  format: 'esm',
  packages: 'external',
  sourcemap: 'linked',
})

if (!result.success) {
  for (const log of result.logs) console.error(log)
  process.exit(1)
}

const viewerBin = process.env.DSH_SHELL_VIEWER_BIN?.trim()
if (viewerBin !== undefined && viewerBin.length > 0) {
  writeFileSync(join(root, 'lib', 'runtime.json'), `${JSON.stringify({ viewerCommand: viewerBin }, null, 2)}\n`)
  console.log('dsh-shell: built lib/index.js and lib/runtime.json (packaged viewer)')
} else {
  if (existsSync(join(appDir, 'src', 'main.ts'))) {
    await buildViewerApp()
  }
  writeFileSync(join(root, 'lib', 'runtime.json'), `${JSON.stringify({ devAppDir: appDir }, null, 2)}\n`)
  console.log('dsh-shell: built lib/index.js, lib/runtime.json, and app/dist/{main,preload}.cjs')
}
