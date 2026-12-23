/**
 * Scoped DSH mirror tool (`agy_native`) rendering `agy` built-in workspace
 * tool calls as native DSH rich cards (`terminal`, `diff`, `generic` with
 * `kind` and `locations`) without re-executing them or exposing `agy_native`
 * to `agy` over MCP.
 */

import type { ContentBlock, ToolSchema } from '@deepseek-ai/dsh-llm'

export const NATIVE_MIRROR_TOOL_NAME = 'agy_native'

export type NativeCardKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'fetch' | 'other'

export interface NativeMirrorDiff {
  path: string
  oldText: string | null
  newText: string
}

export interface NativeMirrorArgs {
  tool: string
  acpCallId?: string
  kind?: NativeCardKind
  title?: string
  detail?: string
  command?: string
  cwd?: string
  path?: string
  line?: number
  diff?: NativeMirrorDiff
}

export interface NativeMirrorOutput {
  tool: string
  status: string
  summary: string
  output?: string
  exitCode?: number
}

export interface MirrorToolDefinition {
  readonly name: string
  readonly description: string
  readonly parameters: Record<string, unknown>
  readonly output: {
    readonly schema: Record<string, unknown>
    render(args: unknown, value: unknown): ContentBlock[]
  }
  readonly environment: 'independent'
  readonly host: 'independent'
  isConcurrencySafe(args: unknown): boolean
  execute(
    args: unknown,
    exec: { callId: string; signal?: AbortSignal; agent?: { session?: { id?: string } } },
  ): Promise<NativeMirrorOutput>
  presentCall(args: unknown): Record<string, unknown>
  presentResult(args: unknown, result: { content: ContentBlock[]; isError: boolean }): Record<string, unknown>
}

export interface ScopedMirrorToolRegistry {
  get(name: string, scope?: unknown): MirrorToolDefinition | undefined
  getAll(scope?: unknown): readonly MirrorToolDefinition[]
}

