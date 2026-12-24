/**
 * Build & typecheck driver for `dsh-llm-agy-acp`.
 */

import { copyFileSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks } from '../../../scripts/peers.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const checkOnly = process.argv.includes('--check')

if (checkOnly) {
  ensurePeerSymlinks()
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

copyFileSync(join(root, 'src', 'client.js'), join(root, 'lib', 'client.js'))
console.log('dsh-llm-agy-acp: built lib/index.js + lib/client.js')
