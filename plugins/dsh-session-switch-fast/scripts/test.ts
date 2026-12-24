import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks } from '../../../scripts/peers.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
ensurePeerSymlinks()

const res = spawnSync('bun', ['test', join(root, 'tests')], {
  cwd: root,
  stdio: 'inherit',
})
if (res.error) {
  console.error(res.error)
  process.exit(1)
}
process.exit(res.status ?? 1)
