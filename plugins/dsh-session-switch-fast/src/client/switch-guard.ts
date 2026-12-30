/**
 * Session-switch coordinator (`SessionSwitchCoordinator`).
 *
 * Bridges two root causes of session-switching jank without replacing stock
 * `ui-layout` or `ui-sidebar-right`:
 * 1. Pre-aligns `ctx.layout` rightbar track state synchronously before React
 *    renders the incoming Session, avoiding a first commit at the old width
 *    followed by a synchronous layout-effect reflow to the new width.
 * 2. Marks the document as switching across the switch's paint frames so
 *    `AppFrame`'s 240ms `grid-template-columns` transition is suppressed for
 *    session/panel switches while remaining smooth for manual sidebar toggles.
 */

import type { SessionSwitchFastConfig } from "../types.ts";
import type { PredictedRightbarPresentation } from "./rightbar-probe.ts";

/** Fallback release cap in case rAF is suspended in a background tab. */
const SUPPRESSION_FALLBACK_MS = 80;

export interface NavigationSnapshot {
  readonly sessionId: string | undefined;
  readonly activePanelId: string | null;
}

export interface SessionSwitchHost {
  readNavigation(): NavigationSnapshot;
  predictRightbar(sessionId: string): PredictedRightbarPresentation;
  openRightbar(track: boolean, fullscreen: boolean): void;
  closeRightbar(): void;
  setSwitching(active: boolean): void;
  scheduleFrame(callback: () => void): () => void;
  scheduleTimeout(callback: () => void, ms: number): () => void;
}

export class SessionSwitchCoordinator {
  private lastSessionId: string | undefined;
  private lastPanelId: string | null;
  private config: SessionSwitchFastConfig;
  private switching = false;
  private cancelRelease: (() => void) | undefined;
  private disposed = false;

  constructor(
    private readonly host: SessionSwitchHost,
    initialConfig: SessionSwitchFastConfig,
  ) {
    this.config = initialConfig;
    const initial = host.readNavigation();
    this.lastSessionId = initial.sessionId;
    this.lastPanelId = initial.activePanelId;
  }

  updateConfig(next: SessionSwitchFastConfig): void {
    this.config = next;
    if (!next.suppressTrackAnimation && this.switching) {
      this.clearSuppression();
    }
  }

  /**
   * React to `uiSession.adapter.current` or `layout.panelInfo` notifications.
   * Ignores geometry-only layout ticks where neither session nor main panel changed.
   */
  handleNavigationChange(): void {
    if (this.disposed) return;

    const { sessionId, activePanelId } = this.host.readNavigation();
    const sessionChanged = sessionId !== this.lastSessionId;
    const panelChanged = activePanelId !== this.lastPanelId;
    if (!sessionChanged && !panelChanged) return;

    const wasInConversation = this.lastPanelId === null;
    const nowInConversation = activePanelId === null;

    // Update baseline before calling `layout.openRightbar`/`closeRightbar` so any
    // synchronous re-entrant notification from the layout store is a no-op.
    this.lastSessionId = sessionId;
    this.lastPanelId = activePanelId;

    // Switching between two non-conversation global panels does not involve the rightbar.
    if (!wasInConversation && !nowInConversation) return;

    if (this.config.suppressTrackAnimation) {
      this.armSuppression();
    }

    if (this.config.prealignRightbar) {
      if (!nowInConversation || sessionId === undefined) {
        this.host.closeRightbar();
      } else {
        const predicted = this.host.predictRightbar(sessionId);
        if (predicted.shown) {
          this.host.openRightbar(predicted.track, predicted.fullscreen);
        } else {
          this.host.closeRightbar();
        }
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearSuppression();
  }

  private armSuppression(): void {
    this.cancelRelease?.();
    this.cancelRelease = undefined;

    if (!this.switching) {
      this.switching = true;
      this.host.setSwitching(true);
    }

    // Hold suppression across two animation frames so the browser commits the new
    // `grid-template-columns` computed value with `transition: none` before restoring
    // transitions for subsequent manual toggles.
    let cancelFrame1: (() => void) | undefined;
    let cancelFrame2: (() => void) | undefined;
    let cancelTimer: (() => void) | undefined;

    const release = (): void => {
      cancelFrame1?.();
      cancelFrame2?.();
      cancelTimer?.();
      cancelFrame1 = undefined;
      cancelFrame2 = undefined;
      cancelTimer = undefined;
      this.cancelRelease = undefined;
      if (this.switching) {
        this.switching = false;
        this.host.setSwitching(false);
      }
    };

    this.cancelRelease = () => {
      cancelFrame1?.();
      cancelFrame2?.();
      cancelTimer?.();
      cancelFrame1 = undefined;
      cancelFrame2 = undefined;
      cancelTimer = undefined;
    };

    cancelTimer = this.host.scheduleTimeout(release, SUPPRESSION_FALLBACK_MS);
    cancelFrame1 = this.host.scheduleFrame(() => {
      cancelFrame1 = undefined;
      cancelFrame2 = this.host.scheduleFrame(() => {
        cancelFrame2 = undefined;
        release();
      });
    });
  }

  private clearSuppression(): void {
    this.cancelRelease?.();
    this.cancelRelease = undefined;
    if (this.switching) {
      this.switching = false;
      this.host.setSwitching(false);
    }
  }
}
