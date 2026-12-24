/**
 * Pure navigation state machine & unified section registry (`LeftSidebarController`).
 *
 * Merges three sources into one canonical ordered section table:
 * 1. Built-in `workspaces` section (default L1 zone, paired with `sidebar.workspaces`)
 * 2. Extension sections via `ctx.leftSidebar.registerSection()` and/or pure slots
 *    (`sidebar.sections` + `sidebar.section.panel`)
 * 3. Bridged stock `sidebar.panellist` entries (e.g. Plugins, Schedules)
 *
 * Enforces deterministic L2 collapse semantics:
 * - Clicking a main-only section (no L2 panel) switches the main panel and collapses L2
 *   so stale Workspaces navigation never lingers beside a full-area panel.
 * - Returning to Conversation (or selecting any L2-backed section) cleanly restores L2.
 */

import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import {
  WORKSPACES_SECTION_ID,
  type ILeftSidebarService,
  type LeftSidebarSectionDefinition,
  type LeftSidebarState,
  type ResolvedSidebarSection,
  type SelectSectionOptions,
  type SidebarSectionGroup,
  type SidebarSectionId,
} from './contract.ts'
import { FIXED_PANEL_ID } from './panel-pins.ts'
import { createObservableStore, type ObservableSnapshot } from './store.ts'

export interface SlotEntryMetadata {
  readonly id?: string | undefined
  readonly key?: string | undefined
  readonly order?: number | undefined
  readonly label?: string | (() => string) | undefined
}

export interface LeftSidebarHostBridge {
  /** Read current slot entries for a given slot name. */
  getSlotEntries(slotName: string): readonly SlotEntryMetadata[]
  /** Read the currently active main-area panel id (`null` = Conversation). */
  getActiveMainPanelId(): MainPanelId | null
  /** Select a main-area panel (`null` = Conversation). */
  selectMainPanel(id: MainPanelId | null): void
  /** Toggle sidebar collapse via `ctx.layout.toggleSidebar()`. */
  toggleLayoutSidebar(): void
  /** Resolve localized label for the built-in Workspaces section. */
  getWorkspacesLabel(): string
  /** Read unpinned `sidebar.panellist` ids. */
  getUnpinnedPanelIds(): readonly string[]
  /** Whether `sidebar.panellist.actions` (More menu) is mounted. */
  hasPanelActions(): boolean
  /** Optional analytics callback matching stock `ui-sidebar` official entries. */
  trackEntryClick?(attributes: { menu_name: string; position: string }): void
}

function resolveLabel(label: string | (() => string) | undefined, fallback: string): string {
  if (typeof label === 'function') {
    const resolved = label()
    return resolved.length > 0 ? resolved : fallback
  }
  return typeof label === 'string' && label.length > 0 ? label : fallback
}

function sectionsEqual(a: readonly ResolvedSidebarSection[], b: readonly ResolvedSidebarSection[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!
    const right = b[i]!
    if (
      left.id !== right.id ||
      left.label !== right.label ||
      left.order !== right.order ||
      left.group !== right.group ||
      left.source !== right.source ||
      left.hasPanel !== right.hasPanel ||
      left.mainPanelId !== right.mainPanelId ||
      left.hasCustomIcon !== right.hasCustomIcon ||
      left.onActivate !== right.onActivate
    ) {
      return false
    }
  }
  return true
}

function officialAnalyticsName(id: string): 'plugin' | 'cron' | undefined {
  if (id === 'plugins') return 'plugin'
  return id === 'schedules' ? 'cron' : undefined
}

interface RegisteredServiceSection {
  readonly seq: number
  readonly def: LeftSidebarSectionDefinition
}

