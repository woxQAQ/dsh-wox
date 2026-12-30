/**
 * VS Code-inspired hover visibility state machine for `CodeViewport`.
 *
 * Centralizes show debounce, in-flight request cancellation, document-scoped
 * hover caching, and geometric safe-corridor / grace-period dismissal so hover
 * popovers stay rock-solid while moving from a token into the card, yet vanish
 * immediately when moving away, scrolling, dragging, clicking, or pressing Esc.
 */

import type { BrowserHoverResult } from "../shared.ts";

export const DEFAULT_HOVER_SHOW_DELAY_MS = 280;
export const DEFAULT_HOVER_CORRIDOR_GRACE_MS = 180;
export const DEFAULT_HOVER_CARD_LEAVE_GRACE_MS = 140;

const CARD_HIT_PAD_PX = 3;
const ANCHOR_HIT_PAD_PX = 2;
const CARD_LEAVE_MARGIN_PX = 16;
const MAX_HOVER_CACHE_ENTRIES = 128;

export interface HoverRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface HoverPoint {
  readonly x: number;
  readonly y: number;
}

export interface HoverTarget {
  readonly key: string;
  readonly line: number;
  readonly character: number;
  readonly word: string;
  readonly pointerX: number;
  readonly anchorRect: HoverRect;
}

export interface HoverStateSnapshot {
  readonly target: HoverTarget;
  readonly result: BrowserHoverResult;
}

export interface HoverControllerOptions {
  readonly fetchHover: (
    target: HoverTarget,
    signal: AbortSignal,
  ) => Promise<BrowserHoverResult | null>;
  readonly getCardRect: () => HoverRect | null;
  readonly onChange: (snapshot: HoverStateSnapshot | null) => void;
  readonly showDelayMs?: number;
  readonly corridorGraceMs?: number;
  readonly cardLeaveGraceMs?: number;
  readonly setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  readonly clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
}

type HoverPhase =
  | { readonly kind: "idle" }
  | { readonly kind: "pending"; target: HoverTarget; fetching: boolean }
  | { readonly kind: "visible"; readonly target: HoverTarget; readonly result: BrowserHoverResult };

export function isPointInRect(x: number, y: number, rect: HoverRect, pad = 0): boolean {
  return (
    x >= rect.left - pad && x <= rect.right + pad && y >= rect.top - pad && y <= rect.bottom + pad
  );
}

export function distanceToRect(x: number, y: number, rect: HoverRect): number {
  const dx = x < rect.left ? rect.left - x : x > rect.right ? x - rect.right : 0;
  const dy = y < rect.top ? rect.top - y : y > rect.bottom ? y - rect.bottom : 0;
  return Math.hypot(dx, dy);
}

/**
 * Determine whether `(x, y)` lies on a natural pointer path from the hovered
 * token (`anchorRect` / `exitPoint`) into the popover (`cardRect`).
 *
 * Combines the direct vertical gap strip between `anchorRect` and `cardRect`
 * with a directional safe triangle from `exitPoint` to the facing corners of
 * `cardRect`, so diagonal travel from even a 1-character identifier to a wide
 * card never triggers intermediate lines or premature dismissal, while moving
 * horizontally away or in the opposite vertical direction exits immediately.
 */
