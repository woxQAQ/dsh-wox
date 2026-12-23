/**
 * Per-turn stream pump mapping one live ACP `session/prompt` turn onto one or
 * more DSH `LlmAdapter.stream()` steps.
 *
 * Two kinds of tool calls pause and hand control to DSH:
 * 1. Supplemental DSH MCP tool calls (`McpBridge.callTool`) — DSH executes the
 *    tool and delivers the result back into the parked HTTP SSE call.
 * 2. Mirrored `agy` native built-in tools (`agy_native`, when admitted by the
 *    agent's registry) — DSH renders a first-class rich card (`terminal`,
 *    `diff`, `generic`) while `agy_native.execute()` simply awaits ACP's
 *    `tool_call_update` completion without re-executing anything.
 *
 * When `agy_native` is unavailable (e.g. PTC mode where only `run_code` is
 * directly callable), native tool calls degrade to cleanly separated Markdown
 * items inside the reasoning stream after their arguments/paths arrive.
 */

import { LlmError, ToolCallId } from '@deepseek-ai/dsh-llm'
import type { RequestMessage, StreamChunk, TokenUsage } from '@deepseek-ai/dsh-llm'
import type { AcpPromptResult, AcpSessionUpdate, AcpUsage } from './acp-client.ts'
import type { BridgeContent, BridgeToolResult } from './mcp-bridge.ts'
import {
  NATIVE_MIRROR_TOOL_NAME,
  type NativeMirrorArgs,
  type NativeMirrorOutput,
} from './native-mirror.ts'
import {
  boundToolOutput,
  classifyAgentNotice,
  describeNativeToolCall,
  extractToolUpdateOutput,
  isInternalMcpPlumbing,
  normalizeUsage,
  type ImageResolver,
  type NativeToolCallInfo,
} from './protocol.ts'

export interface Deferred<T> {
  readonly promise: Promise<T>
  resolve(value: T): void
  reject(error: Error): void
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  promise.catch(() => undefined)
  return { promise, resolve, reject }
}

class AsyncQueue<T> {
  private readonly items: T[] = []
  private readonly waiters: Array<(item: T) => void> = []

  push(item: T): void {
    const waiter = this.waiters.shift()
    if (waiter !== undefined) waiter(item)
    else this.items.push(item)
  }

  peek(): T | undefined {
    return this.items[0]
  }

  shift(): T | undefined {
    return this.items.shift()
  }

  take(signal?: AbortSignal): Promise<T | undefined> {
    if (this.items.length > 0) return Promise.resolve(this.items.shift()!)
    if (signal?.aborted === true) return Promise.resolve(undefined)
    return new Promise<T | undefined>((resolve) => {
      const onItem = (item: T): void => {
        signal?.removeEventListener('abort', onAbort)
        resolve(item)
      }
      const onAbort = (): void => {
        const idx = this.waiters.indexOf(onItem)
        if (idx >= 0) this.waiters.splice(idx, 1)
        resolve(undefined)
      }
      this.waiters.push(onItem)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
  }
}

export interface ParkedCall {
  readonly id: ToolCallId
  readonly name: string
  readonly argumentsJson: string
  readonly result: Deferred<BridgeToolResult>
}

export interface NativeMirrorCall {
  readonly id: ToolCallId
  readonly acpToolCallId: string
  readonly args: NativeMirrorArgs
  readonly argumentsJson: string
  readonly result: Deferred<NativeMirrorOutput>
  settled: boolean
}

type TurnEvent =
  | { kind: 'thought'; text: string }
  | { kind: 'text'; text: string }
  | { kind: 'park'; call: ParkedCall }
  | { kind: 'mirror'; call: NativeMirrorCall }
  | { kind: 'done'; result: AcpPromptResult }
  | { kind: 'error'; error: Error }

const TERMINAL_TOOL_STATUSES: ReadonlySet<string> = new Set([
  'completed',
  'failed',
  'refused',
  'cancelled',
  'canceled',
  'error',
])

function shortenMiddle(text: string, max: number): string {
  if (text.length <= max) return text
  const keepTail = Math.max(24, Math.floor(max * 0.55))
  const keepHead = Math.max(12, max - keepTail - 1)
  return `${text.slice(0, keepHead)}…${text.slice(text.length - keepTail)}`
}

function formatMarkdownTrace(info: NativeToolCallInfo): string {
  const { tool, command, detail } = info.args
  const body = command ?? detail
  if (body !== undefined && body.length > 0) {
    const clean = body.replace(/\s+/gu, ' ').trim()
    const clipped = command !== undefined
      ? (clean.length > 140 ? `${clean.slice(0, 139)}…` : clean)
      : shortenMiddle(clean, 96)
    return `\n\n- \`${tool}\` \`${clipped.replace(/`/g, "'")}\`\n\n`
  }
  return `\n\n- \`${tool}\`\n\n`
}