export class LeftSidebarController implements ILeftSidebarService {
  private readonly serviceSections = new Map<SidebarSectionId, RegisteredServiceSection>()
  private nextSeq = 1
  private activeId: SidebarSectionId
  private lastPanelId: SidebarSectionId = WORKSPACES_SECTION_ID
  private collapsed = false
  private drawer = false
  private collapsedByMainPanel = false
  private selectingMainPanel = false
  private autoCollapseOnMainPanel: boolean
  private readonly sectionsStore = createObservableStore<readonly ResolvedSidebarSection[]>([])
  private readonly stateStore: ReturnType<typeof createObservableStore<LeftSidebarState>>

  readonly sections: ObservableSnapshot<readonly ResolvedSidebarSection[]>
  readonly state: ObservableSnapshot<LeftSidebarState>

  constructor(
    private readonly bridge: LeftSidebarHostBridge,
    options?: { autoCollapseOnMainPanel?: boolean; defaultSection?: string },
  ) {
    this.autoCollapseOnMainPanel = options?.autoCollapseOnMainPanel ?? true
    this.activeId = options?.defaultSection || WORKSPACES_SECTION_ID
    const initialSections = this.computeSections()
    this.sectionsStore.set(initialSections)
    this.reconcileActiveSection(initialSections)
    this.stateStore = createObservableStore<LeftSidebarState>(this.buildState(initialSections))

    this.sections = {
      getSnapshot: () => this.sectionsStore.getSnapshot(),
      subscribe: (listener) => this.sectionsStore.subscribe(listener),
    }
    this.state = {
      getSnapshot: () => this.stateStore.getSnapshot(),
      subscribe: (listener) => this.stateStore.subscribe(listener),
    }
  }

  get activeSectionId(): SidebarSectionId {
    return this.activeId
  }

  setAutoCollapseOnMainPanel(enabled: boolean): void {
    this.autoCollapseOnMainPanel = enabled
  }

  registerSection(definition: LeftSidebarSectionDefinition): () => void {
    if (!definition.id || definition.id.trim().length === 0) {
      throw new Error('leftSidebar.registerSection: section id must be a non-empty string')
    }
    if (this.serviceSections.has(definition.id)) {
      throw new Error(`leftSidebar.registerSection: section "${definition.id}" is already registered`)
    }
    const seq = this.nextSeq++
    this.serviceSections.set(definition.id, { seq, def: definition })
    this.refresh()
    return () => {
      const current = this.serviceSections.get(definition.id)
      if (current?.seq !== seq) return
      this.serviceSections.delete(definition.id)
      this.refresh()
    }
  }

  /** Recompute merged section table from built-in, service definitions, slots, and panellist. */
  refresh(): void {
    const nextSections = this.computeSections()
    const prevSections = this.sectionsStore.getSnapshot()
    const listChanged = !sectionsEqual(prevSections, nextSections)
    const effectiveSections = listChanged ? nextSections : prevSections
    if (listChanged) {
      this.sectionsStore.set(effectiveSections)
    }
    this.reconcileActiveSection(effectiveSections)
    this.publishState(effectiveSections)
  }

  /** Mirror live `AppFrame` column props (`collapsed`, `drawer`) into controller state. */
  syncLayoutGeometry(collapsed: boolean, drawer: boolean): void {
    if (this.collapsed === collapsed && this.drawer === drawer) return
    this.collapsed = collapsed
    this.drawer = drawer
    if (!collapsed) {
      // User or layout expanded the sidebar manually; no longer auto-collapsed.
      this.collapsedByMainPanel = false
    }
    this.publishState(this.sectionsStore.getSnapshot())
  }

