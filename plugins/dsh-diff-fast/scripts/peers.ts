/**
 * Locate DeepSeek Harness peer packages from `DSH_NODE_MODULES` or the active
 * `dsh` binary on PATH and symlink `node_modules/@deepseek-ai`,
 * `node_modules/@types`, `node_modules/react`, and `node_modules/react-dom`
 * so Bun and TypeScript resolve the host's exact runtime/type contracts without npm.
 */

import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'

export function resolveDshNodeModules(): string | undefined {
  if (process.env.DSH_NODE_MODULES && existsSync(process.env.DSH_NODE_MODULES)) {
    return resolve(process.env.DSH_NODE_MODULES)
  }
  const which = spawnSync('which', ['dsh'], { encoding: 'utf8' })
  if (which.status === 0) {
    const dshBin = which.stdout.trim()
    if (dshBin.length > 0) {
      const real = realpathSync(dshBin)
      const candidate = resolve(dirname(real), '..', 'lib', 'node_modules', '@deepseek-ai', 'dsh', 'node_modules')
      if (existsSync(candidate)) return candidate
    }
  }
  return undefined
}

export function ensurePeerSymlinks(root: string): string | undefined {
  const dshNm = resolveDshNodeModules()
  if (dshNm === undefined) return undefined

  for (const entry of ['@deepseek-ai', '@types', 'react', 'react-dom']) {
    const target = join(dshNm, entry)
    if (!existsSync(target)) continue
    const link = join(root, 'node_modules', entry)
    mkdirSync(dirname(link), { recursive: true })
    rmSync(link, { recursive: true, force: true })
    symlinkSync(target, link, 'dir')
  }
  return dshNm
}
