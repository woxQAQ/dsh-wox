/**
 * Prefix-sum height index and windowed viewport calculator.
 *
 * - In `nowrap` mode, every row has an exact fixed height, so no ResizeObserver
 *   feedback is needed and window calculation is O(log N) with zero layout reads.
 * - In `wrap` mode, initial heights use a fast character-wrap estimate and are
 *   refined lazily as rows enter the viewport via `setMeasuredHeight`, returning
 *   the scroll-anchor delta for rows above the viewport.
 */

import type { VirtualItem } from "./diff-model.ts";

export const CODE_LINE_HEIGHT = 22;
export const HUNK_HEADER_HEIGHT = 26;
export const GAP_ROW_HEIGHT = 28;
export const FILE_HEADER_HEIGHT = 38;
export const FILE_CARD_GAP = 10;
export const NOTICE_ROW_HEIGHT = 30;

/** Extra space after a code row. Keep it separate from measured wrap heights. */
export interface InlineSpace {
  readonly index: number;
  readonly height: number;
}

export interface WindowRange {
  readonly start: number;
  readonly end: number;
  readonly topOffset: number;
  readonly totalHeight: number;
}

interface MeasuredHeightEntry {
  readonly left: string | null;
  readonly right: string | null;
  readonly height: number;
}

const DEFAULT_MAX_MEASURED_ENTRIES = 10_000;

function measuredKeyFor(
  item: VirtualItem,
  gutterDigits: number,
  singleSide: "L" | "R" | null,
): string {
  switch (item.type) {
    case "unified-line":
      return `u\0${item.fileKey}\0${gutterDigits}\0${singleSide ?? ""}\0${item.kind}\0${item.oldNo ?? ""}\0${item.newNo ?? ""}`;
    case "split-line":
      return `s\0${item.fileKey}\0${gutterDigits}\0${item.left?.no ?? ""}\0${item.right?.no ?? ""}`;
    default:
      return item.key;
  }
}

function measuredTextPair(item: VirtualItem): {
  readonly left: string | null;
  readonly right: string | null;
} {
  switch (item.type) {
    case "unified-line":
      return { left: item.text, right: null };
    case "split-line":
      return { left: item.left?.text ?? null, right: item.right?.text ?? null };
    default:
      return { left: null, right: null };
  }
}

/**
 * Bounded cache of measured wrap-mode row heights keyed by item identity and
 * text. Allows `HeightIndex` rebuilds (refreshes, gap expansions, file folding)
 * to retain known DOM heights whenever wrapping geometry has not changed,
 * preventing `ResizeObserver` scroll-anchor drift on already-measured rows.
 */
export class MeasuredHeightCache {
  private readonly entries = new Map<string, MeasuredHeightEntry>();
  private layoutKey = "";

  constructor(private readonly maxEntries = DEFAULT_MAX_MEASURED_ENTRIES) {}

  syncLayout(layoutKey: string): void {
    if (this.layoutKey === layoutKey) return;
    this.layoutKey = layoutKey;
    this.entries.clear();
  }

  get(item: VirtualItem, gutterDigits: number, singleSide: "L" | "R" | null): number | undefined {
    const key = measuredKeyFor(item, gutterDigits, singleSide);
    const hit = this.entries.get(key);
    if (hit === undefined) return undefined;
    const { left, right } = measuredTextPair(item);
    if (hit.left !== left || hit.right !== right) return undefined;
    return hit.height;
  }

  set(item: VirtualItem, gutterDigits: number, singleSide: "L" | "R" | null, height: number): void {
    if (!Number.isFinite(height) || height <= 0) return;
    const key = measuredKeyFor(item, gutterDigits, singleSide);
    const { left, right } = measuredTextPair(item);
    const rounded = Math.ceil(height);
    this.entries.delete(key);
    this.entries.set(key, { left, right, height: rounded });
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  clear(): void {
    this.entries.clear();
  }
}

export function estimateItemHeight(
  item: VirtualItem,
  wrap: boolean,
  charsPerColumn: number,
  fileCards = false,
): number {
  switch (item.type) {
    case "file-header":
      return FILE_HEADER_HEIGHT + (fileCards ? FILE_CARD_GAP : 0);
    case "hunk-header":
      return HUNK_HEADER_HEIGHT;
    case "gap":
      return GAP_ROW_HEIGHT;
    case "notice":
      return NOTICE_ROW_HEIGHT;
    case "unified-line": {
      if (!wrap || item.text.length <= charsPerColumn) return CODE_LINE_HEIGHT;
      const lines = Math.max(1, Math.ceil(item.text.length / Math.max(12, charsPerColumn)));
      return lines * CODE_LINE_HEIGHT;
    }
    case "split-line": {
      if (!wrap) return CODE_LINE_HEIGHT;
      const cols = Math.max(12, charsPerColumn);
      const leftLines =
        item.left === null ? 1 : Math.max(1, Math.ceil(item.left.text.length / cols));
      const rightLines =
        item.right === null ? 1 : Math.max(1, Math.ceil(item.right.text.length / cols));
      return Math.max(leftLines, rightLines) * CODE_LINE_HEIGHT;
    }
  }
}

export class HeightIndex {
  private heights: Float64Array;
  private offsets: Float64Array;
  private measured: Uint8Array;
  private dirtyFrom: number;
  private count: number;

