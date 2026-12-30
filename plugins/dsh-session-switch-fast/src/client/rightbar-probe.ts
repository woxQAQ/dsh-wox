/**
 * Synchronous right-sidebar presentation predictor for an incoming Session.
 *
 * Mirrors `@deepseek-ai/dsh-client-ui-sidebar-right`'s persistence & presentation
 * rules (`persistence.ts`, `SidebarRight.tsx`) and `@deepseek-ai/dsh-client-ui-layout`'s
 * column eligibility math (`columns.ts`) so we can pre-align `ctx.layout` before
 * React renders the incoming Session's Conversation tree.
 */

/** localStorage key prefix owned by `@deepseek-ai/dsh-client-ui-sidebar-right`. */
export const SIDEBAR_RIGHT_STORAGE_PREFIX = "dsh.sidebar-right.v1.";
/** localStorage key owned by `@deepseek-ai/dsh-client-ui-layout` for saved column widths. */
export const LAYOUT_WIDTHS_STORAGE_KEY = "dsh.layout.widths";
/** URI prefix of transient content tabs discarded on reload (`contract/seed.ts`). */
const CONTENT_TAB_PREFIX = "dsh-content://";

// Geometry constants matching `@deepseek-ai/dsh-client-ui-layout/src/client/columns.ts`
// and `@deepseek-ai/dsh-client-ui-sidebar-right/src/client/shell/SidebarRight.tsx`.
const AUTO_FULLSCREEN_BREAKPOINT = 768;
const SIDEBAR_DRAWER_BREAKPOINT = 768;
const SIDEBAR_AUTO_COLLAPSE = 1024;
const SIDEBAR_MIN = 264;
const SIDEBAR_MAX = 420;
const SIDEBAR_DEFAULT = 280;
const SIDEBAR_COLLAPSED = 56;
const CENTER_MIN = 400;
const RIGHTBAR_MIN = 300;

export interface PredictedRightbarPresentation {
  readonly shown: boolean;
  readonly track: boolean;
  readonly fullscreen: boolean;
}

export interface StorageReader {
  getItem(key: string): string | null;
}

export interface LiveRightbarReader {
  readonly mountedSessionId: string | undefined;
  isExpanded(): boolean;
  isFullscreen(): boolean;
}

export interface FrameGeometrySnapshot {
  readonly viewportWidth: number;
  readonly sidebarCollapsed: boolean;
  readonly sidebarOccupied: boolean;
  readonly darwin: boolean;
  readonly windowsTitlebar: boolean;
}

interface PersistedRightbarState {
  readonly expanded: boolean;
  readonly mode: "push" | "fullscreen";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampWidth(px: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(px)));
}

/**
 * Parse one Session's persisted right-sidebar layout and apply the same
 * transient-tab restoration rule as `ui-sidebar-right/src/client/persistence.ts`.
 */
export function readPersistedRightbarState(
  storage: StorageReader | undefined,
  sessionId: string,
): PersistedRightbarState | undefined {
  if (storage === undefined) return undefined;
  let raw: string | null;
  try {
    raw = storage.getItem(`${SIDEBAR_RIGHT_STORAGE_PREFIX}${sessionId}`);
  } catch {
    return undefined;
  }
  if (raw === null) return undefined;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }

  if (!isRecord(parsed) || !isRecord(parsed.bySession)) return undefined;
  const entry = parsed.bySession[sessionId];
  if (!isRecord(entry) || !isRecord(entry.layout)) return undefined;

  const layout = entry.layout;
  if (typeof layout.expanded !== "boolean") return undefined;
  const mode =
    layout.mode === "fullscreen" ? "fullscreen" : layout.mode === "push" ? "push" : undefined;
  if (mode === undefined) return undefined;

  if (!layout.expanded) {
    return { expanded: false, mode };
  }

  // Mirror `restoredLayout()` in `ui-sidebar-right/src/client/persistence.ts`:
  // if the layout contains transient `dsh-content://` tabs and closing them leaves
  // no docked tabs remaining, restoration collapses the column back to push mode.
  if (isRecord(layout.tabs) && isRecord(layout.nodes)) {
    let hasTransient = false;
    const persistentTabIds = new Set<string>();
    for (const [id, tab] of Object.entries(layout.tabs)) {
      if (!isRecord(tab) || typeof tab.contentId !== "string") continue;
      if (tab.contentId.startsWith(CONTENT_TAB_PREFIX)) {
        hasTransient = true;
      } else {
        persistentTabIds.add(id);
      }
    }
    if (hasTransient) {
      let hasPersistentDockedTab = false;
      for (const node of Object.values(layout.nodes)) {
        if (
          !isRecord(node) ||
          node.kind !== "pane" ||
          node.host !== "dock" ||
          !Array.isArray(node.tabs)
        )
          continue;
        if (node.tabs.some((tabId) => typeof tabId === "string" && persistentTabIds.has(tabId))) {
          hasPersistentDockedTab = true;
          break;
        }
      }
      if (!hasPersistentDockedTab) {
        return { expanded: false, mode: "push" };
      }
    }
  }

  return { expanded: true, mode };
}

