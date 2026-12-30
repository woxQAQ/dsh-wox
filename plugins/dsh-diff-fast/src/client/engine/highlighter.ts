/**
 * Non-blocking, visible-first, LRU-cached syntax highlight scheduler.
 *
 * Uses DSH's shared `CodeHighlighter` (from `@deepseek-ai/dsh-client-ui-primitives/client`)
 * so every supported language and `--shiki-*` CSS variable theme stays consistent,
 * while eliminating main-thread render freezes:
 *
 * 1. Render never invokes Shiki synchronously — uncached lines paint immediately
 *    as plain monospace text and upgrade in place once highlighted.
 * 2. Work is prioritized strictly for the current visible window in small chunks
 *    (<= 48 lines + up to 16 lines of leading hunk context) capped at `budgetMs`
 *    per animation frame.
 * 3. Adjacent spans sharing a color are merged and `CSSProperties` objects are
 *    interned to cut DOM span count and memory churn.
 */

import type { CSSProperties } from "react";
import type { CodeHighlighter, HighlightSpan } from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { FlatDiffModel, HighlightRun } from "./diff-model.ts";

const CHUNK_LINES = 48;
const LEADING_CONTEXT_LINES = 16;

const stylePool = new Map<string, CSSProperties>();

/** Intern color-only style objects so identical token colors share one reference. */
export function internColorStyle(color: string | undefined): CSSProperties {
  if (color === undefined || color === "") return EMPTY_STYLE;
  let cached = stylePool.get(color);
  if (cached === undefined) {
    cached = Object.freeze({ color });
    stylePool.set(color, cached);
  }
  return cached;
}

const EMPTY_STYLE: CSSProperties = Object.freeze({});

/**
 * Coalesce adjacent spans with identical color (and fold whitespace runs) so
 * each highlighted line emits fewer DOM `<span>` nodes.
 */
export function compactSpans(raw: readonly HighlightSpan[]): readonly HighlightSpan[] {
  if (raw.length === 0) return raw;
  const out: HighlightSpan[] = [];
  let curText = "";
  let curColor: string | undefined;
  let hasCurrent = false;

  for (let i = 0; i < raw.length; i += 1) {
    const span = raw[i]!;
    const color = typeof span.style?.color === "string" ? span.style.color : undefined;
    if (!hasCurrent) {
      curText = span.text;
      curColor = color;
      hasCurrent = true;
    } else if (color === curColor || /^\s+$/.test(span.text)) {
      curText += span.text;
    } else {
      out.push({ text: curText, style: internColorStyle(curColor) });
      curText = span.text;
      curColor = color;
    }
  }
  if (hasCurrent) {
    out.push({ text: curText, style: internColorStyle(curColor) });
  }
  return out;
}

interface HighlightTask {
  readonly run: HighlightRun;
  readonly startIndex: number;
  readonly endIndex: number;
}

export interface AsyncHighlightOptions {
  budgetMs?: number;
  maxEntries?: number;
  scheduleFrame?: (cb: () => void) => () => void;
  now?: () => number;
}

function defaultScheduleFrame(cb: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const id = requestAnimationFrame(() => {
      cb();
    });
    return () => {
      cancelAnimationFrame(id);
    };
  }
  const id = setTimeout(cb, 0);
  return () => {
    clearTimeout(id);
  };
}

export class AsyncHighlightController {
  private readonly cache = new Map<string, { text: string; spans: readonly HighlightSpan[] }>();
  private readonly listeners = new Set<() => void>();
  private readonly scheduleFrame: (cb: () => void) => () => void;
  private readonly now: () => number;
  private budgetMs: number;
  private maxEntries: number;
  private queue: HighlightTask[] = [];
  private cancelScheduled: (() => void) | null = null;
  private highlighters = new Map<string, CodeHighlighter>();
  private version = 0;
  private disposed = false;

  constructor(options: AsyncHighlightOptions = {}) {
    this.budgetMs = options.budgetMs ?? 4;
    this.maxEntries = options.maxEntries ?? 8000;
    this.scheduleFrame = options.scheduleFrame ?? defaultScheduleFrame;
    this.now =
      options.now ?? (() => (typeof performance !== "undefined" ? performance.now() : Date.now()));
  }

  configure(budgetMs: number, maxEntries: number): void {
    this.budgetMs = Math.max(1, budgetMs);
    this.maxEntries = Math.max(500, maxEntries);
    this.evictIfNeeded();
  }

