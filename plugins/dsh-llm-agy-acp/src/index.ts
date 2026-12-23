/**
 * Cordis plugin entry point registering `agy acp` as a DeepSeek Harness LLM
 * provider.
 */

import { spawn } from 'node:child_process'
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { AcpSpawner } from './acp-client.ts'
import { AgyAdapter } from './adapter.ts'
import { Config } from './config.ts'
import { createNativeMirrorRegistry, createNativeMirrorTool } from './native-mirror.ts'
import type { ImageResolver } from './protocol.ts'
import { AgyRuntime } from './runtime.ts'

export { Config } from './config.ts'
export { AgyAdapter } from './adapter.ts'
export { AgyRuntime } from './runtime.ts'

export const name = 'llm-agy-acp'
export const inject = ['llm', 'subprocess']

interface ImageStore {
  readImageRequest(
    ref: unknown,
    target: { width: number; height: number; maxImageBytes: number; imageTargetBytes: number; maxBytes?: number },
    signal?: AbortSignal,
  ): Promise<{ data: Uint8Array; mediaType: string }>
}

const REQUEST_IMAGE_MAX_BYTES = 7 * 1024 * 1024

function createSpawner(subprocess: SubprocessRuntime | undefined): AcpSpawner {
  if (subprocess !== undefined) {
    return (argv, cwd, env) => {
      const handle = subprocess.spawn({
        argv,
        cwd,
        stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 64 * 1024 } },
        graceMs: 5_000,
        env,
      })
      if (handle.stdin === undefined || handle.stdout === undefined) {
        throw new Error('agy-acp: subprocess missing piped stdio')
      }
      return {
        stdin: handle.stdin,
        stdout: handle.stdout,
        exited: handle.done.then(
          outcome => ({ code: outcome.exitCode, signal: outcome.signal }),
          (error: unknown) => ({ code: null, signal: error instanceof Error ? error.message : String(error) }),
        ),
        terminate: () => handle.terminate(),
        stderrTail: () => handle.collected.stderr?.readFrom(0).text ?? '',
      }
    }
  }

  return (argv, cwd, env) => {
    const [cmd, ...args] = argv
    if (cmd === undefined) throw new Error('agy-acp: empty argv')
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stderr = ''
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-64 * 1024)
    })
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      child.once('close', (code, signal) => resolve({ code, signal }))
      child.once('error', (error) => resolve({ code: null, signal: error.message }))
    })
    return {
      stdin: child.stdin,
      stdout: child.stdout,
      exited,
      terminate: () => {
        child.kill('SIGTERM')
      },
      stderrTail: () => stderr,
    }
  }
}

export function apply(ctx: Context, config: Config): void {
  const subprocess = ctx.get('subprocess') as SubprocessRuntime | undefined
  const attachments = (): ImageStore | undefined => ctx.get('attachments') as ImageStore | undefined

  const readImage: ImageResolver = async (block) => {
    const store = attachments()
    if (store === undefined) return undefined
    const ref = block.attachment
    const image = await store.readImageRequest(ref, {
      width: ref.width,
      height: ref.height,
      maxImageBytes: REQUEST_IMAGE_MAX_BYTES,
      imageTargetBytes: REQUEST_IMAGE_MAX_BYTES,
      maxBytes: REQUEST_IMAGE_MAX_BYTES,
    })
    return { data: Buffer.from(image.data).toString('base64'), mimeType: image.mediaType }
  }

  const runtime = new AgyRuntime({
    config,
    spawnAcp: createSpawner(subprocess),
    readImage,
    canReadImages: () => attachments() !== undefined,
    log: {
      info: message => ctx.logger.info(message),
      warn: message => ctx.logger.warn(message),
    },
    onModelsChanged: () => ctx.emit('llm/models-updated', config.provider),
    isSubagentSession: (sessionId) => {
      const sessions = ctx.get('sessions') as
        | { get?(id: string): { header?: { origin?: string; parentSession?: string } } | undefined }
        | undefined
      const header = sessions?.get?.(sessionId)?.header
      return header?.origin === 'subagent' || header?.parentSession !== undefined
    },
  })

  const fiberEntry = (ctx.fiber as { entry?: { options?: { id?: string } } }).entry
  const settingsNs = fiberEntry?.options?.id ?? name
  const adapter = new AgyAdapter(runtime)
  let disposed = false
  let warmupTask: Promise<void> | undefined

  ctx.effect(function* () {
    yield async () => {
      disposed = true
      await runtime.dispose()
      if (warmupTask !== undefined) await warmupTask
    }
    const offConfigurable = ctx.llm.registerConfigurableProviders([
      {
        provider: config.provider,
        displayName: runtime.displayName(),
        settingsNs,
        settingsPath: [],
        nativeAuth: { env: [], oauth: true },
      },
    ])
    if (typeof offConfigurable === 'function') yield offConfigurable
    const offAdapter = ctx.llm.registerAdapter([config.provider], adapter)
    if (typeof offAdapter === 'function') yield offAdapter
  }, 'agy-acp: runtime')

  ctx.inject(['tools'], (toolsCtx) => {
    const tools = toolsCtx.get('tools') as {
      include?: (registry: ReturnType<typeof createNativeMirrorRegistry>) => () => void
    } | undefined
    if (typeof tools?.include !== 'function') return
    const mirrorTool = createNativeMirrorTool((callId, args, signal, sessionId) =>
      runtime.executeNativeMirrorTool(callId, args, signal, sessionId),
    )
    const mirrorRegistry = createNativeMirrorRegistry(
      config.provider,
      mirrorTool,
      () => runtime.mirrorNativeToolsEnabled(),
    )
    toolsCtx.effect(() => tools.include!(mirrorRegistry), 'agy-acp: native mirror tool')
  })

  if (config.warmup) {
    warmupTask = runtime.warmup().catch((error: unknown) => {
      if (!disposed) {
        ctx.logger.warn(`agy-acp: warmup failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    })
  }
}
