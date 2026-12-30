/**
 * Non-blocking visible-first line syntax highlighter backed by DSH's shared
 * Shiki `CodeHighlighter` (`@deepseek-ai/dsh-client-ui-primitives/client`).
 *
 * Lines render immediately as plain monospace text and upgrade in place inside
 * bounded animation-frame slices so large files scroll smoothly at 60 FPS.
 */

import type { CSSProperties } from "react";
import type { CodeHighlighter, HighlightSpan } from "@deepseek-ai/dsh-client-ui-primitives/client";

const CHUNK_LINES = 60;
const CONTEXT_LINES = 16;
const EMPTY_STYLE: CSSProperties = Object.freeze({});
const stylePool = new Map<string, CSSProperties>();

function internColorStyle(color: string | undefined): CSSProperties {
  if (color === undefined || color === "") return EMPTY_STYLE;
  let cached = stylePool.get(color);
  if (cached === undefined) {
    cached = Object.freeze({ color });
    stylePool.set(color, cached);
  }
  return cached;
}

function compactSpans(raw: readonly HighlightSpan[]): readonly HighlightSpan[] {
  if (raw.length === 0) return raw;
  const out: HighlightSpan[] = [];
  let text = "";
  let color: string | undefined;
  let active = false;

  for (let i = 0; i < raw.length; i += 1) {
    const span = raw[i]!;
    const nextColor = typeof span.style?.color === "string" ? span.style.color : undefined;
    if (!active) {
      text = span.text;
      color = nextColor;
      active = true;
    } else if (nextColor === color || /^\s+$/.test(span.text)) {
      text += span.text;
    } else {
      out.push({ text, style: internColorStyle(color) });
      text = span.text;
      color = nextColor;
    }
  }
  if (active) {
    out.push({ text, style: internColorStyle(color) });
  }
  return out;
}

interface HighlightSlice {
  readonly startLine: number;
  readonly endLine: number;
}

export class DocumentHighlightController {
  private readonly cache = new Map<number, readonly HighlightSpan[]>();
  private readonly listeners = new Set<() => void>();
  private docKey = "";
  private lines: readonly string[] = [];
  private highlighter: CodeHighlighter | null = null;
  private queue: HighlightSlice[] = [];
  private rafId: number | null = null;
  private version = 0;
  private disposed = false;

  setDocument(docKey: string, lines: readonly string[], highlighter: CodeHighlighter | null): void {
    const docChanged = this.docKey !== docKey || this.lines !== lines;
    const hlChanged = this.highlighter !== highlighter;
    if (!docChanged && !hlChanged) return;
    this.docKey = docKey;
    this.lines = lines;
    this.highlighter = highlighter;
    this.cache.clear();
    this.queue = [];
    this.cancelFrame();
    this.bump();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;

  getLineSpans(lineIndex: number): readonly HighlightSpan[] | undefined {
    return this.cache.get(lineIndex);
  }

  requestVisible(startLine: number, endLine: number): void {
    if (this.disposed || this.highlighter === null || this.lines.length === 0) return;
    const clampedStart = Math.max(0, startLine);
    const clampedEnd = Math.min(this.lines.length, endLine);

    let minMissing = -1;
    let maxMissing = -1;
    for (let i = clampedStart; i < clampedEnd; i += 1) {
      if (!this.cache.has(i)) {
        if (minMissing < 0) minMissing = i;
        maxMissing = i;
      }
    }
    if (minMissing < 0) return;

    const nextQueue: HighlightSlice[] = [];
    for (let cursor = minMissing; cursor <= maxMissing; cursor += CHUNK_LINES) {
      nextQueue.push({
        startLine: cursor,
        endLine: Math.min(maxMissing + 1, cursor + CHUNK_LINES),
      });
    }
    this.queue = nextQueue;
    if (this.rafId === null) this.schedule();
  }

  dispose(): void {
    this.disposed = true;
    this.cancelFrame();
    this.queue = [];
    this.cache.clear();
    this.listeners.clear();
  }

  private cancelFrame(): void {
    if (this.rafId !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this.rafId);
    }
    this.rafId = null;
  }

  private schedule(): void {
    if (this.disposed || this.rafId !== null) return;
    if (typeof requestAnimationFrame === "function") {
      this.rafId = requestAnimationFrame(() => {
        this.rafId = null;
        this.drain();
      });
    } else {
      this.drain();
    }
  }

  private drain(): void {
    if (this.disposed || this.highlighter === null || this.queue.length === 0) return;
    const deadline = (typeof performance !== "undefined" ? performance.now() : Date.now()) + 5;
    let updated = false;

    while (this.queue.length > 0) {
      const slice = this.queue.shift()!;
      const ctxStart = Math.max(0, slice.startLine - CONTEXT_LINES);
      const text = this.lines.slice(ctxStart, slice.endLine).join("\n");
      const tokenized = this.highlighter(text);
      if (tokenized === undefined) break;

      const lead = slice.startLine - ctxStart;
      for (let i = slice.startLine; i < slice.endLine; i += 1) {
        const spans = tokenized[lead + (i - slice.startLine)] ?? [];
        this.cache.set(i, compactSpans(spans));
        updated = true;
      }

      const now = typeof performance !== "undefined" ? performance.now() : Date.now();
      if (now >= deadline) break;
    }

    if (updated) this.bump();
    if (this.queue.length > 0) this.schedule();
  }

  private bump(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }
}