  /** React to external `ctx.layout.panelInfo` changes (e.g. More menu, session open, New Session). */
  syncMainPanel(panelId: MainPanelId | null): void {
    // Ignore synchronous re-entrant notifications caused by our own `selectMainPanel()` call;
    // the initiating method owns the follow-up collapse/expand transition.
    if (this.selectingMainPanel) return
    const sections = this.sectionsStore.getSnapshot()
    if (panelId !== null) {
      const target = sections.find((s) => s.id === panelId || s.mainPanelId === panelId)
      if (target !== undefined) {
        this.activeId = target.id
        if (target.hasPanel) {
          this.lastPanelId = target.id
        } else if (this.autoCollapseOnMainPanel && !this.collapsed && !this.drawer) {
          this.collapsedByMainPanel = true
          this.requestToggleSidebar()
        }
        this.publishState(sections)
      }
      return
    }

    // Main area returned to Conversation (`panelId === null`).
    const current = sections.find((s) => s.id === this.activeId)
    if (current !== undefined && !current.hasPanel) {
      this.activeId = this.resolveFallbackPanelSectionId(sections)
      this.lastPanelId = this.activeId
      if (this.collapsedByMainPanel && this.collapsed && !this.drawer) {
        this.collapsedByMainPanel = false
        this.requestToggleSidebar()
      }
      this.publishState(sections)
    }
  }

  activateSection(id: SidebarSectionId): void {
    const sections = this.sectionsStore.getSnapshot()
    const section = sections.find((s) => s.id === id)
    if (section === undefined) return

    const official = officialAnalyticsName(section.id)
    if (official !== undefined) {
      this.bridge.trackEntryClick?.({ menu_name: official, position: 'sidebar' })
    }

    if (section.onActivate !== undefined) {
      section.onActivate()
      return
    }

    const currentMain = this.bridge.getActiveMainPanelId()

    if (section.hasPanel) {
      const mainAlreadyMatches = section.mainPanelId === undefined || currentMain === section.mainPanelId
      if (this.activeId === section.id && mainAlreadyMatches) {
        // Clicking the already-active L2 section toggles L2 collapse/expand.
        this.collapsedByMainPanel = false
        this.requestToggleSidebar()
        this.publishState(sections)
        return
      }

      this.activeId = section.id
      this.lastPanelId = section.id
      if (section.mainPanelId !== undefined && currentMain !== section.mainPanelId) {
        this.safeSelectMainPanel(section.mainPanelId)
      }
      if (this.collapsed) {
        this.collapsedByMainPanel = false
        this.requestToggleSidebar()
      }
      this.publishState(sections)
      return
    }

    // Main-only section (no L2 panel): switch main panel and auto-collapse L2 so no stale L2 remains.
    this.activeId = section.id
    if (section.mainPanelId !== undefined && currentMain !== section.mainPanelId) {
      this.safeSelectMainPanel(section.mainPanelId)
    }
    if (this.autoCollapseOnMainPanel && !this.collapsed && !this.drawer) {
      this.collapsedByMainPanel = true
      this.requestToggleSidebar()
    }
    this.publishState(sections)
  }

  selectSection(id: SidebarSectionId, options?: SelectSectionOptions): void {
    const sections = this.sectionsStore.getSnapshot()
    const section = sections.find((s) => s.id === id)
    if (section === undefined) return

    const syncMain = options?.syncMainPanel ?? true
    const shouldExpand = options?.expand ?? true
    const currentMain = this.bridge.getActiveMainPanelId()

    this.activeId = section.id
    if (section.hasPanel) {
      this.lastPanelId = section.id
    }

    if (syncMain && section.mainPanelId !== undefined && currentMain !== section.mainPanelId) {
      this.safeSelectMainPanel(section.mainPanelId)
    }

    if (section.hasPanel) {
      if (shouldExpand && this.collapsed) {
        this.collapsedByMainPanel = false
        this.requestToggleSidebar()
      }
    } else if (this.autoCollapseOnMainPanel && !this.collapsed && !this.drawer) {
      this.collapsedByMainPanel = true
      this.requestToggleSidebar()
    }

    this.publishState(sections)
  }

  toggleSection(id: SidebarSectionId): void {
    this.activateSection(id)
  }

  expand(): void {
    if (!this.collapsed) return
    this.collapsedByMainPanel = false
    this.requestToggleSidebar()
  }

  collapse(): void {
    if (this.collapsed) return
    this.collapsedByMainPanel = false
    this.requestToggleSidebar()
  }

