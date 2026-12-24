/** Shared Host/Client configuration contract for `dsh-sidebar-enhance`. */

export type SidebarResizeMode = 'preview' | 'live'

export interface SidebarEnhanceConfig {
  /**
   * Automatically collapse the L2 panel when switching to an L1 section that
   * only owns a main-area panel and has no L2 panel of its own (e.g. Plugins, Schedules).
   */
  autoCollapseOnMainPanel: boolean
  /** Default L1 section id activated on startup when available. */
  defaultSection: string
  /**
   * Layout resize strategy while dragging left/right sidebar handles:
   * - `'preview'` (default): moves a GPU-composited guide line with zero mid-drag
   *   layout reflow or `ResizeObserver` churn, committing once on pointer release.
   * - `'live'`: updates `AppFrame` column tracks directly on every animation frame.
   */
  resizeMode: SidebarResizeMode
}
