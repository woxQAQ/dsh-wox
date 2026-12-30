/**
 * Pure Deliverables review address parser and fetch-once HTTP cache.
 * Kept React-free so protocol/caching logic stays decoupled from UI rendering.
 */

import type { SessionId } from "@deepseek-ai/dsh-session/types";
import type {
  WorkspaceChangesSummary,
  WorkspaceFileDiff,
} from "@deepseek-ai/dsh-workspace-changes/types";

export const DELIVERABLES_TAB_KEY = "@deepseek-ai/dsh-client-ui-deliverables";
export const DIFF_FAST_SLOT_PRIORITY = -10;

const REVIEW_ADDRESS_PREFIX = "dsh-resource://changes-review/session/";

export type ChangesSummary = Pick<
  WorkspaceChangesSummary,
  "turn" | "cwd" | "files" | "total" | "added" | "deleted"
>;
export type SummaryState = ChangesSummary | "loading" | "missing" | "error";
export type DiffState = WorkspaceFileDiff | "loading" | "missing" | "error";

export interface ReviewCoordinates {
  readonly sessionId: SessionId;
  readonly seq: number;
  readonly turn: number;
}

export function parseChangesReviewAddress(address: string): ReviewCoordinates | undefined {
  if (!address.startsWith(REVIEW_ADDRESS_PREFIX)) return undefined;
  const parts = address.slice(REVIEW_ADDRESS_PREFIX.length).split("/");
  if (parts.length !== 3) return undefined;
  const [rawSession, rawSeq, rawTurn] = parts as [string, string, string];
  if (rawSession === "" || !/^\d+$/.test(rawSeq) || !/^[1-9]\d*$/.test(rawTurn)) return undefined;
  try {
    return {
      sessionId: decodeURIComponent(rawSession) as SessionId,
      seq: Number(rawSeq),
      turn: Number(rawTurn),
    };
  } catch {
    return undefined;
  }
}

function summaryUrl(sessionId: SessionId, seq: number): string {
  return `api/changes.summary?${new URLSearchParams({ sessionId, seq: String(seq) })}`;
}

function diffUrl(sessionId: SessionId, seq: number, index: number): string {
  return `api/changes.diff?${new URLSearchParams({ sessionId, seq: String(seq), index: String(index) })}`;
}

function openUrl(sessionId: SessionId, seq: number, index: number): string {
  return `api/changes.open?${new URLSearchParams({ sessionId, seq: String(seq), index: String(index) })}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSummary(value: unknown): value is ChangesSummary {
  if (!isRecord(value)) return false;
  return (
    typeof value.turn === "number" && typeof value.cwd === "string" && Array.isArray(value.files)
  );
}

function isDiff(value: unknown): value is WorkspaceFileDiff {
  if (!isRecord(value)) return false;
  const kind = value.kind;
  if (typeof value.path !== "string" || typeof value.display !== "string") return false;
  if (kind === "binary" || kind === "oversized") return true;
  return kind === "text" && Array.isArray(value.hunks);
}

/**
 * Lightweight fetch-once cache for Deliverables summary & diff HTTP endpoints.
 * Resets automatically on connection reset and aborts in-flight reads on dispose.
 */
export class DeliverablesDataCache {
  private readonly summaries = new Map<string, SummaryState>();
  private readonly diffs = new Map<string, DiffState>();
  private readonly listeners = new Set<() => void>();
  private generation = new AbortController();
  private disposed = false;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSummary(sessionId: SessionId, seq: number): SummaryState | undefined {
    return this.summaries.get(summaryUrl(sessionId, seq));
  }

  getDiff(sessionId: SessionId, seq: number, index: number): DiffState | undefined {
    return this.diffs.get(diffUrl(sessionId, seq, index));
  }

  async loadSummary(sessionId: SessionId, seq: number, force = false): Promise<void> {
    if (this.disposed) return;
    const url = summaryUrl(sessionId, seq);
    const existing = this.summaries.get(url);
    if (!force && existing !== undefined && existing !== "error") return;
    this.summaries.set(url, "loading");
    this.emit();
    const signal = this.generation.signal;
    let next: SummaryState = "error";
    try {
      const res = await fetch(url, { signal });
      if (res.status === 404) next = "missing";
      else if (res.ok) {
        const json: unknown = await res.json();
        next = isSummary(json) ? json : "error";
      }
    } catch {
      if (signal.aborted) return;
      next = "error";
    }
    if (signal.aborted || this.disposed) return;
    this.summaries.set(url, next);
    this.emit();
  }

  async loadDiff(sessionId: SessionId, seq: number, index: number, force = false): Promise<void> {
    if (this.disposed) return;
    const url = diffUrl(sessionId, seq, index);
    const existing = this.diffs.get(url);
    if (!force && existing !== undefined && existing !== "error") return;
    this.diffs.set(url, "loading");
    this.emit();
    const signal = this.generation.signal;
    let next: DiffState = "error";
    try {
      const res = await fetch(url, { signal });
      if (res.status === 404) next = "missing";
      else if (res.ok) {
        const json: unknown = await res.json();
        next = isDiff(json) ? json : "error";
      }
    } catch {
      if (signal.aborted) return;
      next = "error";
    }
    if (signal.aborted || this.disposed) return;
    this.diffs.set(url, next);
    this.emit();
  }

  async openExternal(
    sessionId: SessionId,
    seq: number,
    index: number,
    action: "open" | "reveal" = "open",
  ): Promise<void> {
    const base = openUrl(sessionId, seq, index);
    const url = action === "reveal" ? `${base}&action=reveal` : base;
    try {
      await fetch(url, { method: "POST", signal: this.generation.signal });
    } catch {
      // Ignore user-cancelled or unavailable native open errors.
    }
  }

  reset(): void {
    this.generation.abort();
    this.generation = new AbortController();
    this.summaries.clear();
    this.diffs.clear();
    this.emit();
  }

  dispose(): void {
    this.disposed = true;
    this.generation.abort();
    this.summaries.clear();
    this.diffs.clear();
    this.listeners.clear();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