export interface AcpTurnOptions {
  readonly turnTag: string
  readonly sessionCwd: string | undefined
  readonly mirrorNativeTools: boolean
  readonly traceNativeTools: boolean
}

export class AcpTurn {
  private readonly events = new AsyncQueue<TurnEvent>()
  /** Supplemental MCP calls handed to DSH whose tool results have not returned yet. */
  readonly pendingCalls = new Map<string, ParkedCall>()
  /** Mirrored native calls handed to DSH whose `role: 'tool'` results have not returned yet. */
  readonly pendingMirrorCalls = new Map<string, NativeMirrorCall>()
  /** All mirrored native calls created in this turn, keyed by DSH `ToolCallId`. */
  readonly mirrorCalls = new Map<string, NativeMirrorCall>()
  /** Mirrored native calls keyed by ACP `toolCallId` for completion resolution. */
  private readonly mirrorByAcpId = new Map<string, NativeMirrorCall>()
  /** Native calls waiting for rich `rawInput` / `locations` before emitting a card/trace. */
  private readonly pendingDescriptions = new Map<string, NativeToolCallInfo>()
  /** ACP `toolCallId`s already emitted as a card or trace. */
  private readonly emittedToolIds = new Set<string>()
  /** ACP `toolCallId`s identified as internal MCP plumbing (filtered across follow-up updates). */
  private readonly ignoredToolIds = new Set<string>()
  /** All DSH `ToolCallId`s emitted by this turn (both MCP and mirrored native). */
  readonly issuedIds = new Set<string>()
  private nextCallSeq = 0
  private noticeHold = ''
  private latestUsage: AcpUsage | undefined
  private latestContextUsed: number | undefined
  private observedToolCalls = 0
  private dshSteps = 0
  private totalStreamedChars = 0
  finished = false
  abandoned = false
  produced = false

  constructor(private readonly options: AcpTurnOptions) {}

  hasPendingDshResults(): boolean {
    return this.pendingCalls.size > 0 || this.pendingMirrorCalls.size > 0
  }

