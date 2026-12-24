/**
 * Build & typecheck driver for `dsh-plugin-manager-fast`.
 *
 * Uses `tsc` to lower TC39 Stage 3 `@Remote` decorators cleanly, then bundles
 * the emitted JavaScript into `lib/index.js` with Bun so runtime peer packages
 * stay external and resolve through DSH's installation table.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks, WORKSPACE_ROOT } from '../../../scripts/peers.ts'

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

const stageDir = mkdtempSync(join(tmpdir(), 'dsh-pm-fast-build-'))
const emitDir = join(stageDir, 'emit')
const emitConfigPath = join(stageDir, 'tsconfig.emit.json')

try {
  writeFileSync(emitConfigPath, JSON.stringify({
    extends: join(root, 'tsconfig.json'),
    compilerOptions: {
      noEmit: false,
      noCheck: true,
      allowImportingTsExtensions: false,
      rewriteRelativeImportExtensions: true,
      outDir: emitDir,
      rootDir: join(root, 'src'),
      typeRoots: [join(WORKSPACE_ROOT, 'node_modules', '@types')],
      sourceMap: true,
    },
    include: [join(root, 'src', '**', '*.ts')],
  }, null, 2))

  const tsc = spawnSync('tsc', ['-p', emitConfigPath], { stdio: 'inherit' })
  if (tsc.error) {
    console.error('tsc not found on PATH; run inside `nix develop` or install typescript')
    process.exit(1)
  }
  if ((tsc.status ?? 1) !== 0) {
    process.exit(tsc.status ?? 1)
  }

  rmSync(join(root, 'lib'), { recursive: true, force: true })
  mkdirSync(join(root, 'lib'), { recursive: true })

  const result = await Bun.build({
    entrypoints: [join(emitDir, 'index.js')],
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
  console.log('dsh-plugin-manager-fast: built lib/index.js')
} finally {
  rmSync(stageDir, { recursive: true, force: true })
}