export function isPointInHoverCorridor(
  x: number,
  y: number,
  exitPoint: HoverPoint,
  anchorRect: HoverRect,
  cardRect: HoverRect,
): boolean {
  const sidePad = 6;

  // Card positioned above anchor
  if (cardRect.bottom <= anchorRect.top + 2) {
    // Direct gap between card bottom and anchor top
    if (
      y >= cardRect.bottom - 2 &&
      y <= anchorRect.top + 2 &&
      x >= Math.min(anchorRect.left, cardRect.left) - 4 &&
      x <= Math.max(anchorRect.right, cardRect.right) + 4
    ) {
      return true;
    }

    // Directional safe triangle from exitPoint up to the card's bottom edge
    if (y >= cardRect.bottom && y < exitPoint.y) {
      const span = Math.max(1, exitPoint.y - cardRect.bottom);
      const t = (exitPoint.y - y) / span;
      const minX = exitPoint.x + t * (cardRect.left - sidePad - exitPoint.x) - 4;
      const maxX = exitPoint.x + t * (cardRect.right + sidePad - exitPoint.x) + 4;
      return x >= minX && x <= maxX;
    }
    return false;
  }

  // Card positioned below anchor
  if (cardRect.top >= anchorRect.bottom - 2) {
    // Direct gap between anchor bottom and card top
    if (
      y >= anchorRect.bottom - 2 &&
      y <= cardRect.top + 2 &&
      x >= Math.min(anchorRect.left, cardRect.left) - 4 &&
      x <= Math.max(anchorRect.right, cardRect.right) + 4
    ) {
      return true;
    }

    // Directional safe triangle from exitPoint down to the card's top edge
    if (y > exitPoint.y && y <= cardRect.top) {
      const span = Math.max(1, cardRect.top - exitPoint.y);
      const t = (y - exitPoint.y) / span;
      const minX = exitPoint.x + t * (cardRect.left - sidePad - exitPoint.x) - 4;
      const maxX = exitPoint.x + t * (cardRect.right + sidePad - exitPoint.x) + 4;
      return x >= minX && x <= maxX;
    }
    return false;
  }

  return false;
}

export class HoverController {
  private readonly fetchHover: HoverControllerOptions["fetchHover"];
  private readonly getCardRect: HoverControllerOptions["getCardRect"];
  private readonly onChange: HoverControllerOptions["onChange"];
  private readonly showDelayMs: number;
  private readonly corridorGraceMs: number;
  private readonly cardLeaveGraceMs: number;
  private readonly setTimer: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimer: (id: ReturnType<typeof setTimeout>) => void;

  private phase: HoverPhase = { kind: "idle" };
  private showTimer: ReturnType<typeof setTimeout> | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private abortController: AbortController | null = null;
  private suppressedKey: string | null = null;
  private wasInCard = false;
  private draggingFromCard = false;
  private lastAnchorPoint: HoverPoint = { x: 0, y: 0 };
  private deferredTarget: HoverTarget | null = null;
  private disposed = false;

  // Document-scoped cache: maps target.key -> BrowserHoverResult | null.
  private readonly cache = new Map<string, BrowserHoverResult | null>();

  constructor(options: HoverControllerOptions) {
    this.fetchHover = options.fetchHover;
    this.getCardRect = options.getCardRect;
    this.onChange = options.onChange;
    this.showDelayMs = options.showDelayMs ?? DEFAULT_HOVER_SHOW_DELAY_MS;
    this.corridorGraceMs = options.corridorGraceMs ?? DEFAULT_HOVER_CORRIDOR_GRACE_MS;
    this.cardLeaveGraceMs = options.cardLeaveGraceMs ?? DEFAULT_HOVER_CARD_LEAVE_GRACE_MS;
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer =
      options.clearTimer ??
      ((id) => {
        clearTimeout(id);
      });
  }

  get isActive(): boolean {
    return this.phase.kind !== "idle";
  }

  get isVisible(): boolean {
    return this.phase.kind === "visible";
  }

  /** Pointer moved inside the code editor viewport. */
  handleEditorMove(x: number, y: number, buttons: number, target: HoverTarget | null): void {
    if (this.disposed) return;

    if (this.phase.kind === "visible") {
      this.handleMoveWhileVisible(x, y, buttons, target);
      return;
    }

    // Never initiate hover while dragging (e.g. text selection).
    if (buttons !== 0) {
      this.cancelPending();
      return;
    }

    if (target === null) {
      this.suppressedKey = null;
      this.cancelPending();
      return;
    }

    if (target.key === this.suppressedKey) {
      this.cancelPending();
      return;
    }

    this.suppressedKey = null;

    if (this.phase.kind === "pending" && this.phase.target.key === target.key) {
      // Keep the running timer steady so slight hand jitter does not delay hover,
      // while tracking the latest resting pointer X for crisp card alignment.
      this.phase.target = target;
      return;
    }

    this.startPending(target, this.showDelayMs);
  }

