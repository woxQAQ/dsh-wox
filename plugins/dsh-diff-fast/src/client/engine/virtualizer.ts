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
  ) {
    this.count = items.length;
    this.heights = new Float64Array(this.count);
    this.offsets = new Float64Array(this.count + 1);
    this.measured = new Uint8Array(this.count);
    let acc = 0;
    for (let i = 0; i < this.count; i += 1) {
      const h = estimateItemHeight(items[i]!, wrap, charsPerColumn, this.fileCards);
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
   */
  reestimateUnmeasured(items: readonly VirtualItem[], wrap: boolean, charsPerColumn: number): void {
    for (let i = 0; i < this.count; i += 1) {
      if (this.measured[i] === 1) continue;
      const next = estimateItemHeight(items[i]!, wrap, charsPerColumn, this.fileCards);
      if (this.heights[i] !== next) {
        this.heights[i] = next;
        if (i < this.dirtyFrom) this.dirtyFrom = i;
      }
    }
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
