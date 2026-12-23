/**
 * Build & typecheck driver for `dsh-shell`.
 *
 * Emits `lib/index.js` and `lib/runtime.json`:
 * - When `DSH_SHELL_VIEWER_BIN` is set (Nix build), `lib/runtime.json` records
 *   the immutable viewer executable path so pnpm copies only the small plugin
 *   package while Nix tracks the native viewer closure dependency.
 * - Otherwise (local checkout development), `lib/runtime.json` records the
 *   checkout's `app/App.tsx` so `nsh run` launches with live hot reload.
 */

import { rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks } from './peers.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const checkOnly = process.argv.includes('--check')

if (checkOnly) {
  ensurePeerSymlinks(root)
  const tsc = spawnSync('tsc', ['-p', join(root, 'tsconfig.json'), '--noEmit'], { stdio: 'inherit' })
  if (tsc.error) {
    console.error('tsc not found on PATH; run inside `nix develop` or install typescript')
    process.exit(1)
  }
  process.exit(tsc.status ?? 1)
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
const runtimeMeta = viewerBin !== undefined && viewerBin.length > 0
  ? { viewerCommand: viewerBin }
  : { devAppEntry: join(root, 'app', 'App.tsx') }

writeFileSync(join(root, 'lib', 'runtime.json'), `${JSON.stringify(runtimeMeta, null, 2)}\n`)
console.log('dsh-shell: built lib/index.js and lib/runtime.json')
