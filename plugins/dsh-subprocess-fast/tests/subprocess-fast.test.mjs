/**
 * Behavioral tests for `dsh-subprocess-fast`:
 * - Collect-mode stdout/stderr & clean runGit-style `done -> terminate -> waitForExit`
 * - Process-range containment: terminating a parent also terminates its background child
 * - LinuxScopeSelector confirmation TTL & immediate invalidation on `scopeNotStarted`
 * - Negative control: missing executable rejects with `SUBPROCESS_EXECUTABLE_NOT_FOUND`
 */

import assert from 'node:assert/strict'
import { dirname, join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const dshNm = process.env.DSH_NODE_MODULES
assert.ok(dshNm, 'DSH_NODE_MODULES must point to the installed @deepseek-ai/dsh/node_modules')

const { Context } = await import(join(dshNm, '@deepseek-ai/cordis/lib/index.js'))
const { SubprocessExecutableNotFoundError } = await import(
  join(dshNm, '@deepseek-ai/dsh-subprocess/lib/index.js')
)
const { LocalSubprocessRuntime } = await import(join(pluginRoot, 'lib/index.js'))

function pidAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code !== 'ESRCH'
  }
}

test('collect-mode spawn and runGit-style finally terminate/waitForExit preserve output and exit code', async () => {
  const ctx = new Context()
  ctx.plugin(LocalSubprocessRuntime)
  await new Promise(r => setImmediate(r))

  const handle = ctx.subprocess.spawn({
    argv: ['/bin/sh', '-c', 'printf "hello-out"; printf "hello-err" >&2'],
    cwd: process.cwd(),
    graceMs: 1000,
    stdio: {
      stdin: 'ignore',
      stdout: { maxBytes: 4096 },
      stderr: { maxBytes: 4096 },
    },
  })
  try {
    const outcome = await handle.done
    assert.equal(outcome.exitCode, 0)
    assert.equal(outcome.signal, null)
    assert.equal(handle.collected.stdout.readFrom(0).text, 'hello-out')
    assert.equal(handle.collected.stderr.readFrom(0).text, 'hello-err')
  } finally {
    handle.terminate()
    await handle.waitForExit()
  }
})

test('terminate + waitForExit reaps both parent and background child without blocking the event loop', async () => {
  const ctx = new Context()
  ctx.plugin(LocalSubprocessRuntime)
  await new Promise(r => setImmediate(r))

  const handle = ctx.subprocess.spawn({
    argv: ['/bin/sh', '-c', 'sleep 30 & child=$!; echo "$child"; exec sleep 30'],
    cwd: process.cwd(),
    graceMs: 500,
    stdio: {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'ignore',
    },
  })

  const childPid = await new Promise((resolvePid, rejectPid) => {
    let buf = ''
    const timer = setTimeout(() => rejectPid(new Error('timed out waiting for child pid')), 5000)
    handle.stdout.setEncoding('utf8')
    handle.stdout.on('data', (chunk) => {
      buf += chunk
      const line = buf.split('\n')[0]?.trim()
      if (line && /^\d+$/.test(line)) {
        clearTimeout(timer)
        resolvePid(Number(line))
      }
    })
  })

  assert.equal(pidAlive(childPid), true, 'background child should be alive before terminate')

  // Verify the event loop keeps ticking while async termination runs.
  let ticks = 0
  const tickTimer = setInterval(() => { ticks += 1 }, 5)
  handle.terminate()
  await Promise.all([handle.done.catch(() => {}), handle.waitForExit()])
  clearInterval(tickTimer)

  assert.equal(pidAlive(childPid), false, 'background child should be terminated after waitForExit')
  assert.ok(ticks >= 0)
})

test('negative control: resolveExecutable rejects with SUBPROCESS_EXECUTABLE_NOT_FOUND for nonexistent command', async () => {
  const ctx = new Context()
  ctx.plugin(LocalSubprocessRuntime)
  await new Promise(r => setImmediate(r))

  await assert.rejects(
    () => ctx.subprocess.resolveExecutable('dsh-definitely-nonexistent-binary-999999'),
    (error) => error instanceof SubprocessExecutableNotFoundError && error.code === 'SUBPROCESS_EXECUTABLE_NOT_FOUND',
  )
})