  onUpdate(update: AcpSessionUpdate): void {
    if (this.abandoned) return

    if (update.sessionUpdate === 'usage_update') {
      if (update.usage !== undefined) this.latestUsage = update.usage
      if (typeof update.used === 'number' && Number.isFinite(update.used) && update.used > 0) {
        this.latestContextUsed = update.used
      }
      return
    }

    if (update.sessionUpdate === 'agent_thought_chunk') {
      const text = !Array.isArray(update.content) && update.content?.type === 'text'
        ? update.content.text
        : undefined
      if (text !== undefined && text.length > 0) {
        this.events.push({ kind: 'thought', text })
      }
      return
    }

    if (update.sessionUpdate === 'agent_message_chunk') {
      const text = !Array.isArray(update.content) && update.content?.type === 'text'
        ? update.content.text
        : undefined
      if (text !== undefined && text.length > 0) {
        this.ingestMessageText(text)
      }
      return
    }

    if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      this.handleNativeToolUpdate(update)
    }
  }

  park(name: string, args: Record<string, unknown>): ParkedCall {
    this.flushNoticeHold(false)
    this.flushPendingDescriptions()
    const id = ToolCallId(`agy_${this.options.turnTag}_${++this.nextCallSeq}`)
    const call: ParkedCall = {
      id,
      name,
      argumentsJson: JSON.stringify(args),
      result: deferred<BridgeToolResult>(),
    }
    this.issuedIds.add(id)
    this.events.push({ kind: 'park', call })
    return call
  }

  pushDone(result: AcpPromptResult): void {
    if (this.abandoned) return
    if (result.usage !== undefined) this.latestUsage = result.usage
    this.flushPendingDescriptions()
    this.flushNoticeHold(true)
    const status = result.stopReason === 'cancelled' ? 'cancelled' : 'completed'
    this.resolveAllMirrorCalls(status, status === 'cancelled' ? 'Request cancelled.' : 'Completed.')
    this.events.push({ kind: 'done', result })
  }

  pushError(error: Error): void {
    if (this.abandoned) return
    this.resolveAllMirrorCalls('failed', error.message)
    this.events.push({ kind: 'error', error })
  }

  abandon(reason: Error): void {
    if (this.abandoned) return
    this.abandoned = true
    this.finished = true
    for (const call of this.pendingCalls.values()) {
      call.result.reject(reason)
    }
    this.pendingCalls.clear()
    this.resolveAllMirrorCalls('cancelled', reason.message)
    this.pendingMirrorCalls.clear()
    this.events.push({ kind: 'error', error: reason })
  }

  /** Deliver DSH `role: 'tool'` results for parked MCP calls and/or completed mirror calls. */
  async deliverToolResults(
    messages: readonly RequestMessage[],
    imageResolver: ImageResolver | undefined,
  ): Promise<boolean> {
    if (!this.hasPendingDshResults()) return false
    const matchedMcp: Array<{ call: ParkedCall; message: Extract<RequestMessage, { role: 'tool' }> }> = []
    let matchedMirrors = 0

    for (const msg of messages) {
      if (msg.role !== 'tool') continue
      const mcpCall = this.pendingCalls.get(msg.toolCallId)
      if (mcpCall !== undefined) {
        matchedMcp.push({ call: mcpCall, message: msg })
        continue
      }
      if (this.pendingMirrorCalls.delete(msg.toolCallId)) {
        matchedMirrors += 1
      }
    }

    if (matchedMcp.length === 0 && matchedMirrors === 0) return false

    for (const { call, message } of matchedMcp) {
      this.pendingCalls.delete(call.id)
      const content: BridgeContent[] = []
      const textParts: string[] = []
      for (const block of message.content) {
        if (block.type === 'text' && block.text.length > 0) {
          textParts.push(block.text)
        } else if (block.type === 'image' && !block.offloaded && imageResolver !== undefined) {
          const resolved = await imageResolver(block)
          if (resolved !== undefined) {
            content.push({ type: 'image', data: resolved.data, mimeType: resolved.mimeType })
          }
        }
      }
      if (textParts.length > 0 || content.length === 0) {
        content.unshift({ type: 'text', text: boundToolOutput(textParts.join('\n')) })
      }
      call.result.resolve({
        content,
        ...(message.isError === true ? { isError: true } : {}),
      })
    }
    return true
  }

  /** Pump one DSH step until MCP/mirror tool calls park, the turn completes, or abort fires. */
  async *pumpStep(options: {
    signal?: AbortSignal | undefined
    parkSettleMs: number
    onCancel(): void
  }): AsyncGenerator<StreamChunk> {
    this.dshSteps += 1
    let stepStreamedChars = 0
    let blockIndex = 0
    let activeKind: 'reasoning' | 'text' | undefined
    let activeText = ''

    const closeActiveBlock = function* (): Generator<StreamChunk> {
      if (activeKind === undefined) return
      const kind = activeKind
      const text = activeText
      activeKind = undefined
      activeText = ''
      yield {
        type: 'block-end',
        index: blockIndex,
        block: kind === 'reasoning' ? { type: 'reasoning', text } : { type: 'text', text },
      }
      blockIndex += 1
    }

    const emitDelta = function* (kind: 'reasoning' | 'text', text: string): Generator<StreamChunk> {
      if (activeKind !== kind) {
        yield* closeActiveBlock()
        activeKind = kind
        activeText = ''
        yield { type: 'block-start', index: blockIndex, blockType: kind }
      }
      activeText += text
      yield kind === 'reasoning'
        ? { type: 'reasoning-delta', index: blockIndex, text }
        : { type: 'text-delta', index: blockIndex, text }
    }

    for (;;) {
      const event = await this.events.take(options.signal)
      if (event === undefined || options.signal?.aborted === true) {
        yield* closeActiveBlock()
        options.onCancel()
        this.abandon(new LlmError('Request aborted', 'ABORTED'))
        yield {
          type: 'finish',
          reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'Request aborted' } },
        }
        return
      }

      if (event.kind === 'thought') {
        this.produced = true
        stepStreamedChars += event.text.length
        this.totalStreamedChars += event.text.length
        yield* emitDelta('reasoning', event.text)
        continue
      }

      if (event.kind === 'text') {
        this.produced = true
        stepStreamedChars += event.text.length
        this.totalStreamedChars += event.text.length
        yield* emitDelta('text', event.text)
        continue
      }

      if (event.kind === 'park' || event.kind === 'mirror') {
        this.produced = true
        const mcpBatch: ParkedCall[] = event.kind === 'park' ? [event.call] : []
        const mirrorBatch: NativeMirrorCall[] = event.kind === 'mirror' ? [event.call] : []

        if (options.parkSettleMs > 0) {
          await sleep(options.parkSettleMs, options.signal)
          while (this.events.peek()?.kind === 'park' || this.events.peek()?.kind === 'mirror') {
            const next = this.events.shift()!
            if (next.kind === 'park') mcpBatch.push(next.call)
            else if (next.kind === 'mirror') mirrorBatch.push(next.call)
          }
        }

        yield* closeActiveBlock()

        for (const call of mirrorBatch) {
          this.pendingMirrorCalls.set(call.id, call)
          yield { type: 'block-start', index: blockIndex, blockType: 'tool-call' }
          yield {
            type: 'tool-call-delta',
            index: blockIndex,
            id: call.id,
            name: NATIVE_MIRROR_TOOL_NAME,
            argumentsDelta: call.argumentsJson,
          }
          yield {
            type: 'block-end',
            index: blockIndex,
            block: {
              type: 'tool-call',
              id: call.id,
              name: NATIVE_MIRROR_TOOL_NAME,
              arguments: call.argumentsJson,
            },
          }
          blockIndex += 1
        }

        for (const call of mcpBatch) {
          this.pendingCalls.set(call.id, call)
          yield { type: 'block-start', index: blockIndex, blockType: 'tool-call' }
          yield {
            type: 'tool-call-delta',
            index: blockIndex,
            id: call.id,
            name: call.name,
            argumentsDelta: call.argumentsJson,
          }
          yield {
            type: 'block-end',
            index: blockIndex,
            block: {
              type: 'tool-call',
              id: call.id,
              name: call.name,
              arguments: call.argumentsJson,
            },
          }
          blockIndex += 1
        }

        yield { type: 'finish', reason: { kind: 'tool-calls' } }
        return
      }

      if (event.kind === 'error') {
        yield* closeActiveBlock()
        this.finished = true
        throw event.error
      }

      if (event.kind === 'done') {
        yield* closeActiveBlock()
        this.finished = true
        const outputShare = this.dshSteps > 1
          ? (this.totalStreamedChars > 0 ? stepStreamedChars / this.totalStreamedChars : 0)
          : 1
        const usage: TokenUsage | undefined = normalizeUsage(this.latestUsage ?? event.result.usage, {
          contextUsed: this.latestContextUsed,
          internalCalls: this.observedToolCalls + 1,
          outputShare,
        })
        if (usage !== undefined) {
          yield { type: 'usage', usage }
        }
        if (event.result.stopReason === 'cancelled') {
          yield {
            type: 'finish',
            reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'ACP turn cancelled' } },
          }
          return
        }
        if (!this.produced) {
          throw new LlmError('Antigravity ACP returned an empty response', 'EMPTY_RESPONSE')
        }
        const kind = event.result.stopReason === 'max_tokens' ? 'max-tokens' : 'stop'
        yield { type: 'finish', reason: { kind } }
        return
      }
    }
  }

  private handleNativeToolUpdate(update: AcpSessionUpdate): void {
    const acpId = typeof update.toolCallId === 'string' && update.toolCallId.length > 0
      ? update.toolCallId
      : undefined
    if (acpId === undefined) return
    if (this.ignoredToolIds.has(acpId) || isInternalMcpPlumbing(update)) {
      this.ignoredToolIds.add(acpId)
      this.pendingDescriptions.delete(acpId)
      return
    }

    const status = typeof update.status === 'string' ? update.status.toLowerCase() : undefined
    const isTerminal = status !== undefined && TERMINAL_TOOL_STATUSES.has(status)

    if (!this.emittedToolIds.has(acpId)) {
      const incoming = describeNativeToolCall(update, this.options.sessionCwd)
      const existing = this.pendingDescriptions.get(acpId)
      const merged = mergeToolCallInfo(existing, incoming)
      if (merged !== undefined) {
        if (merged.hasRichDetail || isTerminal) {
          this.pendingDescriptions.delete(acpId)
          this.emitNativeTool(acpId, merged, isTerminal ? status : undefined, update)
        } else {
          this.pendingDescriptions.set(acpId, merged)
        }
      }
    } else if (isTerminal) {
      const mirror = this.mirrorByAcpId.get(acpId)
      if (mirror !== undefined && !mirror.settled) {
        const extracted = extractToolUpdateOutput(update)
        this.resolveMirror(mirror, status, extracted.output, extracted.exitCode)
      }
    }
  }

  private emitNativeTool(
    acpId: string,
    info: NativeToolCallInfo,
    terminalStatus: string | undefined,
    update: AcpSessionUpdate,
  ): void {
    this.emittedToolIds.add(acpId)
    this.observedToolCalls += 1
    this.flushNoticeHold(false)

    if (this.options.mirrorNativeTools) {
      const id = ToolCallId(`agy_${this.options.turnTag}_${++this.nextCallSeq}`)
      const call: NativeMirrorCall = {
        id,
        acpToolCallId: acpId,
        args: info.args,
        argumentsJson: JSON.stringify(info.args),
        result: deferred<NativeMirrorOutput>(),
        settled: false,
      }
      this.issuedIds.add(id)
      this.mirrorCalls.set(id, call)
      this.mirrorByAcpId.set(acpId, call)
      if (terminalStatus !== undefined) {
        const extracted = extractToolUpdateOutput(update)
        this.resolveMirror(call, terminalStatus, extracted.output, extracted.exitCode)
      }
      this.events.push({ kind: 'mirror', call })
      return
    }

    if (this.options.traceNativeTools) {
      this.events.push({ kind: 'thought', text: formatMarkdownTrace(info) })
    }
  }

  private flushPendingDescriptions(): void {
    for (const [acpId, info] of this.pendingDescriptions) {
      this.pendingDescriptions.delete(acpId)
      if (!this.emittedToolIds.has(acpId)) {
        this.emitNativeTool(acpId, info, undefined, { sessionUpdate: 'tool_call', toolCallId: acpId })
      }
    }
  }

  private resolveMirror(
    call: NativeMirrorCall,
    status: string,
    output?: string,
    exitCode?: number,
  ): void {
    if (call.settled) return
    call.settled = true
    const detail = call.args.command ?? call.args.detail
    const summary = detail !== undefined ? `${call.args.tool} (${detail}): ${status}` : `${call.args.tool}: ${status}`
    call.result.resolve({
      tool: call.args.tool,
      status,
      summary,
      ...(output !== undefined ? { output } : {}),
      ...(exitCode !== undefined ? { exitCode } : {}),
    })
  }

  private resolveAllMirrorCalls(status: string, summary: string): void {
    for (const call of this.mirrorCalls.values()) {
      if (!call.settled) {
        call.settled = true
        call.result.resolve({ tool: call.args.tool, status, summary })
      }
    }
  }

  private ingestMessageText(chunk: string): void {
    const candidate = this.noticeHold + chunk
    const verdict = classifyAgentNotice(candidate, false)
    switch (verdict.kind) {
      case 'hold':
        this.noticeHold = candidate
        return
      case 'drop':
        this.noticeHold = ''
        return
      case 'error':
        this.noticeHold = ''
        this.events.push({ kind: 'error', error: new LlmError(verdict.message, verdict.code) })
        return
      case 'emit':
        this.noticeHold = ''
        this.events.push({ kind: 'text', text: candidate })
        return
    }
  }

  private flushNoticeHold(final: boolean): void {
    if (this.noticeHold.length === 0) return
    const held = this.noticeHold
    this.noticeHold = ''
    const verdict = classifyAgentNotice(held, final)
    if (verdict.kind === 'drop') return
    if (verdict.kind === 'error') {
      this.events.push({ kind: 'error', error: new LlmError(verdict.message, verdict.code) })
      return
    }
    this.events.push({ kind: 'text', text: held })
  }
}

function mergeToolCallInfo(
  existing: NativeToolCallInfo | undefined,
  incoming: NativeToolCallInfo | undefined,
): NativeToolCallInfo | undefined {
  if (existing === undefined) return incoming
  if (incoming === undefined) return existing
  return {
    hasRichDetail: existing.hasRichDetail || incoming.hasRichDetail,
    args: {
      ...existing.args,
      ...incoming.args,
      tool: incoming.args.tool !== 'builtin' ? incoming.args.tool : existing.args.tool,
    },
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
