/**
 * Layout resize driver (`SidebarResizeController`) supporting zero-reflow GPU preview
 * and direct-DOM live modes.
 *
 * Stock `@deepseek-ai/dsh-client-ui-layout` (`AppFrame`) dispatches `actions.setSidebar` /
 * `actions.setRightbar` on every animation frame during a resize drag, triggering per-frame
 * React re-renders, `usePanelInfo` broadcasts, and synchronous `localStorage` writes.
 * Even without React re-renders, mutating `grid-template-columns` or
 * `--dsh-sidebar-right-panel-width` every frame forces full browser Style + Layout + Paint
 * and wakes `ResizeObserver` chains (`ConversationWidthControls`, `ConversationContent`,
 * `ChatViewport`, `DockSurface`, diff/code/terminal viewers) across heavy DOM trees.
 *
 * Modes:
 * - `'preview'` (default): intercepts `pointermove` before React sees it, computes the exact
 *   clamped column boundary (`computeColumns` math), and translates ONLY the active drag
 *   handle's guide line on the GPU compositor (`transform: translate3d(dx, 0, 0)`). Zero
 *   React renders, zero browser layout reflows, and zero `ResizeObserver` callbacks occur
 *   mid-drag; releasing `pointerup` clears the guide and lets stock `DragHandle.onPointerUp`
 *   commit the final width ONCE.
 * - `'live'`: intercepts `pointermove` and updates minimal `AppFrame` inline DOM styles once
 *   per rAF without React/storage churn, committing once on `pointerup`.
 *
 * Fail-open: if `AppFrame`'s inline `grid-template-columns` format ever changes upstream,
 * we never intercept `pointermove` and fall back seamlessly to stock React drag handling.
 */

import type { SidebarResizeMode } from "../types.ts";
import { LAYOUT_RESIZE_GUIDE_ATTR, LAYOUT_RESIZING_ATTR } from "./styles.ts";

export type { SidebarResizeMode } from "../types.ts";

/** Layout column geometry constants matching `@deepseek-ai/dsh-client-ui-layout/src/client/columns.ts`. */
export const CENTER_MIN = 400;
export const SIDEBAR_MIN = 264;
export const SIDEBAR_MAX = 420;
export const RIGHTBAR_MIN = 300;
export const RIGHTBAR_MAX_RATIO = 0.7;

export type ResizeSide = "sidebar" | "rightbar";

export interface ParsedGridColumns {
  readonly sidebar: number;
  readonly centerMin: number;
  readonly rightbarMax: number;
}

const GRID_COLUMNS_RE =
  /^\s*(\d+(?:\.\d+)?)px\s+minmax\((\d+(?:\.\d+)?)px,\s*1fr\)\s+minmax\(0px,\s*(\d+(?:\.\d+)?)px\)\s*$/;

export function clampWidth(px: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(px)));
}

export function parseAppFrameGridColumns(value: string): ParsedGridColumns | null {
  const match = GRID_COLUMNS_RE.exec(value);
  if (match === null) return null;
  const sidebar = Number(match[1]);
  const centerMin = Number(match[2]);
  const rightbarMax = Number(match[3]);
  if (!Number.isFinite(sidebar) || !Number.isFinite(centerMin) || !Number.isFinite(rightbarMax)) {
    return null;
  }
  return { sidebar, centerMin, rightbarMax };
}

