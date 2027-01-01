/**
 * Top-level two-level sidebar root occupying `ui-layout`'s `sidebar` slot.
 *
 * Composes:
 * - Fixed 56px L1 activity rail (`RailBar`)
 * - Collapsible / switchable L2 contextual pane (`SecondaryPane`)
 * - Pointer-driven quiet scrollbars, frozen-width collapse animation,
 *   macOS top strip, narrow-drawer modal behavior, and focus restoration.
 */

import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FocusEvent as ReactFocusEvent, PointerEvent as ReactPointerEvent } from "react";
import type { SidebarSectionHookContext } from "@deepseek-ai/dsh-client-ui-sidebar/client";
import { WORKSPACES_SECTION_ID, type SidebarEnhancedRootProps } from "./contract.ts";
import { RailBar } from "./RailBar.tsx";
import { SecondaryPane } from "./SecondaryPane.tsx";
import { useDrawerModal } from "./primitives.tsx";
import { createScrollHandoff } from "./scroll-handoff.ts";

/** Delay before hiding L2 pane content during live collapse (matches 150ms fade-out). */
const COLLAPSE_SETTLE_MS = 150;

interface CachedRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

function officialAnalyticsName(id: string): "plugin" | "cron" | undefined {
  if (id === "plugins") return "plugin";
  return id === "schedules" ? "cron" : undefined;
}

