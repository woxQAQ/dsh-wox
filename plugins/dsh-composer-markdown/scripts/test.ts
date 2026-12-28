import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks } from '../../../scripts/peers.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
ensurePeerSymlinks()
if (!existsSync(join(root, 'lib', 'client.js'))) await import('./build.ts')

const res = spawnSync('bun', ['test', join(root, 'tests')], { stdio: 'inherit', cwd: root })
process.exit(res.status ?? 1)
