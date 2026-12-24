/**
 * Run behavioral tests for `dsh-subprocess-fast`.
 */

import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks, resolveDshNodeModules } from '../../../scripts/peers.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dshNm = ensurePeerSymlinks() ?? resolveDshNodeModules()

const result = spawnSync('node', ['--test', join(root, 'tests', 'subprocess-fast.test.mjs')], {
  cwd: root,
  stdio: 'inherit',
  env: {
    ...process.env,
    ...(dshNm === undefined ? {} : { DSH_NODE_MODULES: dshNm }),
  },
})

if (result.error) {
  console.error(result.error)
  process.exit(1)
}
process.exit(result.status ?? 1)