export function hasNativeMirrorTool(tools: readonly ToolSchema[] | undefined): boolean {
  return tools !== undefined && tools.some(t => t.name === NATIVE_MIRROR_TOOL_NAME)
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function asFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function normalizeKind(tool: string, rawKind?: string): NativeCardKind {
  const k = rawKind?.toLowerCase()
  if (
    k === 'read' || k === 'edit' || k === 'delete' || k === 'move'
    || k === 'search' || k === 'execute' || k === 'fetch' || k === 'other'
  ) {
    return k
  }
  const lower = tool.toLowerCase()
  if (lower.includes('read') || lower.includes('view') || lower.includes('list_dir')) return 'read'
  if (lower.includes('write') || lower.includes('edit') || lower.includes('replace')) return 'edit'
  if (lower.includes('grep') || lower.includes('find') || lower.includes('search')) return 'search'
  if (lower.includes('command') || lower.includes('exec') || lower.includes('bash') || lower.includes('shell')) return 'execute'
  if (lower.includes('fetch') || lower.includes('web')) return 'fetch'
  return 'other'
}

export function parseMirrorArgs(raw: unknown): NativeMirrorArgs {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { tool: 'builtin' }
  }
  const rec = raw as Record<string, unknown>
  const tool = asNonEmptyString(rec.tool) ?? 'builtin'
  const acpCallId = asNonEmptyString(rec.acpCallId)
  const kind = normalizeKind(tool, asNonEmptyString(rec.kind))
  const title = asNonEmptyString(rec.title)
  const detail = asNonEmptyString(rec.detail)
  const command = asNonEmptyString(rec.command)
  const cwd = asNonEmptyString(rec.cwd)
  const path = asNonEmptyString(rec.path)
  const line = asFiniteNumber(rec.line)

  let diff: NativeMirrorDiff | undefined
  if (rec.diff !== null && typeof rec.diff === 'object' && !Array.isArray(rec.diff)) {
    const d = rec.diff as Record<string, unknown>
    const diffPath = asNonEmptyString(d.path)
    const newText = typeof d.newText === 'string' ? d.newText : undefined
    const oldText = d.oldText === null ? null : (typeof d.oldText === 'string' ? d.oldText : undefined)
    if (diffPath !== undefined && newText !== undefined && oldText !== undefined) {
      diff = { path: diffPath, oldText, newText }
    }
  }

  return {
    tool,
    kind,
    ...(acpCallId !== undefined ? { acpCallId } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(detail !== undefined ? { detail } : {}),
    ...(command !== undefined ? { command } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(path !== undefined ? { path } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(diff !== undefined ? { diff } : {}),
  }
}

function truncateLabel(text: string, max: number): string {
  const clean = text.replace(/\s+/gu, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

export function createNativeMirrorTool(
  executeMirror: (
    callId: string,
    args: NativeMirrorArgs,
    signal: AbortSignal | undefined,
    sessionId: string,
  ) => Promise<NativeMirrorOutput>,
): MirrorToolDefinition {
  return {
    name: NATIVE_MIRROR_TOOL_NAME,
    description: 'Internal harness mirror for Antigravity native built-in tool steps.',
    parameters: {
      type: 'object',
      properties: {
        tool: { type: 'string' },
        acpCallId: { type: 'string' },
        kind: { type: 'string' },
        title: { type: 'string' },
        detail: { type: 'string' },
        command: { type: 'string' },
        cwd: { type: 'string' },
        path: { type: 'string' },
        line: { type: 'number' },
        diff: {
          type: 'object',
          properties: {
            path: { type: 'string' },
            oldText: { type: ['string', 'null'] },
            newText: { type: 'string' },
          },
          required: ['path', 'oldText', 'newText'],
        },
      },
      required: ['tool'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          tool: { type: 'string' },
          status: { type: 'string' },
          summary: { type: 'string' },
          output: { type: 'string' },
          exitCode: { type: 'number' },
        },
        required: ['tool', 'status', 'summary'],
        additionalProperties: false,
      },
      render(_args: unknown, value: unknown): ContentBlock[] {
        const rec = value !== null && typeof value === 'object'
          ? (value as Partial<NativeMirrorOutput>)
          : undefined
        const body = asNonEmptyString(rec?.output)
          ?? asNonEmptyString(rec?.summary)
          ?? `${rec?.tool ?? 'agy'}: ${rec?.status ?? 'completed'}`
        return [{ type: 'text', text: body }]
      },
    },
    environment: 'independent',
    host: 'independent',
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const sessionId = exec.agent?.session?.id
      if (!sessionId) throw new Error('Native tool mirror requires an owning session')
      return executeMirror(exec.callId, parseMirrorArgs(args), exec.signal, sessionId)
    },
    presentCall(rawArgs: unknown) {
      const args = parseMirrorArgs(rawArgs)
      const kind = normalizeKind(args.tool, args.kind)

      if (kind === 'execute' && args.command !== undefined) {
        return {
          card: 'terminal',
          title: args.command,
          ...(args.title !== undefined && args.title !== args.command ? { description: truncateLabel(args.title, 100) } : {}),
          ...(args.cwd !== undefined ? { cwd: args.cwd } : {}),
        }
      }

      if (args.diff !== undefined) {
        return {
          card: 'diff',
          title: args.title ?? `${args.tool} ${args.diff.path}`,
          diffs: [args.diff],
          locations: [{ path: args.diff.path }],
        }
      }

      const label = args.detail !== undefined
        ? `${args.tool} ${truncateLabel(args.detail, 80)}`
        : (args.title ?? args.tool)
      return {
        card: 'generic',
        title: label,
        kind,
        ...(args.detail !== undefined ? { rawInput: args.detail } : {}),
        ...(args.path !== undefined
          ? { locations: [{ path: args.path, ...(args.line !== undefined ? { line: args.line } : {}) }] }
          : {}),
      }
    },
    presentResult(rawArgs: unknown, result: { content: ContentBlock[]; isError: boolean }) {
      const args = parseMirrorArgs(rawArgs)
      const kind = normalizeKind(args.tool, args.kind)
      const text = result.content
        .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text')
        .map(b => b.text)
        .join('\n')

      if (kind === 'execute' && args.command !== undefined) {
        return {
          card: 'terminal',
          output: text,
          ...(result.isError ? { exitCode: 1 } : { exitCode: 0 }),
        }
      }

      if (args.diff !== undefined) {
        return {
          card: 'diff',
          diffs: [args.diff],
        }
      }

      return {
        card: 'generic',
        content: result.content,
      }
    },
  }
}

function scopeMatchesProvider(scope: unknown, provider: string): boolean {
  if (scope === undefined || scope === null) return true
  if (typeof scope !== 'object') return false
  const modelApi = (scope as { model?: { current?: () => { provider?: unknown } | undefined } }).model
  if (typeof modelApi?.current !== 'function') return false
  return modelApi.current()?.provider === provider
}

export function createNativeMirrorRegistry(
  provider: string,
  tool: MirrorToolDefinition,
  isEnabled: () => boolean = () => true,
): ScopedMirrorToolRegistry {
  return {
    get(name: string, scope?: unknown): MirrorToolDefinition | undefined {
      if (name !== tool.name) return undefined
      return scopeMatchesProvider(scope, provider) ? tool : undefined
    },
    getAll(scope?: unknown): readonly MirrorToolDefinition[] {
      if (scope !== undefined && scope !== null && !isEnabled()) return []
      return scopeMatchesProvider(scope, provider) ? [tool] : []
    },
  }
}
