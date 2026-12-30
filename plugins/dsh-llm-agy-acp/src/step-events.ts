/**
 * Session event contract bridging Antigravity ACP native tool steps and plan
 * checklists onto DSH's durable session log for first-class rendering in the
 * conversation panel (in both standard and PTC modes).
 */

import type { Session } from "@deepseek-ai/dsh-session";
import { appendPluginRecord } from "@deepseek-ai/dsh-session-store";
import type { AcpSessionUpdate } from "./acp-client.ts";

export const AGY_STEP_START_EVENT = "plugin:llm-agy-acp/step-start";
export const AGY_STEP_END_EVENT = "plugin:llm-agy-acp/step-end";
export const TODO_WRITE_EVENT = "todo/write";

export type AgySessionEventType =
  | typeof AGY_STEP_START_EVENT
  | typeof AGY_STEP_END_EVENT
  | typeof TODO_WRITE_EVENT;

declare module "@deepseek-ai/dsh-session/types" {
  interface PluginRecordMap {
    /** Native Antigravity built-in tool step opened during an ACP turn. */
    "plugin:llm-agy-acp/step-start": AgyStepStartPayload;
    /** Terminal settlement for a native Antigravity tool step. */
    "plugin:llm-agy-acp/step-end": AgyStepEndPayload;
  }
}

export type AgyStepKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "fetch"
  | "other";
export type AgyStepStatus = "running" | "completed" | "failed" | "cancelled";

export interface AgyStepDiff {
  readonly path: string;
  readonly oldText: string | null;
  readonly newText: string;
}

export interface AgyStepDetail {
  readonly tool: string;
  readonly acpCallId?: string;
  readonly kind?: AgyStepKind;
  readonly title?: string;
  readonly detail?: string;
  readonly command?: string;
  readonly cwd?: string;
  readonly path?: string;
  readonly line?: number;
  readonly diff?: AgyStepDiff;
  readonly diffs?: readonly AgyStepDiff[];
}

export interface AgyStepStartPayload extends AgyStepDetail {
  readonly stepId: string;
  readonly status: AgyStepStatus;
  readonly output?: string;
  readonly exitCode?: number;
}

export interface AgyStepEndPayload {
  readonly stepId: string;
  readonly status: Exclude<AgyStepStatus, "running">;
  readonly title?: string;
  readonly detail?: string;
  readonly command?: string;
  readonly cwd?: string;
  readonly path?: string;
  readonly line?: number;
  readonly diff?: AgyStepDiff;
  readonly diffs?: readonly AgyStepDiff[];
  readonly output?: string;
  readonly exitCode?: number;
}

export interface AgyTodoItem {
  readonly content: string;
  readonly status: "pending" | "in_progress" | "completed";
}

export type SessionEventAppender = (
  sessionId: string,
  type: AgySessionEventType,
  data: Record<string, unknown>,
) => void;

/**
 * Commit one Antigravity session event onto a live DSH `Session`.
 *
 * Unknown event types written via `session.append()` omit `ignorable: true` and
 * cause DSH's persistence reader (`validateStoredEvents`) to refuse reloading
 * the session log. Plugin-owned `plugin:llm-agy-acp/*` records therefore go
 * through `appendPluginRecord()`, which stamps `ignorable: true` on the durable
 * envelope, while known built-in events (`todo/write`) use `session.append()`.
 */
export function appendAgySessionEvent(
  session: Session,
  type: AgySessionEventType,
  data: Record<string, unknown>,
): void {
  if (type === AGY_STEP_START_EVENT) {
    appendPluginRecord(session, AGY_STEP_START_EVENT, data as unknown as AgyStepStartPayload);
    return;
  }
  if (type === AGY_STEP_END_EVENT) {
    appendPluginRecord(session, AGY_STEP_END_EVENT, data as unknown as AgyStepEndPayload);
    return;
  }
  if (type === TODO_WRITE_EVENT && typeof session.append === "function") {
    (session as unknown as { append(eventType: string, payload: unknown): unknown }).append(
      TODO_WRITE_EVENT,
      data,
    );
  }
}

/** Normalize an ACP terminal tool status string into our closed step status union. */
export function normalizeStepStatus(
  rawStatus: string | undefined,
): Exclude<AgyStepStatus, "running"> {
  const lower = rawStatus?.toLowerCase();
  if (lower === "failed" || lower === "error" || lower === "refused") return "failed";
  if (lower === "cancelled" || lower === "canceled") return "cancelled";
  return "completed";
}

/** Map ACP `plan` entries onto DSH's native `todo/write` checklist items. */
export function parsePlanTodos(update: AcpSessionUpdate): AgyTodoItem[] | undefined {
  if (update.sessionUpdate !== "plan" || !Array.isArray(update.entries)) return undefined;
  const todos: AgyTodoItem[] = [];
  for (const entry of update.entries) {
    if (entry === null || typeof entry !== "object") continue;
    const content = typeof entry.content === "string" ? entry.content.trim() : "";
    if (content.length === 0) continue;
    const raw = typeof entry.status === "string" ? entry.status.toLowerCase() : "pending";
    const status: AgyTodoItem["status"] =
      raw === "completed" || raw === "done"
        ? "completed"
        : raw === "in_progress" || raw === "in-progress" || raw === "running"
          ? "in_progress"
          : "pending";
    todos.push({ content, status });
  }
  return todos;
}