export const SidebarEnhancedRoot = memo(function SidebarEnhancedRoot({
  collapsed,
  width,
  drawer,
  animating,
  startSession,
  toggleSidebar,
  selectPanel,
  setPinned,
  activateSection,
  selectSection,
  expandSidebar,
  collapseSidebar,
  syncLayoutGeometry,
  trackEntryClick,
  useRemoteAccess,
  useSidebarState,
  usePanels,
  useEntryPins,
  useEntryActions,
  usePanelTrailingIds,
  useSectionBadgeIds,
  useHasToggleBadge,
  useHasWorkspaceContent,
  useShortcuts,
  usePanelInfo,
  t,
  renderSlot,
  renderFactorySlot,
}: SidebarEnhancedRootProps) {
  const sidebarState = useSidebarState((snapshot) => snapshot);
  const allPanellist = usePanels((snapshot) => snapshot);
  const unpinned = useEntryPins((ids) => ids);
  const hasEntryActions = useEntryActions((registered) => registered);
  const panelTrailingIds = usePanelTrailingIds((ids) => ids);
  const sectionBadgeIds = useSectionBadgeIds((ids) => ids);
  const hasToggleBadge = useHasToggleBadge((present) => present);
  const hasWorkspaceContent = useHasWorkspaceContent((present) => present);
  const activeMainPanelId = usePanelInfo((info) => info.activePanelId);
  const shortcut = useShortcuts((rows) => rows.find((row) => row.id === "sidebar.left.toggle"));
  const newShortcut = useShortcuts((rows) => rows.find((row) => row.id === "session.new"));
  const canStartSession = useRemoteAccess("session/create");

  // Mirror frame geometry (`collapsed`, `drawer`) into the controller synchronously.
  useLayoutEffect(() => {
    syncLayoutGeometry(collapsed, drawer);
  }, [collapsed, drawer, syncLayoutGeometry]);

  // Freeze L2 width during collapse fade-out so content clips cleanly instead of reflowing.
  const [settled, setSettled] = useState(collapsed);
  useEffect(() => {
    if (drawer || !collapsed) {
      setSettled(collapsed);
      return;
    }
    const timer = window.setTimeout(() => {
      setSettled(true);
    }, COLLAPSE_SETTLE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [collapsed, drawer]);

  const windowsTitlebar =
    typeof document !== "undefined" &&
    document.documentElement.hasAttribute("data-windows-titlebar");
  const darwinDesktop =
    typeof document !== "undefined" && document.documentElement.dataset.platform === "darwin";
  // Never flash the Workspaces fallback during a main-only navigation fade.
  const closingWithoutMenu =
    sidebarState.collapsed && sidebarState.activeSectionId !== sidebarState.activePaneSectionId;
  const showPane =
    drawer || (!closingWithoutMenu && (!collapsed || (!windowsTitlebar && !settled)));
  const fadingOut = !drawer && collapsed && showPane;

  const lastWideWidth = useRef(width);
  if (drawer || !collapsed) lastWideWidth.current = width;

  const [scrollHandoff] = useState(createScrollHandoff);
  const sectionHookContext = useMemo<SidebarSectionHookContext>(
    () => ({ useSectionScroller: scrollHandoff.useSectionScroller }),
    [scrollHandoff],
  );

  const columnRef = useRef<HTMLDivElement | null>(null);
  const sidebarFocusRef = useRef<Element | null>(null);
  useDrawerModal(columnRef, drawer && !collapsed, toggleSidebar);

  // Restore focus cleanly to the toggle/opener when collapsing while focus lived inside L2.
  useLayoutEffect(() => {
    if (!collapsed) return;
    const focused = sidebarFocusRef.current;
    if (focused === null || focused !== document.activeElement) return;
    const opener = drawer
      ? columnRef.current?.ownerDocument.querySelector<HTMLElement>("[data-sidebar-opener]")
      : columnRef.current?.querySelector<HTMLElement>("[data-sidebar-toggle]");
    opener?.focus({ preventScroll: true });
  }, [collapsed, drawer]);

  // Pointer-driven quiet scrollbars without per-frame React re-renders or forced layouts.
  // Cache the column bounding box and invalidate only when geometry changes.
  const pointerInsideRef = useRef(false);
  const cachedRectRef = useRef<CachedRect | null>(null);

  useEffect(() => {
    cachedRectRef.current = null;
  }, [collapsed, drawer]);

  useEffect(() => {
    const el = columnRef.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      cachedRectRef.current = null;
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);

  const applyPointerInside = useCallback((inside: boolean) => {
    if (pointerInsideRef.current === inside) return;
    pointerInsideRef.current = inside;
    columnRef.current?.classList.toggle("dse-quiet-bars", !inside);
  }, []);

  const evaluatePointer = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, refreshRect: boolean) => {
      let rect = refreshRect ? null : cachedRectRef.current;
      if (rect === null) {
        const measured = event.currentTarget.getBoundingClientRect();
        rect = {
          left: measured.left,
          right: measured.right,
          top: measured.top,
          bottom: measured.bottom,
        };
        cachedRectRef.current = rect;
      }
      applyPointerInside(
        event.clientX >= rect.left &&
          event.clientX < rect.right &&
          event.clientY >= rect.top &&
          event.clientY < rect.bottom,
      );
    },
    [applyPointerInside],
  );

  const handlePointerEnter = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      evaluatePointer(event, true);
    },
    [evaluatePointer],
  );

  const handlePointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>) => {
      evaluatePointer(event, false);
    },
    [evaluatePointer],
  );

  const handlePointerLeave = useCallback(() => {
    applyPointerInside(false);
  }, [applyPointerInside]);

  const handleFocusCapture = useCallback((event: ReactFocusEvent<HTMLDivElement>) => {
    sidebarFocusRef.current = event.target instanceof Element ? event.target : null;
  }, []);

  const openNewSession = useCallback(() => {
    trackEntryClick({
      menu_name: "new_session",
      position: windowsTitlebar && collapsed ? "titlebar" : "sidebar",
    });
    startSession();
  }, [collapsed, startSession, trackEntryClick, windowsTitlebar]);

  const openMorePanel = useCallback(
    (id: string) => {
      const entry = officialAnalyticsName(id);
      if (entry !== undefined) {
        trackEntryClick({ menu_name: entry, position: "sidebar_more" });
      }
      const target = allPanellist.find((candidate) => candidate.id === id);
      if (target !== undefined) selectPanel(target.id);
    },
    [allPanellist, selectPanel, trackEntryClick],
  );

  const trackMoreClick = useCallback(() => {
    trackEntryClick({ menu_name: "more", position: "sidebar" });
  }, [trackEntryClick]);

  const expandWorkspaces = useCallback(() => {
    selectSection(WORKSPACES_SECTION_ID, { expand: true });
  }, [selectSection]);

  const activePaneSection = useMemo(
    () => sidebarState.sections.find((s) => s.id === sidebarState.activePaneSectionId),
    [sidebarState.sections, sidebarState.activePaneSectionId],
  );
  // Freeze explicit pixel width only while clipping during collapse/expand transitions
  // or in overlay drawer mode. In steady-state expanded mode (including live resize drag),
  // `.dse-root { width: 100% }` follows AppFrame's grid track directly with zero React renders.
  const rootWidth =
    showPane && (fadingOut || drawer || animating)
      ? fadingOut
        ? lastWideWidth.current
        : width
      : undefined;

  const rootClassName = [
    "dse-root",
    !showPane ? "dse-collapsed" : "",
    fadingOut ? "dse-fading" : "",
    !pointerInsideRef.current ? "dse-quiet-bars" : "",
    darwinDesktop ? "dse-darwin" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div
      ref={columnRef}
      onFocusCapture={handleFocusCapture}
      role={drawer ? "dialog" : undefined}
      data-shortcut-modal={drawer ? "sidebar" : undefined}
      aria-modal={drawer && !collapsed ? true : undefined}
      aria-label={drawer ? t("navigation.label") : undefined}
      tabIndex={drawer ? -1 : undefined}
      className={rootClassName}
      style={rootWidth !== undefined ? { width: rootWidth } : undefined}
      data-sidebar-animating={animating || undefined}
      data-sidebar-enhance=""
      onPointerEnter={handlePointerEnter}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
    >
      {darwinDesktop && <div className="dse-darwin-strip" data-window-drag />}

      <div className="dse-shell">
        <RailBar
          sections={sidebarState.sections}
          activeSectionId={sidebarState.activeSectionId}
          activeMainPanelId={activeMainPanelId}
          collapsed={!showPane || collapsed}
          drawer={drawer}
          windowsTitlebar={windowsTitlebar}
          hasEntryActions={hasEntryActions}
          panelTrailingIds={panelTrailingIds}
          sectionBadgeIds={sectionBadgeIds}
          hasToggleBadge={hasToggleBadge}
          allPanellist={allPanellist}
          unpinned={unpinned}
          toggleShortcutKeys={shortcut?.keys}
          toggleShortcutAria={shortcut?.aria}
          onToggleSidebar={toggleSidebar}
          onActivateSection={activateSection}
          onOpenMorePanel={openMorePanel}
          onPinnedChange={setPinned}
          onTrackMoreClick={trackMoreClick}
          renderSlot={renderSlot}
          renderFactorySlot={renderFactorySlot}
          t={t}
        />

        <SecondaryPane
          hidden={!showPane}
          collapsed={collapsed}
          activeSection={activePaneSection}
          activePaneSectionId={sidebarState.activePaneSectionId}
          drawer={drawer}
          canStartSession={canStartSession}
          hasWorkspaceContent={hasWorkspaceContent}
          sectionHookContext={sectionHookContext}
          toggleShortcutKeys={shortcut?.keys}
          toggleShortcutAria={shortcut?.aria}
          newSessionShortcutKeys={newShortcut?.keys}
          newSessionShortcutAria={newShortcut?.aria}
          onToggleSidebar={toggleSidebar}
          onNewSession={openNewSession}
          onExpandSidebar={expandSidebar}
          onCollapseSidebar={collapseSidebar}
          onSelectSection={selectSection}
          onExpandWorkspaces={expandWorkspaces}
          renderSlot={renderSlot}
          t={t}
        />
      </div>
    </div>
  );
});
