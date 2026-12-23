/**
 * Host half of `dsh-sidebar-enhance`: exposes volatile configuration synced
 * to the browser face by `@deepseek-ai/dsh-client-modules`.
 */

import Schema from '@deepseek-ai/schemastery'
import type { SidebarEnhanceConfig } from './types.ts'

export type { SidebarEnhanceConfig } from './types.ts'

export const name = 'sidebar-enhance'

export const Config = Schema.object({
  autoCollapseOnMainPanel: Schema.boolean()
    .default(true)
    .volatile()
    .description('Auto-collapse the L2 pane when selecting a main-only L1 section without an L2 panel.'),
  defaultSection: Schema.string()
    .default('workspaces')
    .volatile()
    .description('Initial L1 section id selected on startup.'),
})

export function apply(): void {
  // All UI and slot registrations live in the browser half (`./client`).
}
