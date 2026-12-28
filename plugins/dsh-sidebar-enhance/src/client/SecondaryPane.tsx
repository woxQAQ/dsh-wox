/**
 * L2 Contextual Section Pane.
 *
 * Displays the concrete menu for `activePaneSectionId`:
 * - Built-in `'workspaces'`: brand/title header, New Session row (`sidebar.session.action`),
 *   and the scroll-handed-off `sidebar.workspaces` browser (kept mounted while `wide` so
 *   watermarks, manual ordering, dialogs, and `Mod+K` search state never reset across L1 switches).
 * - Any extension section: header with section label + `sidebar.section.header.action`,
 *   and the keyed `sidebar.section.panel` body.
 */

import { Activity, memo, useMemo, useState, type ReactNode } from 'react'
import type { PropsLocale, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SidebarSectionHookContext } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import {
  WORKSPACES_SECTION_ID,
  type ResolvedSidebarSection,
  type SelectSectionOptions,
  type SidebarSectionId,
} from './contract.ts'
import { NewChatIcon, PanelLeftIcon } from './icons.tsx'
import { ShortcutKeys, Tooltip } from './primitives.tsx'

const EMPTY_OWNER = {} as const
const SESSION_ACTION_OWNER = { wide: true } as const

export interface SecondaryPaneProps
  extends PropsRenderSlots<
    | 'sidebar.brand.name'
    | 'sidebar.session.action'
    | 'sidebar.workspaces'
    | 'sidebar.section.panel'
    | 'sidebar.section.header.action'
  >,
    PropsLocale<'sidebar.enhance'> {
  readonly hidden: boolean
  readonly collapsed: boolean
  readonly activeSection: ResolvedSidebarSection | undefined
  readonly activePaneSectionId: SidebarSectionId
  readonly sections: readonly ResolvedSidebarSection[]
  readonly drawer: boolean
  readonly canStartSession: boolean
  readonly sectionHookContext: SidebarSectionHookContext
  readonly toggleShortcutKeys?: readonly string[] | undefined
  readonly toggleShortcutAria?: string | undefined
  readonly newSessionShortcutKeys?: readonly string[] | undefined
  readonly newSessionShortcutAria?: string | undefined
  readonly onToggleSidebar: () => void
  readonly onNewSession: () => void
  readonly onExpandSidebar: () => void
  readonly onCollapseSidebar: () => void
  readonly onSelectSection: (id: SidebarSectionId, options?: SelectSectionOptions) => void
  readonly onExpandWorkspaces: () => void
}

// Mount on first visit. Activity keeps local state and DOM scroll offsets while
// disconnecting effects (including global keyboard handlers) in inactive panels.
function ExtensionPane({ active, render }: { active: boolean; render: () => ReactNode }) {
  const [visited, setVisited] = useState(active)
  if (!visited && !active) return null
  if (!visited) setVisited(true)
  return <Activity mode={active ? 'visible' : 'hidden'}>{render()}</Activity>
}

