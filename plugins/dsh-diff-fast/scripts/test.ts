import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensurePeerSymlinks } from './peers.ts'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
ensurePeerSymlinks(root)

const res = spawnSync('bun', ['test', join(root, 'tests')], { stdio: 'inherit', cwd: root })
process.exit(res.status ?? 1)