function readSavedSidebarWidth(storage: StorageReader | undefined): number {
  if (storage === undefined) return SIDEBAR_DEFAULT;
  try {
    const raw = storage.getItem(LAYOUT_WIDTHS_STORAGE_KEY);
    if (raw === null) return SIDEBAR_DEFAULT;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return SIDEBAR_DEFAULT;
    const width = parsed.sidebar;
    if (typeof width === "number" && Number.isFinite(width) && width > 0) {
      return clampWidth(width, SIDEBAR_MIN, SIDEBAR_MAX);
    }
  } catch {
    // Ignore unreadable storage; fall back to contract default.
  }
  return SIDEBAR_DEFAULT;
}

/**
 * Determine whether a normal (non-fullscreen) right panel fits beside a 400px
 * center column, matching `AppFrame.tsx`'s `normal.rightbar > 0` eligibility check.
 */
function canShowNormalRightbar(
  geometry: FrameGeometrySnapshot,
  storage: StorageReader | undefined,
): boolean {
  const { viewportWidth, sidebarCollapsed, sidebarOccupied, darwin, windowsTitlebar } = geometry;
  if (!(viewportWidth > 0)) return true;

  const narrow = viewportWidth < SIDEBAR_AUTO_COLLAPSE;
  const drawer = sidebarOccupied && viewportWidth < SIDEBAR_DRAWER_BREAKPOINT && !windowsTitlebar;
  const collapsedWidth =
    !sidebarOccupied || drawer || darwin || windowsTitlebar ? 0 : SIDEBAR_COLLAPSED;

  // Opening a rightbar on a narrow viewport automatically collapses the left sidebar.
  const effectiveSidebar =
    !sidebarOccupied || sidebarCollapsed || narrow
      ? collapsedWidth
      : readSavedSidebarWidth(storage);

  const available = viewportWidth - effectiveSidebar - CENTER_MIN;
  return available >= RIGHTBAR_MIN;
}

/**
 * Predict the right-sidebar presentation for `sessionId` before React renders it.
 */
export function predictRightbarPresentation(
  sessionId: string,
  live: LiveRightbarReader,
  storage: StorageReader | undefined,
  geometry: FrameGeometrySnapshot,
): PredictedRightbarPresentation {
  const autoFullscreen =
    geometry.viewportWidth > 0 && geometry.viewportWidth < AUTO_FULLSCREEN_BREAKPOINT;

  // 1. Live in-memory surface (covers retained sessions and transient content tabs
  //    that stay mounted in memory even though persistence discards them on reload).
  if (live.mountedSessionId === sessionId && live.isExpanded()) {
    const fullscreen = autoFullscreen || live.isFullscreen();
    if (!fullscreen && !canShowNormalRightbar(geometry, storage)) {
      return { shown: false, track: false, fullscreen: false };
    }
    return { shown: true, track: !autoFullscreen, fullscreen };
  }

  // 2. Persisted layout in localStorage (covers cold sessions whose store has not
  //    been minted by React yet; live close writes synchronously to localStorage).
  const persisted = readPersistedRightbarState(storage, sessionId);
  if (persisted === undefined || !persisted.expanded) {
    return { shown: false, track: false, fullscreen: false };
  }

  const fullscreen = autoFullscreen || persisted.mode === "fullscreen";
  if (!fullscreen && !canShowNormalRightbar(geometry, storage)) {
    return { shown: false, track: false, fullscreen: false };
  }

  return { shown: true, track: !autoFullscreen, fullscreen };
}
