/**
 * Run behavioral tests for `dsh-plugin-manager-fast` using Node with
 * `--expose-internals` so real `PluginPackages` and ESM resource resolution run
 * identically to the live DSH Host.
 */

import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks, resolveDshNodeModules } from '../../../scripts/peers.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dshNm = ensurePeerSymlinks() ?? resolveDshNodeModules()

const result = spawnSync(
  process.execPath === 'bun' ? 'node' : 'node',
  ['--expose-internals', '--test', join(root, 'tests', 'plugin-manager-fast.test.mjs')],
  {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...(dshNm === undefined ? {} : { DSH_NODE_MODULES: dshNm }),
    },
  },
)

if (result.error) {
  console.error(result.error)
  process.exit(1)
}
process.exit(result.status ?? 1)
