/**
 * Host half of `dsh-sidebar-enhance`: exposes volatile configuration synced
 * to the browser face by `@deepseek-ai/dsh-client-modules`.
 */

import type { Volatile } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { SidebarEnhanceConfig, SidebarResizeMode } from './types.ts'

export type { SidebarEnhanceConfig, SidebarResizeMode } from './types.ts'

export const name = 'sidebar-enhance'

export type Config = {
  readonly [K in keyof SidebarEnhanceConfig]: Volatile<SidebarEnhanceConfig[K]>
}

export const Config = Schema.object({
  autoCollapseOnMainPanel: Schema.boolean()
    .default(true)
    .volatile()
    .description('Auto-collapse the L2 pane when selecting a main-only L1 section without an L2 panel.'),
  defaultSection: Schema.string()
    .default('workspaces')
    .volatile()
    .description('Initial L1 section id selected on startup.'),
  resizeMode: Schema.union(['preview', 'live'] as const)
    .default('preview')
    .volatile()
    .description('Sidebar divider drag mode: "preview" renders a zero-reflow GPU guide line and commits on release; "live" resizes columns every frame.'),
})

export function apply(): void {
  // All UI and slot registrations live in the browser half (`./client`).
}
