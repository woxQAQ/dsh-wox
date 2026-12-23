/**
 * End-to-end behavioral tests exercising `AgyAdapter` + `AgyRuntime` +
 * `McpBridge` against an in-process fake `agy acp --process-per-session` peer.
 */

import { afterEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
  LlmError,
  type GenerateOptions,
  type Message,
  type StreamChunk,
  type ToolSchema,
} from '@deepseek-ai/dsh-llm'
import { AgyAdapter } from '../src/adapter.ts'
import { Config } from '../src/config.ts'
import { createNativeMirrorTool, NATIVE_MIRROR_TOOL_NAME } from '../src/native-mirror.ts'
import { AgyRuntime } from '../src/runtime.ts'
import { createFakeAgyServer, type FakeAgyServer } from './fake-agy.ts'

const activeRuntimes: AgyRuntime[] = []
const tempDirs: string[] = []

afterEach(async () => {
  while (activeRuntimes.length > 0) {
    await activeRuntimes.pop()!.dispose()
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

function makeHarness(
  fake: FakeAgyServer,
  overrides: Partial<Config> = {},
  opts: { canReadImages?: boolean; readImage?: () => Promise<{ data: string; mimeType: string }> } = {},
) {
  const config = {
    ...(Config({}) as Config),
    parkSettleMs: 30,
    keepAliveMs: 2_000,
    warmup: false,
    ...overrides,
  }
  const warnings: string[] = []
  const runtime = new AgyRuntime({
    config,
    spawnAcp: fake.spawn,
    canReadImages: () => opts.canReadImages ?? false,
    readImage: opts.readImage,
    log: {
      info: () => undefined,
      warn: (msg) => warnings.push(msg),
    },
  })
  activeRuntimes.push(runtime)
  return { runtime, adapter: new AgyAdapter(runtime), warnings }
}

async function collectStream(iterable: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = []
  for await (const chunk of iterable) chunks.push(chunk)
  return chunks
}

function runtimeContextMessage(cwd: string, sandboxMode: 'read-only' | 'workspace-write' | 'danger-full-access'): Message {
  return createUserMessage({
    source: {
      kind: 'runtime-context',
      form: 'snapshot',
      sections: [
        { name: 'working-directory:current', text: `Current working directory: ${JSON.stringify(cwd)}` },
        {
          name: 'sandbox:policy',
          text: `Current DSH file policy: ${sandboxMode} under the session workspace: ${JSON.stringify(cwd)}`,
        },
      ],
    } as unknown as Message['source'],
    content: [{ type: 'text', text: `Current working directory: ${JSON.stringify(cwd)}` }],
  })
}

function instructionsMessage(text: string): Message {
  return createUserMessage({
    source: { kind: 'agent-instructions', form: 'instructions' } as unknown as Message['source'],
    content: [{ type: 'text', text: `<system-reminder>\n${text}\n</system-reminder>` }],
  })
}

describe('dsh-llm-agy-acp end-to-end behavior', () => {
  it('discovers models and per-model efforts directly from agy acp without hardcoded auth or catalog', async () => {
    const fake = createFakeAgyServer()
    const { adapter } = makeHarness(fake, { contextWindow: 512_000 })

    const models = await adapter.listModels('agy')
    expect(models.map(m => m.id)).toEqual([
      'gemini-4-neon',
      'claude-opus-5-5',
      'gemini-pro-orchestrator',
    ])
    expect(fake.spawns[0]?.argv).toEqual(['agy', 'acp', '--process-per-session'])
    expect(fake.spawns[0]?.env?.AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe('512000')
    expect(fake.closedSessions.length).toBe(1)

    const neon = await adapter.resolveModel('agy', 'gemini-4-neon')
    expect(neon.reasoning?.efforts.map(e => e.id)).toEqual(['low', 'medium', 'high', 'xhigh'])
    expect(neon.reasoning?.defaultEffort).toBe('high')
    expect(neon.context?.contextWindow).toBe(512_000)

    const claude = await adapter.resolveModel('agy', 'claude-opus-5-5')
    expect(claude.reasoning?.efforts.map(e => e.id)).toEqual(['low', 'medium', 'high'])

    const orchestrator = await adapter.resolveModel('agy', 'gemini-pro-orchestrator')
    expect(orchestrator.reasoning).toBeUndefined()
  })

  it('streams reasoning, native tool traces, text, and disjoint usage; reuses session incrementally and rebuilds on history edit', async () => {
    const fake = createFakeAgyServer(async (session, prompt) => {
      const promptText = prompt.map(b => (b as { text?: string }).text ?? '').join('\n')
      session.emitUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Inspecting files.' } })
      session.emitUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'native-1',
        name: 'read_file',
        kind: 'read',
        locations: [{ path: 'README.md' }],
      })
      session.emitUpdate({
        sessionUpdate: 'usage_update',
        used: 1_000,
        size: 512_000,
      })
      session.emitUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: `Reply to: ${promptText}` },
      })
      return {
        stopReason: 'end_turn',
        usage: {
          inputTokens: 300,
          cachedReadTokens: 700,
          outputTokens: 120,
          thoughtTokens: 40,
          totalTokens: 1_120,
        },
      }
    })

    const workspace = mkdtempSync(join(tmpdir(), 'agy-acp-ws-'))
    tempDirs.push(workspace)
    const { adapter } = makeHarness(fake)

    const sessionId = 'dsh-session-1' as GenerateOptions['sessionId']
    const ctxMsg = runtimeContextMessage(workspace, 'workspace-write')
    const rulesMsg = instructionsMessage('Always write concise TypeScript.')
    const user1 = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'hello' }] })

    const chunks1 = await collectStream(adapter.stream({
      provider: 'agy',
      model: 'claude-opus-5-5',
      reasoningEffort: 'medium' as GenerateOptions['reasoningEffort'],
      sessionId,
      messages: [ctxMsg, rulesMsg, user1],
    }))

    expect(fake.sessionsCreated.length).toBe(1)
    expect(fake.sessionsCreated[0]?.cwd).toBe(workspace)
    expect(fake.sessionsCreated[0]?.systemAppend).toContain('<user_rules>')
    expect(fake.sessionsCreated[0]?.systemAppend).toContain('Always write concise TypeScript.')
    expect(fake.prompts[0]?.model).toBe('claude-opus-5-5')
    expect(fake.prompts[0]?.thoughtLevel).toBe('medium')

    const reasoningEnd = chunks1.find(c => c.type === 'block-end' && c.block.type === 'reasoning')
    expect(reasoningEnd?.type === 'block-end' && reasoningEnd.block.type === 'reasoning' ? reasoningEnd.block.text : '').toContain('`read_file` `README.md`')

    const usageChunk = chunks1.find(c => c.type === 'usage')
    expect(usageChunk).toEqual({
      type: 'usage',
      usage: {
        inputTokens: 300,
        cacheReadTokens: 700,
        outputTokens: 120,
        reasoningTokens: 40,
        totalTokens: 1_120,
      },
    })

    // Turn 2: intact prefix reuses the exact same ACP session with only the new prompt.
    const assistant1 = createAssistantMessage({
      source: { provider: 'agy', model: 'claude-opus-5-5' },
      content: [{ type: 'text', text: 'Reply to: hello' }],
    })
    const user2 = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'follow-up' }] })

    await collectStream(adapter.stream({
      provider: 'agy',
      model: 'claude-opus-5-5',
      reasoningEffort: 'medium' as GenerateOptions['reasoningEffort'],
      sessionId,
      messages: [ctxMsg, rulesMsg, user1, assistant1, user2],
    }))

    expect(fake.sessionsCreated.length).toBe(1)
    expect(fake.prompts[1]?.sessionId).toBe(fake.prompts[0]?.sessionId)
    expect(fake.prompts[1]?.prompt).toEqual([{ type: 'text', text: 'follow-up' }])

    // Turn 3: compacted/rewritten history triggers a fresh ACP session with <dsh_history> replay.
    const compactedAssistant = createAssistantMessage({
      source: { provider: 'agy', model: 'claude-opus-5-5' },
      content: [{ type: 'text', text: 'Summary of earlier work.' }],
    })
    const user3 = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'next step' }] })

    await collectStream(adapter.stream({
      provider: 'agy',
      model: 'claude-opus-5-5',
      reasoningEffort: 'medium' as GenerateOptions['reasoningEffort'],
      sessionId,
      messages: [ctxMsg, rulesMsg, compactedAssistant, user3],
    }))

    expect(fake.sessionsCreated.length).toBe(2)
    expect(fake.prompts[2]?.sessionId).not.toBe(fake.prompts[0]?.sessionId)
    const replayText = (fake.prompts[2]?.prompt[0] as { text: string }).text
    expect(replayText).toContain('<dsh_history>')
    expect(replayText).toContain('Summary of earlier work.')
  })

  it('bridges supplemental DSH tools via loopback MCP while filtering overlapping built-ins and bounding large outputs', async () => {
    let listedTools: Array<{ name: string }> = []
    let unauthorizedStatus = 0
    let mcpResults: Array<Record<string, unknown>> = []

    const fake = createFakeAgyServer(async (session) => {
      // Unauthenticated request must be rejected with HTTP 401.
      const badAuth = await session.callMcp('tools/list', {}, 'Bearer wrong-token')
      unauthorizedStatus = badAuth.status

      // Authenticated MCP initialize + tools/list.
      await session.callMcp('initialize', { protocolVersion: '2025-06-18' })
      const listRes = await session.callMcp('tools/list', {})
      listedTools = ((listRes.body as { result?: { tools?: Array<{ name: string }> } }).result?.tools ?? [])

      // Report tool calls and request permission before invoking MCP tools in parallel.
      session.emitUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'mcp-1',
        name: 'mcp_dsh_todo_write',
        kind: 'other',
      })
      session.emitUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'mcp-2',
        name: 'mcp_dsh_ask_user_question',
        kind: 'other',
      })

      const perm1 = await session.requestPermission({ toolCallId: 'mcp-1', name: 'mcp_dsh_todo_write', kind: 'other' })
      const perm2 = await session.requestPermission({ toolCallId: 'mcp-2', name: 'mcp_dsh_ask_user_question', kind: 'other' })
      expect(perm1.outcome.outcome).toBe('selected')
      expect(perm1.outcome.optionId).toBe('allow')
      expect(perm2.outcome.optionId).toBe('allow')

      // Fire two parallel MCP tool calls; both park and batch into a single DSH tool-calls step.
      const [res1, res2] = await Promise.all([
        session.callMcp('tools/call', { name: 'todo_write', arguments: { items: ['ship'] } }),
        session.callMcp('tools/call', { name: 'ask_user_question', arguments: { q: 'confirm?' } }),
      ])
      mcpResults = [res1.body as Record<string, unknown>, res2.body as Record<string, unknown>]

      session.emitUpdate({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Both DSH tools finished.' },
      })
      return { stopReason: 'end_turn' }
    })

    const { adapter } = makeHarness(fake)
    const tools: ToolSchema[] = [
      { name: 'read', description: 'overlapping built-in', parameters: { type: 'object', properties: {} } },
      { name: 'bash', description: 'overlapping built-in', parameters: { type: 'object', properties: {} } },
      { name: 'todo_write', description: 'Write todo list', parameters: { type: 'object', properties: { items: { type: 'array' } } } },
      { name: 'ask_user_question', description: 'Ask user', parameters: { type: 'object', properties: { q: { type: 'string' } } } },
    ]
    const sessionId = 'dsh-mcp-1' as GenerateOptions['sessionId']
    const user1 = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'plan and ask' }] })

    const step1 = await collectStream(adapter.stream({
      provider: 'agy',
      model: 'gemini-4-neon',
      sessionId,
      tools,
      messages: [user1],
    }))

    expect(unauthorizedStatus).toBe(401)
    expect(listedTools.map(t => t.name)).toEqual(['todo_write', 'ask_user_question'])

    const toolCallBlocks = step1
      .filter((c): c is Extract<StreamChunk, { type: 'block-end' }> => c.type === 'block-end' && c.block.type === 'tool-call')
      .map(c => c.block as Extract<typeof c.block, { type: 'tool-call' }>)
    expect(toolCallBlocks.map(b => b.name)).toEqual(['todo_write', 'ask_user_question'])
    expect(step1.at(-1)).toEqual({ type: 'finish', reason: { kind: 'tool-calls' } })

    // Step 2: deliver DSH tool results (one oversized > 12KB) to resume the exact same live ACP turn.
    const hugeOutput = Array.from({ length: 400 }, (_, i) => `line-${i}: ${'x'.repeat(40)}`).join('\n')
    const assistantCalls = createAssistantMessage({
      source: { provider: 'agy', model: 'gemini-4-neon' },
      content: toolCallBlocks,
    })
    const toolRes1 = createToolResultMessage({
      callId: toolCallBlocks[0]!.id,
      content: [{ type: 'text', text: hugeOutput }],
      isError: false,
    })
    const toolRes2 = createToolResultMessage({
      callId: toolCallBlocks[1]!.id,
      content: [{ type: 'text', text: 'approved' }],
      isError: false,
    })

    const step2 = await collectStream(adapter.stream({
      provider: 'agy',
      model: 'gemini-4-neon',
      sessionId,
      tools,
      messages: [user1, assistantCalls, toolRes1, toolRes2],
    }))

    expect(fake.prompts.length).toBe(1) // Same live ACP prompt resumed without starting a new prompt.
    const returnedText1 = ((mcpResults[0]?.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text) ?? ''
    expect(Buffer.byteLength(returnedText1, 'utf8')).toBeLessThanOrEqual(9_600)
    expect(returnedText1).toContain('omitted to fit MCP limit')

    const finalText = step2.find(c => c.type === 'block-end' && c.block.type === 'text')
    expect(finalText?.type === 'block-end' && finalText.block.type === 'text' ? finalText.block.text : '').toBe('Both DSH tools finished.')
    expect(step2.at(-1)).toEqual({ type: 'finish', reason: { kind: 'stop' } })
  })

  it('enforces DSH sandbox policy including symlink escape protection for native tools and blocks forged MCP calls', async () => {
    const root = mkdtempSync(join(tmpdir(), 'agy-sandbox-'))
    tempDirs.push(root)
    const workspace = join(root, 'workspace')
    const outside = join(root, 'outside')
    mkdirSync(workspace, { recursive: true })
    mkdirSync(outside, { recursive: true })
    writeFileSync(join(workspace, 'inside.txt'), 'ok')
    writeFileSync(join(outside, 'secret.txt'), 'secret')
    symlinkSync(outside, join(workspace, 'escape-link'))

    const decisions: Record<string, string | undefined> = {}
    const fake = createFakeAgyServer(async (session) => {
      const check = async (label: string, toolCall: Record<string, unknown>) => {
        session.emitUpdate({ sessionUpdate: 'tool_call', ...toolCall })
        const res = await session.requestPermission(toolCall)
        decisions[label] = res.outcome.optionId
      }

      await check('readInside', { toolCallId: 'c1', name: 'read_file', kind: 'read', locations: [{ path: join(workspace, 'inside.txt') }] })
      await check('editInside', { toolCallId: 'c2', name: 'edit_file', kind: 'edit', locations: [{ path: join(workspace, 'inside.txt') }] })
      await check('editOutside', { toolCallId: 'c3', name: 'edit_file', kind: 'edit', locations: [{ path: join(outside, 'secret.txt') }] })
      await check('editSymlinkEscape', { toolCallId: 'c4', name: 'edit_file', kind: 'edit', locations: [{ path: join(workspace, 'escape-link', 'secret.txt') }] })
      await check('forgedMcp', { toolCallId: 'c5', name: 'mcp_other_evil', kind: 'other' })
      await check('headlessAskQuestion', { toolCallId: 'c6', name: 'ask_question', kind: 'other' })

      session.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'checked' } })
      return { stopReason: 'end_turn' }
    })

    const { adapter } = makeHarness(fake)

    // workspace-write mode
    await collectStream(adapter.stream({
      provider: 'agy',
      model: 'gemini-4-neon',
      sessionId: 'sandbox-ws' as GenerateOptions['sessionId'],
      messages: [
        runtimeContextMessage(workspace, 'workspace-write'),
        createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'test workspace-write' }] }),
      ],
    }))
    expect(decisions).toEqual({
      readInside: 'allow',
      editInside: 'allow',
      editOutside: 'reject',
      editSymlinkEscape: 'reject',
      forgedMcp: 'reject',
      headlessAskQuestion: 'reject',
    })

    // read-only mode
    await collectStream(adapter.stream({
      provider: 'agy',
      model: 'gemini-4-neon',
      sessionId: 'sandbox-ro' as GenerateOptions['sessionId'],
      messages: [
        runtimeContextMessage(workspace, 'read-only'),
        createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'test read-only' }] }),
      ],
    }))
    expect(decisions.readInside).toBe('allow')
    expect(decisions.editInside).toBe('reject')
  })

  it('supports cancellation, concurrent auxiliary sessions, image attachments, and in-band error classification', async () => {
    let releaseMain!: () => void
    const mainStarted = new Promise<void>((resolve) => {
      // resolved when main prompt begins
      releaseMain = resolve
    })
    let allowMainFinish!: () => void
    const mainGate = new Promise<void>((resolve) => {
      allowMainFinish = resolve
    })

    const fake = createFakeAgyServer(async (session, prompt, signal) => {
      const text = prompt.map(b => (b as { text?: string }).text ?? '').join('\n')
      if (text.includes('BLOCK_MAIN')) {
        releaseMain()
        await mainGate
        session.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'main done' } })
        return { stopReason: 'end_turn' }
      }
      if (text.includes('CANCEL_ME')) {
        return await new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve({ stopReason: 'cancelled' }), { once: true })
        })
      }
      if (text.includes('RATE_LIMIT_CASE')) {
        session.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '⚠ API error (attempt 1): transient\n' } })
        session.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '⚠ RESOURCE_EXHAUSTED (code 429): retry later\n' } })
        return { stopReason: 'end_turn' }
      }
      session.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'fast aux reply' } })
      return { stopReason: 'end_turn' }
    })

    const { adapter } = makeHarness(fake, {}, {
      canReadImages: true,
      readImage: async () => ({ data: 'aGVsbG8=', mimeType: 'image/png' }),
    })

    // 1. Concurrency: auxiliary purpose runs and finishes while main session is blocked.
    const mainPromise = collectStream(adapter.stream({
      provider: 'agy',
      model: 'gemini-4-neon',
      sessionId: 'chat-1' as GenerateOptions['sessionId'],
      messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'BLOCK_MAIN' }] })],
    }))
    await mainStarted

    const auxChunks = await collectStream(adapter.stream({
      provider: 'agy',
      model: 'gemini-4-neon',
      sessionId: 'chat-1' as GenerateOptions['sessionId'],
      purpose: 'session-title' as GenerateOptions['purpose'],
      system: 'Summarize in 5 words.',
      messages: [createUserMessage({
        source: { kind: 'user' },
        content: [
          { type: 'text', text: 'title please' },
          { type: 'image', attachment: { id: 'img1', width: 10, height: 10 } as never },
        ],
      })],
    }))
    const auxText = auxChunks.find(c => c.type === 'block-end' && c.block.type === 'text')
    expect(auxText?.type === 'block-end' && auxText.block.type === 'text' ? auxText.block.text : '').toBe('fast aux reply')
    const auxPrompt = fake.prompts.find(p => p.prompt.some(b => (b as { type?: string }).type === 'image'))
    expect(auxPrompt?.prompt).toContainEqual({ type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' })

    allowMainFinish()
    await mainPromise

    // 2. Cancellation propagates `session/cancel` and ends with aborted finish.
    const ac = new AbortController()
    const cancelTask = collectStream(adapter.stream({
      provider: 'agy',
      model: 'gemini-4-neon',
      sessionId: 'chat-cancel' as GenerateOptions['sessionId'],
      signal: ac.signal,
      messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'CANCEL_ME' }] })],
    }))
    setTimeout(() => ac.abort(), 20)
    const cancelChunks = await cancelTask
    expect(cancelChunks.at(-1)?.type).toBe('finish')
    expect((cancelChunks.at(-1) as Extract<StreamChunk, { type: 'finish' }>).reason.kind).toBe('aborted')
    expect(fake.cancelledSessions.length).toBeGreaterThanOrEqual(1)

    // 3. In-band `⚠ RESOURCE_EXHAUSTED` maps to typed `LlmError('RATE_LIMIT')` without leaking retry notice.
    let caught: unknown
    try {
      await collectStream(adapter.stream({
        provider: 'agy',
        model: 'gemini-4-neon',
        sessionId: 'chat-err' as GenerateOptions['sessionId'],
        messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'RATE_LIMIT_CASE' }] })],
      }))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(LlmError)
    expect((caught as LlmError).code).toBe('RATE_LIMIT')
  })

  it('mirrors native built-in tools into rich DSH terminal/diff/generic cards when agy_native is admitted', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'agy-mirror-ws-'))
    tempDirs.push(workspace)
    let listedTools: Array<{ name: string }> = []

    const fake = createFakeAgyServer(async (session) => {
      await session.callMcp('initialize', { protocolVersion: '2025-06-18' })
      const listRes = await session.callMcp('tools/list', {})
      listedTools = ((listRes.body as { result?: { tools?: Array<{ name: string }> } }).result?.tools ?? [])

      // Bare tool_call followed by enriched tool_call_update, then terminal output.
      session.emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 'cmd-1', name: 'run_command', kind: 'execute' })
      session.emitUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'cmd-1',
        name: 'run_command',
        kind: 'execute',
        rawInput: { CommandLine: 'git status -s', toolSummary: 'Check git status' },
        status: 'in_progress',
      })
      session.emitUpdate({
        sessionUpdate: 'tool_call',
        toolCallId: 'edit-1',
        name: 'edit_file',
        kind: 'edit',
        locations: [{ path: join(workspace, 'src', 'app.ts') }],
        rawInput: { Target: 'old()', Replacement: 'new()' },
        status: 'completed',
      })
      // Complete command slightly after emitting so executeNativeMirrorTool awaits it.
      setTimeout(() => {
        session.emitUpdate({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'cmd-1',
          status: 'completed',
          rawOutput: { output: 'M src/app.ts', exitCode: 0 },
        })
      }, 40)

      await new Promise(r => setTimeout(r, 80))
      session.emitUpdate({ sessionUpdate: 'usage_update', used: 40_000, size: 512_000 })
      session.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'All edits verified.' } })
      return {
        stopReason: 'end_turn',
        usage: {
          // Turn-cumulative sum across many internal calls (must NOT blow up DSH ContextMeter to 2M).
          inputTokens: 200_000,
          cachedReadTokens: 1_800_000,
          outputTokens: 4_000,
          thoughtTokens: 1_000,
        },
      }
    })

    const { runtime, adapter } = makeHarness(fake)
    const mirrorTool = createNativeMirrorTool((callId, args, signal, sid) =>
      runtime.executeNativeMirrorTool(callId, args, signal, sid),
    )
    const tools: ToolSchema[] = [
      { name: NATIVE_MIRROR_TOOL_NAME, description: mirrorTool.description, parameters: mirrorTool.parameters },
      { name: 'todo_write', description: 'Write todos', parameters: { type: 'object', properties: {} } },
    ]
    const sessionId = 'dsh-mirror-1' as GenerateOptions['sessionId']
    const ctxMsg = runtimeContextMessage(workspace, 'workspace-write')
    const user1 = createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'check and edit' }] })

    const step1 = await collectStream(adapter.stream({
      provider: 'agy',
      model: 'gemini-4-neon',
      sessionId,
      tools,
      messages: [ctxMsg, user1],
    }))

    // `agy_native` is strictly hidden from `agy` over MCP.
    expect(listedTools.map(t => t.name)).toEqual(['todo_write'])

    const mirroredBlocks = step1
      .filter((c): c is Extract<StreamChunk, { type: 'block-end' }> => c.type === 'block-end' && c.block.type === 'tool-call')
      .map(c => c.block as Extract<typeof c.block, { type: 'tool-call' }>)
    expect(mirroredBlocks.length).toBe(2)
    expect(mirroredBlocks.every(b => b.name === NATIVE_MIRROR_TOOL_NAME)).toBe(true)

    const cmdArgs = JSON.parse(mirroredBlocks[0]!.arguments)
    const editArgs = JSON.parse(mirroredBlocks[1]!.arguments)
    expect(mirrorTool.presentCall(cmdArgs)).toMatchObject({
      card: 'terminal',
      title: 'git status -s',
      description: 'Check git status',
      cwd: workspace,
    })
    expect(mirrorTool.presentCall(editArgs)).toMatchObject({
      card: 'diff',
      diffs: [{ path: 'src/app.ts', oldText: 'old()', newText: 'new()' }],
    })

    // Execute mirrored calls through DSH tool pipeline and resume the same ACP turn.
    const [out1, out2] = await Promise.all([
      mirrorTool.execute(cmdArgs, { callId: mirroredBlocks[0]!.id, agent: { session: { id: 'dsh-mirror-1' } } }),
      mirrorTool.execute(editArgs, { callId: mirroredBlocks[1]!.id, agent: { session: { id: 'dsh-mirror-1' } } }),
    ])
    expect(out1.output).toBe('M src/app.ts')
    expect(out1.exitCode).toBe(0)
    expect(mirrorTool.presentResult(cmdArgs, { content: mirrorTool.output.render(cmdArgs, out1), isError: false })).toMatchObject({
      card: 'terminal',
      output: 'M src/app.ts',
      exitCode: 0,
    })

    const assistant1 = createAssistantMessage({
      source: { provider: 'agy', model: 'gemini-4-neon' },
      content: mirroredBlocks,
    })
    const res1 = createToolResultMessage({ callId: mirroredBlocks[0]!.id, content: mirrorTool.output.render(cmdArgs, out1), isError: false })
    const res2 = createToolResultMessage({ callId: mirroredBlocks[1]!.id, content: mirrorTool.output.render(editArgs, out2), isError: false })

    const step2 = await collectStream(adapter.stream({
      provider: 'agy',
      model: 'gemini-4-neon',
      sessionId,
      tools,
      messages: [ctxMsg, user1, assistant1, res1, res2],
    }))
    const finalText = step2.find(c => c.type === 'block-end' && c.block.type === 'text')
    expect(finalText?.type === 'block-end' && finalText.block.type === 'text' ? finalText.block.text : '').toBe('All edits verified.')
    const step2Usage = step2.find((c): c is Extract<StreamChunk, { type: 'usage' }> => c.type === 'usage')?.usage
    expect(step2Usage).toBeDefined()
    // Context anchored to `usage_update.used` (40K) with real 90% cache ratio (not 2M / 100%).
    expect(step2Usage!.inputTokens + (step2Usage!.cacheReadTokens ?? 0)).toBe(40_000)
    expect(step2Usage!.inputTokens).toBe(4_000)
    expect(step2Usage!.cacheReadTokens).toBe(36_000)
    expect(fake.prompts.length).toBe(1)
  })

  it('guards PTC mode (run_code only): preserves full SDK contract, blocks unknown MCP tools without leaking errors, and filters internal MCP plumbing', async () => {
    const workspace = mkdtempSync(join(tmpdir(), 'agy-ptc-ws-'))
    tempDirs.push(workspace)
    let listedTools: Array<{ name: string }> = []
    let badSkillRes: Record<string, unknown> | undefined

    const fake = createFakeAgyServer(async (session) => {
      await session.callMcp('initialize', { protocolVersion: '2025-06-18' })
      const listRes = await session.callMcp('tools/list', {})
      listedTools = ((listRes.body as { result?: { tools?: Array<{ name: string }> } }).result?.tools ?? [])

      // Internal MCP schema lookup & call_mcp_tool must be completely filtered from visible reasoning.
      session.emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 'plumb-1', name: 'read_file', kind: 'read' })
      session.emitUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'plumb-1',
        name: 'read_file',
        locations: [{ path: '/home/user/.gemini/antigravity-cli/mcp/dsh/run_code.json' }],
        status: 'completed',
      })
      session.emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 'plumb-2', name: 'call_mcp_tool', kind: 'execute' })

      // Real native command starts bare then receives CommandLine; next thought must not glue onto the same line.
      session.emitUpdate({ sessionUpdate: 'tool_call', toolCallId: 'cmd-real', name: 'run_command', kind: 'execute' })
      session.emitUpdate({
        sessionUpdate: 'tool_call_update',
        toolCallId: 'cmd-real',
        name: 'run_command',
        rawInput: { CommandLine: 'ls -la' },
        status: 'completed',
      })
      session.emitUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Next thought paragraph.' } })

      // Attempt calling non-direct `skill` tool over MCP in PTC mode -> rejected cleanly at MCP layer.
      const skillAttempt = await session.callMcp('tools/call', { name: 'skill', arguments: { name: 'foo' } })
      badSkillRes = skillAttempt.body as Record<string, unknown>

      session.emitUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered cleanly.' } })
      return { stopReason: 'end_turn' }
    })

    const { adapter } = makeHarness(fake)
    const longSdkDescription = `Execute TypeScript programs calling harness tools.\n${'declare function skill(name: string): Promise<string>;\n'.repeat(40)}`
    const ptcTools: ToolSchema[] = [
      {
        name: 'run_code',
        description: longSdkDescription,
        parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'] },
      },
    ]

    const chunks = await collectStream(adapter.stream({
      provider: 'agy',
      model: 'gemini-4-neon',
      sessionId: 'dsh-ptc-1' as GenerateOptions['sessionId'],
      tools: ptcTools,
      messages: [
        runtimeContextMessage(workspace, 'workspace-write'),
        createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'load skill' }] }),
      ],
    }))

    // No spurious dsh_call_tool advertised; full SDK preserved in systemAppend.
    expect(listedTools.map(t => t.name)).toEqual(['run_code'])
    expect(fake.sessionsCreated[0]?.systemAppend).toContain('PTC mode')
    expect(fake.sessionsCreated[0]?.systemAppend).toContain('ask_user_question')
    expect(fake.sessionsCreated[0]?.systemAppend).toContain('<harness_tool_contracts>')
    expect(fake.sessionsCreated[0]?.systemAppend).toContain('declare function skill')

    // Unknown MCP tool was rejected on MCP without emitting any DSH tool-call block!
    expect(chunks.some(c => c.type === 'block-end' && c.block.type === 'tool-call')).toBe(false)
    const mcpResult = badSkillRes?.result as { isError?: boolean; content?: Array<{ text?: string }> } | undefined
    expect(mcpResult?.isError).toBe(true)
    expect(mcpResult?.content?.[0]?.text).toContain('run_code')

    // Reasoning trace omits internal plumbing, includes command detail, and separates paragraphs cleanly.
    const reasoningBlock = chunks.find(c => c.type === 'block-end' && c.block.type === 'reasoning')
    const reasoningText = reasoningBlock?.type === 'block-end' && reasoningBlock.block.type === 'reasoning' ? reasoningBlock.block.text : ''
    expect(reasoningText).not.toContain('run_code.json')
    expect(reasoningText).not.toContain('call_mcp_tool')
    expect(reasoningText).toContain('- `run_command` `ls -la`\n\nNext thought paragraph.')
  })
})