  private requestToggleSidebar(): void {
    // Flip optimistically before React commits `syncLayoutGeometry()` so synchronous
    // follow-up checks in the same tick never read a stale `collapsed` flag and double-toggle.
    this.collapsed = !this.collapsed
    this.bridge.toggleLayoutSidebar()
  }

  private safeSelectMainPanel(panelId: MainPanelId | null): void {
    this.selectingMainPanel = true
    try {
      this.bridge.selectMainPanel(panelId)
    } catch {
      // Main panel may have unregistered concurrently; preserve sidebar stability.
    } finally {
      this.selectingMainPanel = false
    }
  }

  private computeSections(): readonly ResolvedSidebarSection[] {
    const panelSlotKeys = new Set<string>()
    for (const entry of this.bridge.getSlotEntries('sidebar.section.panel')) {
      if (typeof entry.key === 'string' && entry.key.length > 0) {
        panelSlotKeys.add(entry.key)
      }
    }

    const iconSlotMap = new Map<string, { order: number; label: string; seq: number }>()
    let slotSeq = 0
    for (const entry of this.bridge.getSlotEntries('sidebar.sections')) {
      if (typeof entry.id !== 'string' || entry.id.length === 0) continue
      iconSlotMap.set(entry.id, {
        order: entry.order ?? 0,
        label: resolveLabel(entry.label, entry.id),
        seq: slotSeq++,
      })
    }

    const unpinned = this.bridge.hasPanelActions() ? new Set(this.bridge.getUnpinnedPanelIds()) : new Set<string>()
    const panellistMap = new Map<string, { order: number; label: string; seq: number }>()
    let panelSeq = 0
    for (const entry of this.bridge.getSlotEntries('sidebar.panellist')) {
      if (typeof entry.id !== 'string' || entry.id.length === 0) continue
      if (entry.id !== FIXED_PANEL_ID && unpinned.has(entry.id)) continue
      panellistMap.set(entry.id, {
        order: entry.order ?? 0,
        label: resolveLabel(entry.label, entry.id),
        seq: panelSeq++,
      })
    }

    type Ranked = ResolvedSidebarSection & { readonly _rank: number }
    const merged = new Map<string, Ranked>()

    // 1. Built-in Workspaces section (always available as default L1/L2 zone).
    const workspacesOverride = this.serviceSections.get(WORKSPACES_SECTION_ID)?.def
    const workspacesIcon = iconSlotMap.get(WORKSPACES_SECTION_ID)
    merged.set(WORKSPACES_SECTION_ID, {
      id: WORKSPACES_SECTION_ID,
      label: workspacesOverride
        ? resolveLabel(workspacesOverride.label, this.bridge.getWorkspacesLabel())
        : workspacesIcon?.label ?? this.bridge.getWorkspacesLabel(),
      order: workspacesOverride?.order ?? workspacesIcon?.order ?? -1000,
      group: workspacesOverride?.group ?? 'primary',
      source: 'builtin',
      hasPanel: workspacesOverride?.hasPanel ?? true,
      mainPanelId: workspacesOverride && 'mainPanelId' in workspacesOverride ? workspacesOverride.mainPanelId : null,
      hasCustomIcon: workspacesIcon !== undefined,
      ...(workspacesOverride?.onActivate !== undefined ? { onActivate: workspacesOverride.onActivate } : {}),
      _rank: 0,
    })

    // 2. Service-registered sections (`ctx.leftSidebar.registerSection`).
    for (const [id, { seq, def }] of this.serviceSections) {
      if (id === WORKSPACES_SECTION_ID) continue
      const iconMeta = iconSlotMap.get(id)
      const panelMeta = panellistMap.get(id)
      const hasPanel = def.hasPanel ?? panelSlotKeys.has(id)
      const mainPanelId = 'mainPanelId' in def
        ? def.mainPanelId
        : (panelMeta !== undefined ? (id as MainPanelId) : undefined)
      merged.set(id, {
        id,
        label: resolveLabel(def.label, iconMeta?.label ?? panelMeta?.label ?? id),
        order: def.order ?? iconMeta?.order ?? panelMeta?.order ?? 0,
        group: def.group ?? 'primary',
        source: 'extension',
        hasPanel,
        ...(mainPanelId !== undefined ? { mainPanelId } : {}),
        hasCustomIcon: iconMeta !== undefined,
        ...(def.onActivate !== undefined ? { onActivate: def.onActivate } : {}),
        _rank: 1000 + seq,
      })
    }

    // 3. Pure slot-only sections (`sidebar.sections` without `registerSection`).
    for (const [id, iconMeta] of iconSlotMap) {
      if (merged.has(id)) continue
      const panelMeta = panellistMap.get(id)
      merged.set(id, {
        id,
        label: iconMeta.label,
        order: iconMeta.order,
        group: 'primary',
        source: 'extension',
        hasPanel: panelSlotKeys.has(id),
        ...(panelMeta !== undefined ? { mainPanelId: id as MainPanelId } : {}),
        hasCustomIcon: true,
        _rank: 2000 + iconMeta.seq,
      })
    }

    // 4. Bridged stock `sidebar.panellist` entries (e.g. Plugins, Schedules).
    for (const [id, panelMeta] of panellistMap) {
      if (merged.has(id)) continue
      merged.set(id, {
        id,
        label: panelMeta.label,
        order: panelMeta.order,
        group: 'primary',
        source: 'panellist',
        hasPanel: panelSlotKeys.has(id),
        mainPanelId: id as MainPanelId,
        hasCustomIcon: false,
        _rank: 3000 + panelMeta.seq,
      })
    }

    const groupWeight = (group: SidebarSectionGroup): number => (group === 'primary' ? 0 : 1)
    return [...merged.values()]
      .sort((a, b) =>
        (groupWeight(a.group) - groupWeight(b.group)) ||
        (a.order - b.order) ||
        (a._rank - b._rank),
      )
      .map(({ _rank: _ignored, ...section }) => section)
  }

