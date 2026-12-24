/**
 * Test runner that links the active `dsh` peer packages and runs `bun test`.
 */

import { dirname, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks } from '../../../scripts/peers.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
ensurePeerSymlinks()

const args = process.argv.slice(2)
const targets = args.length > 0 ? args : ['tests']
const res = spawnSync('bun', ['test', ...targets], {
  cwd: root,
  stdio: 'inherit',
})
process.exit(res.status ?? 1)
