/** Shared Host/Client configuration contract for `dsh-sidebar-enhance`. */

export interface SidebarEnhanceConfig {
  /**
   * Automatically collapse the L2 panel when switching to an L1 section that
   * only owns a main-area panel and has no L2 panel of its own (e.g. Plugins, Schedules).
   */
  autoCollapseOnMainPanel: boolean
  /** Default L1 section id activated on startup when available. */
  defaultSection: string
}