  private resolveFallbackPanelSectionId(sections: readonly ResolvedSidebarSection[]): SidebarSectionId {
    const existingLast = sections.find((s) => s.id === this.lastPanelId && s.hasPanel)
    if (existingLast !== undefined) return existingLast.id
    const firstWithPanel = sections.find((s) => s.hasPanel)
    return firstWithPanel?.id ?? WORKSPACES_SECTION_ID
  }

  private reconcileActiveSection(sections: readonly ResolvedSidebarSection[]): void {
    const activeExists = sections.some((s) => s.id === this.activeId)
    if (!activeExists) {
      this.activeId = this.resolveFallbackPanelSectionId(sections)
    }
    const lastExists = sections.some((s) => s.id === this.lastPanelId && s.hasPanel)
    if (!lastExists) {
      this.lastPanelId = this.resolveFallbackPanelSectionId(sections)
    }
  }

  private buildState(sections: readonly ResolvedSidebarSection[]): LeftSidebarState {
    const active = sections.find((s) => s.id === this.activeId)
    const activePaneSectionId = active?.hasPanel ? active.id : this.resolveFallbackPanelSectionId(sections)
    return {
      activeSectionId: this.activeId,
      activePaneSectionId,
      collapsed: this.collapsed,
      drawer: this.drawer,
      sections,
    }
  }

  private publishState(sections: readonly ResolvedSidebarSection[]): void {
    const next = this.buildState(sections)
    const prev = this.stateStore.getSnapshot()
    if (
      prev.activeSectionId === next.activeSectionId &&
      prev.activePaneSectionId === next.activePaneSectionId &&
      prev.collapsed === next.collapsed &&
      prev.drawer === next.drawer &&
      prev.sections === next.sections
    ) {
      return
    }
    this.stateStore.set(next)
  }
}