function parseFinitePx(value: string | null | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function formatGridColumns(sidebar: number, centerMin: number, rightbarMax: number): string {
  return `${sidebar}px minmax(${centerMin}px, 1fr) minmax(0px, ${rightbarMax}px)`;
}

/** Minimal DOM surface required by `SidebarResizeController` (satisfied by real `HTMLElement` and test doubles). */
export interface StyleWritableElement {
  readonly style: {
    gridTemplateColumns: string;
    left: string;
    visibility: string;
    transform: string;
    getPropertyValue(name: string): string;
    setProperty(name: string, value: string): void;
    removeProperty(name: string): string;
  };
  readonly parentElement: ResizeFrameElement | null;
  getAttribute(name: string): string | null;
  hasAttribute(name: string): boolean;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  getBoundingClientRect(): { readonly width: number };
}

export interface ResizeFrameElement extends StyleWritableElement {
  querySelector<T extends StyleWritableElement = StyleWritableElement>(selector: string): T | null;
  querySelectorAll<T extends StyleWritableElement = StyleWritableElement>(
    selector: string,
  ): ArrayLike<T>;
}

export interface ResizePointerEventLike {
  readonly button: number;
  readonly pointerId: number;
  readonly clientX: number;
  readonly target: unknown;
  stopImmediatePropagation(): void;
}

export interface ResizeDriverHost {
  readonly documentElement: {
    hasAttribute(name: string): boolean;
    setAttribute(name: string, value: string): void;
    removeAttribute(name: string): void;
  };
  addWindowListener(type: string, listener: (event: unknown) => void, capture: boolean): void;
  removeWindowListener(type: string, listener: (event: unknown) => void, capture: boolean): void;
  requestFrame(callback: () => void): number;
  cancelFrame(id: number): void;
  isElement(value: unknown): value is StyleWritableElement;
}

export interface SidebarResizeControllerOptions {
  readonly mode?: SidebarResizeMode;
}

export interface SidebarResizeDriverHandle {
  setMode(mode: SidebarResizeMode): void;
  dispose(): void;
}

interface OriginalStyles {
  readonly gridTemplateColumns: string;
  readonly windowsSidebarWidth: string;
  readonly sidebarHandleLeft: string;
  readonly rightbarHandleLeft: string;
  readonly rightbarHandleVisibility: string;
  readonly rightbarPanelWidth: string;
  readonly activeHandleTransform: string;
}

interface ActiveDrag {
  readonly mode: SidebarResizeMode;
  readonly side: ResizeSide;
  readonly pointerId: number;
  readonly originX: number;
  readonly frame: ResizeFrameElement;
  readonly handle: StyleWritableElement;
  readonly sidebarHandle: StyleWritableElement | null;
  readonly rightbarHandle: StyleWritableElement | null;
  readonly rightbarPanel: StyleWritableElement | null;
  readonly windowsTitlebar: boolean;
  readonly hasRightbar: boolean;
  readonly hasRightbarTrack: boolean;
  readonly rightbarFullscreen: boolean;
  readonly gridSidebarBase: number;
  readonly sidebarBase: number;
  readonly rightbarBase: number;
  readonly rightbarMaxBase: number;
  readonly startHandleLeft: number;
  readonly original: OriginalStyles;
  viewportWidth: number;
  latestX: number;
  moved: boolean;
  resizingMarked: boolean;
  guideMarked: boolean;
  rafId: number | null;
  lastPreviewOffsetPx: number | null;
  lastGridTemplate: string;
  lastSidebarWidth: number;
  lastRightbarWidth: number;
  lastRightbarHidden: boolean;
}

interface SolvedLayout {
  readonly nextSidebar: number;
  readonly nextRightbar: number;
  readonly keepTrack: boolean;
  readonly clampedGridRightMax: number;
  readonly targetHandleLeft: number;
}

function isHiddenWithin(element: StyleWritableElement, boundary: StyleWritableElement): boolean {
  let cursor: StyleWritableElement | null = element;
  while (cursor !== null && cursor !== boundary) {
    if (cursor.hasAttribute("hidden")) return true;
    cursor = cursor.parentElement;
  }
  return false;
}

function locateActiveRightbarPanel(frame: ResizeFrameElement): StyleWritableElement | null {
  const panels = frame.querySelectorAll('[data-rightbar-col] [data-sidebar-right-panel="push"]');
  for (let i = 0; i < panels.length; i += 1) {
    const panel = panels[i]!;
    if (!isHiddenWithin(panel, frame)) {
      return panel;
    }
  }
  return null;
}

function resolveHandleTarget(
  target: unknown,
  isElement: ResizeDriverHost["isElement"],
): {
  readonly handle: StyleWritableElement;
  readonly side: ResizeSide;
  readonly frame: ResizeFrameElement;
} | null {
  if (!isElement(target)) return null;
  const sideAttr = target.getAttribute("data-side");
  if (sideAttr !== "sidebar" && sideAttr !== "rightbar") return null;
  const frame = target.parentElement;
  if (frame === null) return null;
  // Verify this handle belongs to AppFrame (contains `[data-rightbar-col]`) and is not in drawer mode.
  if (frame.querySelector("[data-rightbar-col]") === null) return null;
  if (frame.hasAttribute("data-sidebar-drawer")) return null;
  return { handle: target, side: sideAttr, frame };
}

function solveTargetLayout(drag: ActiveDrag, clientX: number): SolvedLayout {
  const dx = clientX - drag.originX;
  const viewport = drag.viewportWidth;

  if (drag.side === "sidebar") {
    const nextSidebar = clampWidth(drag.sidebarBase + dx, SIDEBAR_MIN, SIDEBAR_MAX);
    const available = viewport - nextSidebar - CENTER_MIN;
    const nextRightbar =
      !drag.hasRightbar || available < RIGHTBAR_MIN ? 0 : Math.min(available, drag.rightbarMaxBase);
    const keepTrack = drag.hasRightbarTrack && nextRightbar > 0;
    return {
      nextSidebar,
      nextRightbar,
      keepTrack,
      clampedGridRightMax: keepTrack ? drag.rightbarMaxBase : 0,
      targetHandleLeft: nextSidebar,
    };
  }

  const maxRight = Math.max(RIGHTBAR_MIN, viewport * RIGHTBAR_MAX_RATIO);
  const prefRight = clampWidth(drag.rightbarBase - dx, RIGHTBAR_MIN, maxRight);
  const available = viewport - drag.gridSidebarBase - CENTER_MIN;
  const nextRightbar = available < RIGHTBAR_MIN ? 0 : Math.min(available, prefRight);
  const keepTrack = drag.hasRightbarTrack && nextRightbar > 0;
  const clampedGridRightMax = keepTrack
    ? clampWidth(prefRight, RIGHTBAR_MIN, viewport * RIGHTBAR_MAX_RATIO)
    : 0;
  return {
    nextSidebar: drag.gridSidebarBase,
    nextRightbar,
    keepTrack,
    clampedGridRightMax,
    targetHandleLeft: viewport - nextRightbar,
  };
}

export class SidebarResizeController {
  private active: ActiveDrag | null = null;
  private disposed = false;
  private mode: SidebarResizeMode;

  private readonly onPointerDownBound = (event: unknown): void => {
    this.handlePointerDown(event as ResizePointerEventLike);
  };
  private readonly onPointerMoveBound = (event: unknown): void => {
    this.handlePointerMove(event as ResizePointerEventLike);
  };
  private readonly onPointerUpBound = (event: unknown): void => {
    this.handlePointerUp(event as ResizePointerEventLike);
  };
  private readonly onPointerCancelBound = (event: unknown): void => {
    this.handlePointerCancel(event as ResizePointerEventLike);
  };
  private readonly onWindowResizeBound = (): void => {
    this.handleWindowResize();
  };

  constructor(
    private readonly host: ResizeDriverHost,
    options?: SidebarResizeControllerOptions,
  ) {
    this.mode = options?.mode ?? "preview";
    this.host.addWindowListener("pointerdown", this.onPointerDownBound, true);
    this.host.addWindowListener("pointermove", this.onPointerMoveBound, true);
    this.host.addWindowListener("pointerup", this.onPointerUpBound, true);
    this.host.addWindowListener("pointercancel", this.onPointerCancelBound, true);
    this.host.addWindowListener("lostpointercapture", this.onPointerCancelBound, true);
    this.host.addWindowListener("resize", this.onWindowResizeBound, false);
  }

  setMode(mode: SidebarResizeMode): void {
    this.mode = mode;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.abortActive(true);
    this.host.removeWindowListener("pointerdown", this.onPointerDownBound, true);
    this.host.removeWindowListener("pointermove", this.onPointerMoveBound, true);
    this.host.removeWindowListener("pointerup", this.onPointerUpBound, true);
    this.host.removeWindowListener("pointercancel", this.onPointerCancelBound, true);
    this.host.removeWindowListener("lostpointercapture", this.onPointerCancelBound, true);
    this.host.removeWindowListener("resize", this.onWindowResizeBound, false);
  }

  private handlePointerDown(event: ResizePointerEventLike): void {
    if (this.disposed || this.active !== null) return;
    if (event.button !== 0) return;

    const resolved = resolveHandleTarget(event.target, this.host.isElement);
    if (resolved === null) return;

    const { handle, side, frame } = resolved;
    const parsedGrid = parseAppFrameGridColumns(frame.style.gridTemplateColumns);
    if (parsedGrid === null) {
      // Fail-open if AppFrame's grid template format changes upstream.
      return;
    }

    const viewportWidth = frame.getBoundingClientRect().width;
    if (!(viewportWidth > 0)) return;

    const sidebarHandle = frame.querySelector('[data-side="sidebar"]');
    const rightbarHandle = frame.querySelector('[data-side="rightbar"]');
    const rightbarFullscreen = frame.hasAttribute("data-rightbar-fullscreen");
    const rightbarPanel = rightbarFullscreen ? null : locateActiveRightbarPanel(frame);

    const sidebarHandleLeftPx = parseFinitePx(sidebarHandle?.style.left);
    const sidebarBase =
      side === "sidebar" ? (sidebarHandleLeftPx ?? parsedGrid.sidebar) : parsedGrid.sidebar;

    const rightbarPanelWidthPx = parseFinitePx(
      rightbarPanel?.style.getPropertyValue("--dsh-sidebar-right-panel-width"),
    );
    const rightbarHandleLeftPx = parseFinitePx(rightbarHandle?.style.left);
    const rightbarFromHandle =
      rightbarHandleLeftPx !== null ? Math.max(0, viewportWidth - rightbarHandleLeftPx) : null;
    const rightbarBase = rightbarPanelWidthPx ?? rightbarFromHandle ?? parsedGrid.rightbarMax;

    const hasRightbarTrack =
      parsedGrid.rightbarMax > 0 && !frame.hasAttribute("data-rightbar-collapsed");
    const hasRightbar = rightbarHandle !== null || hasRightbarTrack || rightbarFullscreen;
    const rightbarMaxBase = parsedGrid.rightbarMax > 0 ? parsedGrid.rightbarMax : rightbarBase;

    if (side === "rightbar" && !(rightbarBase > 0)) return;

    const startHandleLeft =
      side === "sidebar"
        ? (sidebarHandleLeftPx ?? sidebarBase)
        : (rightbarHandleLeftPx ?? viewportWidth - rightbarBase);

    this.active = {
      mode: this.mode,
      side,
      pointerId: event.pointerId,
      originX: event.clientX,
      frame,
      handle,
      sidebarHandle,
      rightbarHandle,
      rightbarPanel,
      windowsTitlebar: this.host.documentElement.hasAttribute("data-windows-titlebar"),
      hasRightbar,
      hasRightbarTrack,
      rightbarFullscreen,
      gridSidebarBase: parsedGrid.sidebar,
      sidebarBase,
      rightbarBase,
      rightbarMaxBase,
      startHandleLeft,
      original: {
        gridTemplateColumns: frame.style.gridTemplateColumns,
        windowsSidebarWidth: frame.style.getPropertyValue("--dsh-windows-sidebar-width"),
        sidebarHandleLeft: sidebarHandle?.style.left ?? "",
        rightbarHandleLeft: rightbarHandle?.style.left ?? "",
        rightbarHandleVisibility: rightbarHandle?.style.visibility ?? "",
        rightbarPanelWidth:
          rightbarPanel?.style.getPropertyValue("--dsh-sidebar-right-panel-width") ?? "",
        activeHandleTransform: handle.style.transform,
      },
      viewportWidth,
      latestX: event.clientX,
      moved: false,
      resizingMarked: false,
      guideMarked: false,
      rafId: null,
      lastPreviewOffsetPx: null,
      lastGridTemplate: frame.style.gridTemplateColumns,
      lastSidebarWidth: sidebarBase,
      lastRightbarWidth: rightbarBase,
      lastRightbarHidden: false,
    };
    // Intentionally let `pointerdown` propagate to stock `AppFrame`'s `DragHandle.onPointerDown`
    // so React acquires native pointer capture and sets `data-dragging` once.
  }

  private handlePointerMove(event: ResizePointerEventLike): void {
    const drag = this.active;
    if (drag === null || event.pointerId !== drag.pointerId) return;

    // Block React `DragHandle.onPointerMove` so zero store mutations, React renders,
    // `usePanelInfo` broadcasts, or synchronous `localStorage` writes occur mid-drag.
    event.stopImmediatePropagation();

    drag.latestX = event.clientX;
    if (event.clientX !== drag.originX) {
      drag.moved = true;
    }
    if (!drag.moved) return;

    if (!drag.resizingMarked) {
      drag.resizingMarked = true;
      this.host.documentElement.setAttribute(LAYOUT_RESIZING_ATTR, drag.side);
    }
    if (drag.mode === "preview" && !drag.guideMarked) {
      drag.guideMarked = true;
      drag.handle.setAttribute(LAYOUT_RESIZE_GUIDE_ATTR, drag.side);
    }

    if (drag.rafId === null) {
      drag.rafId = this.host.requestFrame(() => {
        drag.rafId = null;
        if (this.active !== drag) return;
        if (drag.mode === "preview") {
          this.applyPreviewAt(drag, drag.latestX);
        } else {
          this.applyLiveAt(drag, drag.latestX);
        }
      });
    }
  }

  private handlePointerUp(event: ResizePointerEventLike): void {
    const drag = this.active;
    if (drag === null || event.pointerId !== drag.pointerId) return;

    if (drag.rafId !== null) {
      this.host.cancelFrame(drag.rafId);
      drag.rafId = null;
    }

    if (drag.mode === "live") {
      if (event.clientX === drag.originX) {
        // Stock `DragHandle.onPointerUp` skips `onDrag` when `moved.current === false && clientX === origin`.
        // Restore original styles cleanly in case the pointer moved away and returned to origin.
        if (drag.moved) {
          this.restoreLiveStyles(drag);
        }
      } else {
        // Synchronously align DOM to the exact clamped width that stock `DragHandle.onPointerUp`
        // is about to commit into the layout store (also handles clamped no-op commits cleanly).
        this.applyLiveAt(drag, event.clientX);
      }
    }
    // In `'preview'` mode, layout DOM was never mutated mid-drag; `clearActive` strips the GPU
    // guide transform and lets stock `DragHandle.onPointerUp` commit the final width in ONE pass.

    this.clearActive(drag);
  }

  private handlePointerCancel(event: ResizePointerEventLike): void {
    const drag = this.active;
    if (drag === null || event.pointerId !== drag.pointerId) return;
    this.abortActive(true);
  }

  private handleWindowResize(): void {
    const drag = this.active;
    if (drag === null) return;
    const nextWidth = drag.frame.getBoundingClientRect().width;
    if (nextWidth > 0) {
      drag.viewportWidth = nextWidth;
    }
  }

  private applyPreviewAt(drag: ActiveDrag, clientX: number): void {
    const solved = solveTargetLayout(drag, clientX);
    const offsetPx = Math.round(solved.targetHandleLeft - drag.startHandleLeft);
    if (offsetPx === drag.lastPreviewOffsetPx) return;
    drag.lastPreviewOffsetPx = offsetPx;
    drag.handle.style.transform = `translate3d(${offsetPx}px, 0, 0)`;
  }

  private applyLiveAt(drag: ActiveDrag, clientX: number): void {
    const solved = solveTargetLayout(drag, clientX);
    const nextGrid = formatGridColumns(
      solved.nextSidebar,
      solved.keepTrack ? CENTER_MIN : 0,
      solved.clampedGridRightMax,
    );

    if (nextGrid !== drag.lastGridTemplate) {
      drag.frame.style.gridTemplateColumns = nextGrid;
      drag.lastGridTemplate = nextGrid;
    }

    if (drag.side === "sidebar") {
      if (solved.nextSidebar !== drag.lastSidebarWidth) {
        drag.lastSidebarWidth = solved.nextSidebar;
        if (drag.sidebarHandle !== null) {
          drag.sidebarHandle.style.left = `${solved.nextSidebar}px`;
        }
        if (drag.windowsTitlebar) {
          drag.frame.style.setProperty("--dsh-windows-sidebar-width", `${solved.nextSidebar}px`);
        }
      }

      if (
        drag.hasRightbar &&
        !drag.rightbarFullscreen &&
        solved.nextRightbar !== drag.lastRightbarWidth
      ) {
        drag.lastRightbarWidth = solved.nextRightbar;
        if (drag.rightbarPanel !== null) {
          drag.rightbarPanel.style.setProperty(
            "--dsh-sidebar-right-panel-width",
            `${solved.nextRightbar}px`,
          );
        }
        if (drag.rightbarHandle !== null) {
          const shouldHide = solved.nextRightbar === 0;
          if (shouldHide !== drag.lastRightbarHidden) {
            drag.lastRightbarHidden = shouldHide;
            drag.rightbarHandle.style.visibility = shouldHide
              ? "hidden"
              : drag.original.rightbarHandleVisibility;
          }
          if (!shouldHide) {
            drag.rightbarHandle.style.left = `${drag.viewportWidth - solved.nextRightbar}px`;
          }
        }
      }
      return;
    }

    if (solved.nextRightbar !== drag.lastRightbarWidth) {
      drag.lastRightbarWidth = solved.nextRightbar;
      if (drag.rightbarPanel !== null) {
        drag.rightbarPanel.style.setProperty(
          "--dsh-sidebar-right-panel-width",
          `${solved.nextRightbar}px`,
        );
      }
      if (drag.rightbarHandle !== null) {
        drag.rightbarHandle.style.left = `${solved.targetHandleLeft}px`;
      }
    }
  }

  private restoreLiveStyles(drag: ActiveDrag): void {
    drag.frame.style.gridTemplateColumns = drag.original.gridTemplateColumns;
    if (drag.windowsTitlebar) {
      if (drag.original.windowsSidebarWidth) {
        drag.frame.style.setProperty(
          "--dsh-windows-sidebar-width",
          drag.original.windowsSidebarWidth,
        );
      } else {
        drag.frame.style.removeProperty("--dsh-windows-sidebar-width");
      }
    }
    if (drag.sidebarHandle !== null) {
      drag.sidebarHandle.style.left = drag.original.sidebarHandleLeft;
    }
    if (drag.rightbarHandle !== null) {
      drag.rightbarHandle.style.left = drag.original.rightbarHandleLeft;
      drag.rightbarHandle.style.visibility = drag.original.rightbarHandleVisibility;
    }
    if (drag.rightbarPanel !== null) {
      if (drag.original.rightbarPanelWidth) {
        drag.rightbarPanel.style.setProperty(
          "--dsh-sidebar-right-panel-width",
          drag.original.rightbarPanelWidth,
        );
      } else {
        drag.rightbarPanel.style.removeProperty("--dsh-sidebar-right-panel-width");
      }
    }
  }

  private abortActive(restore: boolean): void {
    const drag = this.active;
    if (drag === null) return;
    if (drag.rafId !== null) {
      this.host.cancelFrame(drag.rafId);
      drag.rafId = null;
    }
    if (restore && drag.moved && drag.mode === "live") {
      this.restoreLiveStyles(drag);
    }
    this.clearActive(drag);
  }

  private clearActive(drag: ActiveDrag): void {
    if (drag.guideMarked) {
      drag.handle.removeAttribute(LAYOUT_RESIZE_GUIDE_ATTR);
    }
    if (drag.lastPreviewOffsetPx !== null) {
      drag.handle.style.transform = drag.original.activeHandleTransform;
    }
    if (drag.resizingMarked) {
      this.host.documentElement.removeAttribute(LAYOUT_RESIZING_ATTR);
    }
    if (this.active === drag) {
      this.active = null;
    }
  }
}

export function installSidebarResizeDriver(
  options?: SidebarResizeControllerOptions,
): SidebarResizeDriverHandle {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return {
      setMode: () => {},
      dispose: () => {},
    };
  }

  const controller = new SidebarResizeController(
    {
      documentElement: document.documentElement,
      addWindowListener: (type, listener, capture) => {
        window.addEventListener(type, listener as EventListener, capture);
      },
      removeWindowListener: (type, listener, capture) => {
        window.removeEventListener(type, listener as EventListener, capture);
      },
      requestFrame: (cb) =>
        window.requestAnimationFrame(() => {
          cb();
        }),
      cancelFrame: (id) => {
        window.cancelAnimationFrame(id);
      },
      isElement: (value): value is StyleWritableElement => value instanceof HTMLElement,
    },
    options,
  );

  return {
    setMode: (mode) => {
      controller.setMode(mode);
    },
    dispose: () => {
      controller.dispose();
    },
  };
}