  constructor(
    items: readonly VirtualItem[],
    wrap: boolean,
    charsPerColumn: number,
    private readonly fileCards = false,
    lookupMeasured?: (item: VirtualItem, index: number) => number | undefined,
  ) {
    this.count = items.length;
    this.heights = new Float64Array(this.count);
    this.offsets = new Float64Array(this.count + 1);
    this.measured = new Uint8Array(this.count);
    let acc = 0;
    for (let i = 0; i < this.count; i += 1) {
      const item = items[i]!;
      const cached = wrap ? lookupMeasured?.(item, i) : undefined;
      let h: number;
      if (cached !== undefined && Number.isFinite(cached) && cached > 0) {
        h = Math.ceil(cached);
        this.measured[i] = 1;
      } else {
        h = estimateItemHeight(item, wrap, charsPerColumn, this.fileCards);
      }
      this.heights[i] = h;
      this.offsets[i] = acc;
      acc += h;
    }
    this.offsets[this.count] = acc;
    this.dirtyFrom = this.count;
  }

  get length(): number {
    return this.count;
  }

  get totalHeight(): number {
    this.flush();
    return this.offsets[this.count] ?? 0;
  }

  offsetOf(index: number, space?: InlineSpace): number {
    if (this.count === 0) return 0;
    this.flush();
    const clamped = Math.max(0, Math.min(index, this.count));
    return this.offsets[clamped]! + (space && clamped > space.index ? space.height : 0);
  }

  heightOf(index: number): number {
    return this.heights[index] ?? CODE_LINE_HEIGHT;
  }

  /**
   * Record an actual measured DOM height for `index`.
   * Returns the height delta (`next - prev`), or 0 if unchanged within 0.5px.
   */
  setMeasuredHeight(index: number, height: number): number {
    if (index < 0 || index >= this.count || !Number.isFinite(height) || height <= 0) return 0;
    const rounded = Math.ceil(height);
    const prev = this.heights[index]!;
    this.measured[index] = 1;
    if (Math.abs(rounded - prev) < 1) return 0;
    this.heights[index] = rounded;
    if (index < this.dirtyFrom) this.dirtyFrom = index;
    return rounded - prev;
  }

  /**
   * Re-estimate unmeasured items when container width changes in wrap mode.
   * Returns `true` when at least one unmeasured row height changed.
   */
  reestimateUnmeasured(
    items: readonly VirtualItem[],
    wrap: boolean,
    charsPerColumn: number,
  ): boolean {
    let changed = false;
    for (let i = 0; i < this.count; i += 1) {
      if (this.measured[i] === 1) continue;
      const next = estimateItemHeight(items[i]!, wrap, charsPerColumn, this.fileCards);
      if (this.heights[i] !== next) {
        this.heights[i] = next;
        if (i < this.dirtyFrom) this.dirtyFrom = i;
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Binary search the first item whose bottom edge exceeds `offset`.
   */
  findIndexAtOffset(offset: number, space?: InlineSpace): number {
    if (this.count === 0) return 0;
    this.flush();
    if (offset <= 0) return 0;
    // Inside the composer, keep its anchor mounted even with zero overscan.
    if (space) {
      const top = this.offsets[space.index + 1]!;
      if (offset >= top) {
        if (offset < top + space.height) return space.index;
        offset -= space.height;
      }
    }
    const total = this.offsets[this.count]!;
    if (offset >= total) return this.count - 1;

    let lo = 0;
    let hi = this.count - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.offsets[mid + 1]! <= offset) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return lo;
  }

  /**
   * Compute the visible slice `[start, end)` plus overscan rows and top offset.
   */
  computeWindow(
    scrollTop: number,
    viewportHeight: number,
    overscan: number,
    space?: InlineSpace,
  ): WindowRange {
    if (this.count === 0) {
      return { start: 0, end: 0, topOffset: 0, totalHeight: 0 };
    }
    this.flush();
    const clampedTop = Math.max(0, scrollTop);
    const firstVisible = this.findIndexAtOffset(clampedTop, space);
    const lastVisible = this.findIndexAtOffset(
      clampedTop + Math.max(viewportHeight, CODE_LINE_HEIGHT),
      space,
    );
    const start = Math.max(0, firstVisible - overscan);
    const end = Math.min(this.count, lastVisible + overscan + 1);
    return {
      start,
      end,
      topOffset: this.offsetOf(start, space),
      totalHeight: this.offsetOf(this.count, space),
    };
  }

  private flush(): void {
    if (this.dirtyFrom >= this.count) return;
    let acc = this.offsets[this.dirtyFrom]!;
    for (let i = this.dirtyFrom; i < this.count; i += 1) {
      this.offsets[i] = acc;
      acc += this.heights[i]!;
    }
    this.offsets[this.count] = acc;
    this.dirtyFrom = this.count;
  }
}