  /** Pointer moved anywhere outside the code editor viewport (including inside HoverCard). */
  handleOutsideEditorMove(x: number, y: number, buttons: number): void {
    if (this.disposed) return;

    if (this.phase.kind === "pending") {
      this.cancelPending();
      return;
    }

    if (this.phase.kind === "visible") {
      this.handleMoveWhileVisible(x, y, buttons, null);
    }
  }

  /** Pointer pressed either inside the hover card (allow selection drag) or outside (dismiss). */
  handlePointerDown(insideCard: boolean): void {
    if (this.disposed) return;
    if (insideCard) {
      this.draggingFromCard = true;
      this.clearHideTimer();
      return;
    }
    this.hideNow(true);
  }

  handlePointerUp(): void {
    this.draggingFromCard = false;
  }

  /** Dismiss hover immediately. Pass `suppressCurrent: true` for Escape/click so it does not re-pop on the same word. */
  dismiss(suppressCurrent = false): void {
    if (this.disposed) return;
    this.hideNow(suppressCurrent);
  }

  /** Reset all hover state and cached results when switching or reloading a document. */
  resetDocument(): void {
    this.cache.clear();
    this.suppressedKey = null;
    this.hideNow(false);
  }

  dispose(): void {
    this.disposed = true;
    this.cache.clear();
    this.clearShowTimer();
    this.clearHideTimer();
    this.abortFetch();
    this.phase = { kind: "idle" };
  }

  private handleMoveWhileVisible(
    x: number,
    y: number,
    buttons: number,
    target: HoverTarget | null,
  ): void {
    if (this.phase.kind !== "visible") return;

    // Keep card open while dragging text selection that originated inside the card.
    if (buttons !== 0) {
      if (this.draggingFromCard) {
        this.clearHideTimer();
        return;
      }
      this.hideNow(false);
      return;
    }

    const activeTarget = this.phase.target;
    const cardRect = this.readValidCardRect();

    // 1. Inside the HoverCard itself -> keep open indefinitely.
    if (cardRect !== null && isPointInRect(x, y, cardRect, CARD_HIT_PAD_PX)) {
      this.wasInCard = true;
      this.deferredTarget = null;
      this.clearHideTimer();
      return;
    }

    // 2. Back on the hovered anchor token -> keep open and refresh exit point.
    if (
      isPointInRect(x, y, activeTarget.anchorRect, ANCHOR_HIT_PAD_PX) ||
      (target !== null && target.key === activeTarget.key)
    ) {
      this.wasInCard = false;
      this.deferredTarget = null;
      this.lastAnchorPoint = { x, y };
      this.clearHideTimer();
      return;
    }

    // 3. Traveling across the safe corridor from anchor token toward the HoverCard.
    if (
      cardRect !== null &&
      isPointInHoverCorridor(x, y, this.lastAnchorPoint, activeTarget.anchorRect, cardRect)
    ) {
      this.wasInCard = false;
      this.deferredTarget = target;
      this.scheduleHide(this.corridorGraceMs);
      return;
    }

    // 4. Brief edge-overshoot grace immediately after leaving the HoverCard.
    if (
      this.wasInCard &&
      cardRect !== null &&
      distanceToRect(x, y, cardRect) <= CARD_LEAVE_MARGIN_PX
    ) {
      this.deferredTarget = target;
      this.scheduleHide(this.cardLeaveGraceMs);
      return;
    }

    // 5. Moved clearly away -> dismiss immediately and kick off hover for any new token.
    this.hideNow(false);
    if (target === null) {
      this.suppressedKey = null;
      return;
    }
    if (target.key !== this.suppressedKey) {
      this.suppressedKey = null;
      this.startPending(target, this.showDelayMs);
    }
  }

  private readValidCardRect(): HoverRect | null {
    const rect = this.getCardRect();
    if (rect === null) return null;
    if (rect.right <= rect.left && rect.bottom <= rect.top) return null;
    return rect;
  }

