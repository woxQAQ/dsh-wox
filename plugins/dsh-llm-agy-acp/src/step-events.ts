/**
 * Session event contract bridging Antigravity ACP native tool steps and plan
 * checklists onto DSH's durable session log for first-class rendering in the
 * conversation panel (in both standard and PTC modes).
 */

import type { AcpSessionUpdate } from './acp-client.ts'

export const AGY_STEP_START_EVENT = 'agy/step-start'
export const AGY_STEP_END_EVENT = 'agy/step-end'
export const TODO_WRITE_EVENT = 'todo/write'

export type AgyStepKind = 'read' | 'edit' | 'delete' | 'move' | 'search' | 'execute' | 'fetch' | 'other'
export type AgyStepStatus = 'running' | 'completed' | 'failed' | 'cancelled'

export interface AgyStepDiff {
  readonly path: string
  readonly oldText: string | null
  readonly newText: string
}

export interface AgyStepDetail {
  readonly tool: string
  readonly acpCallId?: string
  readonly kind?: AgyStepKind
  readonly title?: string
  readonly detail?: string
  readonly command?: string
  readonly cwd?: string
  readonly path?: string
  readonly line?: number
  readonly diff?: AgyStepDiff
}

export interface AgyStepStartPayload extends AgyStepDetail {
  readonly stepId: string
  readonly status: AgyStepStatus
  readonly output?: string
  readonly exitCode?: number
}

export interface AgyStepEndPayload {
  readonly stepId: string
  readonly status: Exclude<AgyStepStatus, 'running'>
  readonly title?: string
  readonly detail?: string
  readonly command?: string
  readonly cwd?: string
  readonly path?: string
  readonly line?: number
  readonly diff?: AgyStepDiff
  readonly output?: string
  readonly exitCode?: number
}

export interface AgyTodoItem {
  readonly content: string
  readonly status: 'pending' | 'in_progress' | 'completed'
}

export type SessionEventAppender = (
  sessionId: string,
  type: string,
  data: Record<string, unknown>,
) => void

/** Normalize an ACP terminal tool status string into our closed step status union. */
export function normalizeStepStatus(rawStatus: string | undefined): Exclude<AgyStepStatus, 'running'> {
  const lower = rawStatus?.toLowerCase()
  if (lower === 'failed' || lower === 'error' || lower === 'refused') return 'failed'
  if (lower === 'cancelled' || lower === 'canceled') return 'cancelled'
  return 'completed'
}

/** Map ACP `plan` entries onto DSH's native `todo/write` checklist items. */
export function parsePlanTodos(update: AcpSessionUpdate): AgyTodoItem[] | undefined {
  if (update.sessionUpdate !== 'plan' || !Array.isArray(update.entries)) return undefined
  const todos: AgyTodoItem[] = []
  for (const entry of update.entries) {
    if (entry === null || typeof entry !== 'object') continue
    const content = typeof entry.content === 'string' ? entry.content.trim() : ''
    if (content.length === 0) continue
    const raw = typeof entry.status === 'string' ? entry.status.toLowerCase() : 'pending'
    const status: AgyTodoItem['status'] = raw === 'completed' || raw === 'done'
      ? 'completed'
      : (raw === 'in_progress' || raw === 'in-progress' || raw === 'running' ? 'in_progress' : 'pending')
    todos.push({ content, status })
  }
  return todos
}
