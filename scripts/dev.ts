/**
 * Isolated local DSH development driver (`.dev-dsh-home/`).
 *
 * Replaces the former `justfile` dev recipes (`dev-sync`, `dev`, `dev-web`,
 * `dev-clean`) while dynamically discovering all plugins under `plugins/*`.
 */

import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { ensurePeerSymlinks, WORKSPACE_ROOT } from './peers.ts'
import { discoverPluginDirs } from './workspace.ts'

const DEV_DSH_HOME = join(WORKSPACE_ROOT, '.dev-dsh-home')

function parseProfile(argv: readonly string[]): string {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === '--profile' && argv[i + 1]) return argv[i + 1]!
    if (arg.startsWith('--profile=')) return arg.slice('--profile='.length)
  }
  return process.env.PROFILE?.trim() || 'web'
}

function execOrExit(cmd: string, args: readonly string[], env?: NodeJS.ProcessEnv): void {
  const res = spawnSync(cmd, args, {
    cwd: WORKSPACE_ROOT,
    stdio: 'inherit',
    env: env ?? process.env,
  })
  if (res.error) {
    console.error(res.error)
    process.exit(1)
  }
  if ((res.status ?? 1) !== 0) {
    process.exit(res.status ?? 1)
  }
}

function syncDevProfile(profile: string): void {
  ensurePeerSymlinks(WORKSPACE_ROOT)
  const pluginDirs = discoverPluginDirs()
  for (const dir of pluginDirs) {
    const res = spawnSync('bun', ['run', 'build'], { cwd: dir, stdio: 'inherit' })
    if ((res.status ?? 1) !== 0) process.exit(res.status ?? 1)
  }

  mkdirSync(DEV_DSH_HOME, { recursive: true })
  const pluginSpecs = pluginDirs.map(dir => `file:${dir}`)
  execOrExit(
    'dsh',
    ['plugin', '--profile', profile, 'add', ...pluginSpecs],
    { ...process.env, DSH_HOME: DEV_DSH_HOME },
  )
}

const subcommand = process.argv[2] ?? 'run'
const profile = parseProfile(process.argv.slice(3))

switch (subcommand) {
  case 'sync':
    syncDevProfile(profile)
    break
  case 'run':
    syncDevProfile(profile)
    execOrExit('dsh', ['--profile', profile], { ...process.env, DSH_HOME: DEV_DSH_HOME })
    break
  case 'web':
    syncDevProfile(profile)
    execOrExit('dsh', ['--profile', profile, '--no-open'], { ...process.env, DSH_HOME: DEV_DSH_HOME })
    break
  case 'clean':
    rmSync(DEV_DSH_HOME, { recursive: true, force: true })
    break
  default:
    console.error(`Usage: bun scripts/dev.ts <sync|run|web|clean> [--profile <name>]`)
    process.exit(1)
}
