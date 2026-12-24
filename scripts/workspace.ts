/**
 * Workspace task runner for `dsh-wox` plugins.
 *
 * Discovers every plugin under `plugins/*` automatically from the filesystem
 * so adding or removing a plugin requires zero hardcoded script updates.
 */

import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { ensurePeerSymlinks, WORKSPACE_ROOT } from './peers.ts'

export function discoverPluginDirs(): string[] {
  const pluginsRoot = join(WORKSPACE_ROOT, 'plugins')
  return readdirSync(pluginsRoot, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(pluginsRoot, entry.name, 'package.json')))
    .map(entry => join(pluginsRoot, entry.name))
    .sort()
}

function runStep(cwd: string, script: string): void {
  const res = spawnSync('bun', ['run', script], { cwd, stdio: 'inherit' })
  if (res.error) {
    console.error(res.error)
    process.exit(1)
  }
  if ((res.status ?? 1) !== 0) {
    process.exit(res.status ?? 1)
  }
}

if (import.meta.main) {
  const command = process.argv[2] ?? 'check'
  ensurePeerSymlinks(WORKSPACE_ROOT)
  const pluginDirs = discoverPluginDirs()

  if (command === 'check') {
    for (const dir of pluginDirs) {
      runStep(dir, 'typecheck')
      runStep(dir, 'build')
      runStep(dir, 'test')
    }
  } else if (command === 'build' || command === 'typecheck' || command === 'test') {
    for (const dir of pluginDirs) {
      runStep(dir, command)
    }
  } else {
    console.error(`Unknown workspace command: ${command}`)
    process.exit(1)
  }
}