export const SecondaryPane = memo(function SecondaryPane({
  hidden,
  collapsed,
  activeSection,
  activePaneSectionId,
  sections,
  drawer,
  canStartSession,
  sectionHookContext,
  toggleShortcutKeys,
  toggleShortcutAria,
  newSessionShortcutKeys,
  newSessionShortcutAria,
  onToggleSidebar,
  onNewSession,
  onExpandSidebar,
  onCollapseSidebar,
  onSelectSection,
  onExpandWorkspaces,
  renderSlot,
  t,
}: SecondaryPaneProps) {
  const isWorkspaces = activePaneSectionId === WORKSPACES_SECTION_ID
  const headerTitle = activeSection?.label ?? t('section.workspaces')

  const brandNameOpts = useMemo(
    () => ({ fallback: <span className="dse-pane-title">{headerTitle}</span> }),
    [headerTitle],
  )

  const workspacesOwnerProps = useMemo(
    () => ({ wide: true, collapsed, expandSidebar: onExpandWorkspaces }),
    [collapsed, onExpandWorkspaces],
  )

  const workspacesRenderOpts = useMemo(
    () => ({ hookContext: sectionHookContext }),
    [sectionHookContext],
  )

  const sessionActionOpts = useMemo(
    () => ({
      children: (
        <button
          type="button"
          className="dse-new-session-btn"
          aria-label={t('session.new.label')}
          aria-keyshortcuts={newSessionShortcutAria}
          onClick={onNewSession}
        >
          <span className="dse-new-session-main">
            <NewChatIcon size={14} />
            <span className="dse-new-session-label">{t('session.new')}</span>
          </span>
          {newSessionShortcutKeys !== undefined && newSessionShortcutKeys.length > 0 && (
            <span className="dse-new-session-shortcut">
              <ShortcutKeys keys={newSessionShortcutKeys} />
            </span>
          )}
        </button>
      ),
    }),
    [newSessionShortcutAria, newSessionShortcutKeys, onNewSession, t],
  )

  return (
    <section
      className="dse-pane"
      aria-label={t('section.paneLabel')}
      data-sidebar-pane={activePaneSectionId}
      hidden={hidden}
      aria-hidden={hidden || undefined}
      inert={hidden}
    >
      {/* L2 Header */}
      <header className="dse-pane-header" data-window-drag>
        <div className="dse-pane-title-wrap">
          {isWorkspaces
            ? renderSlot('sidebar.brand.name', EMPTY_OWNER, brandNameOpts)
            : <span className="dse-pane-title">{headerTitle}</span>}
        </div>
        <div className="dse-pane-header-actions">
          {!isWorkspaces && renderSlot('sidebar.section.header.action', { sectionId: activePaneSectionId })}
          <Tooltip label={t('toggle.collapse')} shortcutKeys={toggleShortcutKeys} side="bottom">
            <button
              type="button"
              data-sidebar-toggle={!collapsed || undefined}
              data-modal-autofocus={drawer && !collapsed ? true : undefined}
              className="dse-icon-btn"
              aria-label={t('toggle.collapse')}
              aria-keyshortcuts={toggleShortcutAria}
              onClick={onToggleSidebar}
            >
              <PanelLeftIcon size={16} />
            </button>
          </Tooltip>
        </div>
      </header>

      {/* Workspaces L2 view: kept mounted across collapse and L1 switches so watermarks,
          ordering, scroll position & Mod+K search survive without cold remounts */}
      <div
        className="dse-pane-workspaces"
        hidden={!isWorkspaces}
        aria-hidden={!isWorkspaces || undefined}
      >
        {canStartSession && (
          <div className="dse-new-session-row">
            {renderSlot('sidebar.session.action', SESSION_ACTION_OWNER, sessionActionOpts)}
          </div>
        )}

        <div className="dse-scroll-region">
          <div className="dse-scroll-area" data-sidebar-scrollport="">
            <div className="dse-workspaces-host">
              {renderSlot('sidebar.workspaces', workspacesOwnerProps, workspacesRenderOpts)}
            </div>
          </div>
          <span className="dse-scroll-fade" aria-hidden="true" />
        </div>
      </div>

      {sections.map(({ id, hasPanel }) => {
        if (!hasPanel || id === WORKSPACES_SECTION_ID) return null
        return (
          <ExtensionPane key={id} active={id === activePaneSectionId} render={() => (
            <div className="dse-pane-extension" data-sidebar-extension-pane={id}>
              {renderSlot('sidebar.section.panel', {
                sectionId: id,
                wide: true,
                expandSidebar: onExpandSidebar,
                collapseSidebar: onCollapseSidebar,
                selectSection: onSelectSection,
              }, {
                entryKey: id,
                fallback: (
                  <div className="dse-pane-empty">
                    <p>{t('section.empty')}</p>
                  </div>
                ),
              })}
            </div>
          )} />
        )
      })}
    </section>
  )
})
