/**
 * Section scroller hook for `sidebar.workspaces`.
 *
 * Unlike stock single-level `ui-sidebar` (where global panel links sit above the
 * workspace tree inside an outer scrollable viewport), `dsh-sidebar-enhance` moves
 * global navigation to the L1 rail. `sidebar.workspaces`'s own list container is
 * therefore the sole vertical scroller, letting wheel scrolling run natively on
 * the browser compositor thread without a non-passive `wheel` interceptor.
 * Only edge auto-scroll during row drag-and-drop is wired onto the bound scroller.
 */

import type { RefCallback } from "react";

export interface SectionScroller {
  readonly bindScrollerRef: RefCallback<HTMLElement>;
}

export type UseSectionScroller = () => SectionScroller;

export interface ScrollHandoff {
  readonly useSectionScroller: UseSectionScroller;
}

const DRAG_EDGE_PX = 48;
const DRAG_MAX_SPEED_PX_PER_MS = 1;
const DRAG_STALE_MS = 600;
const DRAG_MAX_STEP_MS = 50;

function dragVelocity(scroller: HTMLElement, y: number): number {
  const rect = scroller.getBoundingClientRect();
  const band = Math.min(DRAG_EDGE_PX, (rect.bottom - rect.top) / 2);
  if (band <= 0) return 0;
  const speed = (depth: number): number => DRAG_MAX_SPEED_PX_PER_MS * Math.min(1, depth / band);
  if (y < rect.top + band) return -speed(rect.top + band - y);
  if (y > rect.bottom - band) return speed(y - (rect.bottom - band));
  return 0;
}

export function createScrollHandoff(): ScrollHandoff {
  let releaseScroller: (() => void) | undefined;
  let drag: { y: number; at: number } | undefined;
  let frame: number | undefined;
  let lastFrame = 0;

  const stopDrag = (): void => {
    drag = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };

  const step = (scroller: HTMLElement, now: number): void => {
    frame = undefined;
    if (drag === undefined || now - drag.at > DRAG_STALE_MS) {
      drag = undefined;
      return;
    }
    const velocity = dragVelocity(scroller, drag.y);
    if (velocity === 0) return;
    const delta = velocity * Math.min(Math.max(now - lastFrame, 0), DRAG_MAX_STEP_MS);
    scroller.scrollTop += delta;
    lastFrame = now;
    frame = requestAnimationFrame((time) => {
      step(scroller, time);
    });
  };

  const dragOver = (scroller: HTMLElement, event: DragEvent): void => {
    drag = { y: event.clientY, at: performance.now() };
    if (frame !== undefined || dragVelocity(scroller, event.clientY) === 0) return;
    lastFrame = drag.at;
    frame = requestAnimationFrame((time) => {
      step(scroller, time);
    });
  };

  const sectionScroller: SectionScroller = {
    bindScrollerRef: (element) => {
      releaseScroller?.();
      releaseScroller = undefined;
      if (element === null) return;
      const onDragOver = (event: DragEvent): void => {
        dragOver(element, event);
      };
      const onDragLeave = (event: DragEvent): void => {
        if (!element.contains(event.relatedTarget as Node | null)) stopDrag();
      };
      element.addEventListener("dragover", onDragOver, true);
      element.addEventListener("dragleave", onDragLeave, true);
      element.addEventListener("drop", stopDrag, true);
      element.addEventListener("dragend", stopDrag, true);
      releaseScroller = () => {
        stopDrag();
        element.removeEventListener("dragover", onDragOver, true);
        element.removeEventListener("dragleave", onDragLeave, true);
        element.removeEventListener("drop", stopDrag, true);
        element.removeEventListener("dragend", stopDrag, true);
      };
    },
  };

  return {
    useSectionScroller: () => sectionScroller,
  };
}