  /**
   * Register the latest highlighter closures (indexed by language id).
   * When a lazy grammar finishes loading, its highlighter function identity
   * changes, triggering re-queuing of visible rows.
   */
  setHighlighters(next: ReadonlyMap<string, CodeHighlighter>): void {
    this.highlighters = new Map(next);
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;

  // A row key can survive a new revision. Check text even before requestVisible runs.
  getSpans(hlKey: string | null, text?: string): readonly HighlightSpan[] | undefined {
    if (hlKey === null) return undefined;
    const hit = this.cache.get(hlKey);
    if (hit === undefined || (text !== undefined && hit.text !== text)) return undefined;
    // Touch for LRU recency.
    this.cache.delete(hlKey);
    this.cache.set(hlKey, hit);
    return hit.spans;
  }

  /**
   * Queue uncached highlight slices covering visible rows `[start, end)`.
   * Replaces any stale pending queue so fast scrolling never wastes CPU on
   * off-screen rows the user already scrolled past.
   */
  requestVisible(model: FlatDiffModel, start: number, end: number): void {
    if (this.disposed) return;
    const runRanges = new Map<string, { run: HighlightRun; min: number; max: number }>();

    const record = (runId: string | null, indexInRun: number, hlKey: string | null): void => {
      if (runId === null || indexInRun < 0 || hlKey === null) return;
      const run = model.runs.get(runId);
      if (run === undefined) return;
      const hit = this.cache.get(hlKey);
      if (hit !== undefined) {
        if (hit.text === run.texts[indexInRun]) return;
        this.cache.delete(hlKey);
      }
      const existing = runRanges.get(runId);
      if (existing === undefined) {
        runRanges.set(runId, { run, min: indexInRun, max: indexInRun });
      } else {
        if (indexInRun < existing.min) existing.min = indexInRun;
        if (indexInRun > existing.max) existing.max = indexInRun;
      }
    };

    const clampedStart = Math.max(0, start);
    const clampedEnd = Math.min(model.items.length, end);
    for (let i = clampedStart; i < clampedEnd; i += 1) {
      const item = model.items[i]!;
      if (item.type === "unified-line") {
        record(item.runId, item.indexInRun, item.hlKey);
      } else if (item.type === "split-line") {
        record(item.leftRunId, item.leftIndexInRun, item.leftHlKey);
        record(item.rightRunId, item.rightIndexInRun, item.rightHlKey);
      }
    }

    const nextQueue: HighlightTask[] = [];
    for (const { run, min, max } of runRanges.values()) {
      for (let cursor = min; cursor <= max; cursor += CHUNK_LINES) {
        nextQueue.push({
          run,
          startIndex: cursor,
          endIndex: Math.min(max + 1, cursor + CHUNK_LINES),
        });
      }
    }

    this.queue = nextQueue;
    if (this.queue.length > 0 && this.cancelScheduled === null) {
      this.schedule();
    }
  }

  clear(): void {
    this.queue = [];
    this.cache.clear();
    this.cancelPending();
    this.bump();
  }

  dispose(): void {
    this.disposed = true;
    this.queue = [];
    this.cancelPending();
    this.listeners.clear();
    this.cache.clear();
  }

  private cancelPending(): void {
    if (this.cancelScheduled !== null) {
      this.cancelScheduled();
      this.cancelScheduled = null;
    }
  }

  private schedule(): void {
    if (this.disposed || this.cancelScheduled !== null) return;
    this.cancelScheduled = this.scheduleFrame(() => {
      this.cancelScheduled = null;
      this.drainSlice();
    });
  }

  private drainSlice(): void {
    if (this.disposed || this.queue.length === 0) return;
    const deadline = this.now() + this.budgetMs;
    let updated = false;

    while (this.queue.length > 0) {
      const task = this.queue.shift()!;
      const highlighter = this.highlighters.get(task.run.language);
      if (highlighter === undefined) continue;

      const ctxStart = Math.max(0, task.startIndex - LEADING_CONTEXT_LINES);
      const slice = task.run.texts.slice(ctxStart, task.endIndex);
      const tokenized = highlighter(slice.join("\n"));
      if (tokenized === undefined) {
        // Grammar is still lazy-loading; `setHighlighters` will trigger a new pass when ready.
        continue;
      }

      const leadOffset = task.startIndex - ctxStart;
      for (let i = task.startIndex; i < task.endIndex; i += 1) {
        const key = task.run.hlKeys[i];
        const text = task.run.texts[i];
        const rawLine = tokenized[leadOffset + (i - task.startIndex)];
        if (key === undefined || text === undefined || rawLine === undefined) continue;
        // Spans replace the displayed source, so never publish altered or partial text.
        if (rawLine.map((span) => span.text).join("") !== text) continue;
        this.put(key, text, compactSpans(rawLine));
        updated = true;
      }

      if (this.now() >= deadline) break;
    }

    if (updated) {
      this.evictIfNeeded();
      this.bump();
    }

    if (this.queue.length > 0) {
      this.schedule();
    }
  }

  private put(key: string, text: string, spans: readonly HighlightSpan[]): void {
    this.cache.delete(key);
    this.cache.set(key, { text, spans });
  }

  private evictIfNeeded(): void {
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private bump(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }
}
