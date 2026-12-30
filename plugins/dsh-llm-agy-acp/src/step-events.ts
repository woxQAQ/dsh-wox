/**
 * Durable session event contract bridging Antigravity ACP native tool steps
 * and plan checklists onto DSH's session log for conversation panel rendering
 * (`src/client.js`) across both standard and PTC modes.
 */

import type { Session } from "@deepseek-ai/dsh-session";
import { appendPluginRecord } from "@deepseek-ai/dsh-session-store";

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

/** Strongly-typed durable session record emitted by Antigravity turns. */
export type AgySessionEvent =
  | { readonly type: typeof AGY_STEP_START_EVENT; readonly data: AgyStepStartPayload }
  | { readonly type: typeof AGY_STEP_END_EVENT; readonly data: AgyStepEndPayload }
  | {
      readonly type: typeof TODO_WRITE_EVENT;
      readonly data: { readonly todos: readonly AgyTodoItem[] };
    };

/**
 * Commit one Antigravity session record onto a live DSH `Session`.
 *
 * Unknown event types written via `session.append()` omit `ignorable: true` and
 * cause DSH's persistence reader (`validateStoredEvents`) to refuse reloading
 * the session log. Plugin-owned `plugin:llm-agy-acp/*` records therefore go
 * through `appendPluginRecord()`, which stamps `ignorable: true` on the durable
 * envelope, while known built-in events (`todo/write`) use `session.append()`.
 */
export function appendAgySessionEvent(session: Session, event: AgySessionEvent): void {
  if (event.type === AGY_STEP_START_EVENT) {
    appendPluginRecord(session, AGY_STEP_START_EVENT, event.data);
    return;
  }
  if (event.type === AGY_STEP_END_EVENT) {
    appendPluginRecord(session, AGY_STEP_END_EVENT, event.data);
    return;
  }
  if (typeof session.append === "function") {
    (session as unknown as { append(eventType: string, payload: unknown): unknown }).append(
      TODO_WRITE_EVENT,
      event.data,
    );
  }
}