  private startPending(target: HoverTarget, delayMs: number): void {
    this.cancelPending();
    this.phase = { kind: "pending", target, fetching: false };

    this.showTimer = this.setTimer(() => {
      this.showTimer = null;
      if (this.disposed || this.phase.kind !== "pending" || this.phase.target.key !== target.key) {
        return;
      }
      const currentTarget = this.phase.target;

      if (this.cache.has(currentTarget.key)) {
        const cached = this.cache.get(currentTarget.key) ?? null;
        if (cached !== null) {
          this.enterVisible(currentTarget, cached);
        } else {
          this.phase = { kind: "idle" };
        }
        return;
      }

      this.phase.fetching = true;
      const controller = new AbortController();
      this.abortController = controller;

      void this.fetchHover(currentTarget, controller.signal).then(
        (result) => {
          if (this.abortController === controller) {
            this.abortController = null;
          }
          if (this.disposed || controller.signal.aborted) return;

          this.putCache(currentTarget.key, result);

          if (this.phase.kind !== "pending" || this.phase.target.key !== currentTarget.key) {
            return;
          }
          if (result !== null) {
            this.enterVisible(this.phase.target, result);
          } else {
            this.phase = { kind: "idle" };
          }
        },
        () => {
          if (this.abortController === controller) {
            this.abortController = null;
          }
          if (
            !this.disposed &&
            this.phase.kind === "pending" &&
            this.phase.target.key === currentTarget.key
          ) {
            this.phase = { kind: "idle" };
          }
        },
      );
    }, delayMs);
  }

  private enterVisible(target: HoverTarget, result: BrowserHoverResult): void {
    this.clearShowTimer();
    this.clearHideTimer();
    this.abortFetch();
    this.wasInCard = false;
    this.draggingFromCard = false;
    this.deferredTarget = null;
    this.lastAnchorPoint = {
      x: target.pointerX,
      y: (target.anchorRect.top + target.anchorRect.bottom) / 2,
    };
    this.phase = { kind: "visible", target, result };
    this.onChange({ target, result });
  }

  /** Start a non-resetting hide grace timer (ignored if one is already counting down). */
  private scheduleHide(graceMs: number): void {
    if (this.hideTimer !== null) return;
    this.hideTimer = this.setTimer(() => {
      this.hideTimer = null;
      if (this.disposed || this.phase.kind !== "visible") return;

      const prevKey = this.phase.target.key;
      const nextTarget = this.deferredTarget;
      this.hideNow(false);

      if (
        nextTarget !== null &&
        nextTarget.key !== prevKey &&
        nextTarget.key !== this.suppressedKey
      ) {
        this.suppressedKey = null;
        const remainingDelay = Math.max(80, this.showDelayMs - graceMs);
        this.startPending(nextTarget, remainingDelay);
      }
    }, graceMs);
  }

  private cancelPending(): void {
    this.clearShowTimer();
    this.abortFetch();
    if (this.phase.kind === "pending") {
      this.phase = { kind: "idle" };
    }
  }

  private hideNow(suppressCurrent: boolean): void {
    if (suppressCurrent && this.phase.kind !== "idle") {
      this.suppressedKey = this.phase.target.key;
    }
    this.clearShowTimer();
    this.clearHideTimer();
    this.abortFetch();
    this.wasInCard = false;
    this.draggingFromCard = false;
    this.deferredTarget = null;
    const wasVisible = this.phase.kind === "visible";
    this.phase = { kind: "idle" };
    if (wasVisible && !this.disposed) {
      this.onChange(null);
    }
  }

  private putCache(key: string, value: BrowserHoverResult | null): void {
    if (this.cache.has(key)) {
      this.cache.delete(key);
    } else if (this.cache.size >= MAX_HOVER_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, value);
  }

  private clearShowTimer(): void {
    if (this.showTimer !== null) {
      this.clearTimer(this.showTimer);
      this.showTimer = null;
    }
  }

  private clearHideTimer(): void {
    if (this.hideTimer !== null) {
      this.clearTimer(this.hideTimer);
      this.hideTimer = null;
    }
  }

  private abortFetch(): void {
    if (this.abortController !== null) {
      this.abortController.abort();
      this.abortController = null;
    }
  }
}
