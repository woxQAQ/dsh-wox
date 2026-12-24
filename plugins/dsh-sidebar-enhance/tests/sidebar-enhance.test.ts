/**
 * Behavioral tests for `dsh-sidebar-enhance`:
 * 1. Two-level L1/L2 navigation & main-only auto-collapse/restore lifecycle
 * 2. Dual-track extensibility (pure slots + Cordis service) & HMR disposal
 * 3. Built browser artifact (`lib/client.js`) & Host bundle (`lib/index.js`) contract verification
 */

import { describe, expect, it } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import { WORKSPACES_SECTION_ID } from '../src/client/contract.ts'
import { LeftSidebarController, type SlotEntryMetadata } from '../src/client/controller.ts'
import { createPanelPins } from '../src/client/panel-pins.ts'
import { createObservableStore } from '../src/client/store.ts'

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

interface FakeHarness {
  readonly controller: LeftSidebarController
  readonly slots: Map<string, SlotEntryMetadata[]>
  readonly panelPins: ReturnType<typeof createPanelPins>
  readonly state: {
    activeMainPanel: MainPanelId | null
    collapsed: boolean
    drawer: boolean
    hasPanelActions: boolean
    toggleCount: number
    analytics: Array<{ menu_name: string; position: string }>
  }
  addSlot(name: string, entry: SlotEntryMetadata): () => void
  setMainPanelExternally(id: MainPanelId | null): void
  setDrawerMode(drawer: boolean, collapsed?: boolean): void
  flushLayoutGeometry(): void
}

function createHarness(options?: {
  autoCollapseOnMainPanel?: boolean
  defaultSection?: string
  deferredGeometrySync?: boolean
}): FakeHarness {
  const slots = new Map<string, SlotEntryMetadata[]>()
  const panelPins = createPanelPins()
  const state = {
    activeMainPanel: null as MainPanelId | null,
    collapsed: false,
    drawer: false,
    hasPanelActions: true,
    toggleCount: 0,
    analytics: [] as Array<{ menu_name: string; position: string }>,
  }

  let controller!: LeftSidebarController

  const bridge = {
    getSlotEntries: (slotName: string) => slots.get(slotName) ?? [],
    getActiveMainPanelId: () => state.activeMainPanel,
    selectMainPanel: (id: MainPanelId | null) => {
      const changed = state.activeMainPanel !== id
      state.activeMainPanel = id
      if (state.drawer) {
        state.collapsed = true
        if (!options?.deferredGeometrySync) {
          controller.syncLayoutGeometry(state.collapsed, state.drawer)
        }
      }
      // Mirror real `ctx.layout.selectPanel()`: notifies `panelInfo` subscribers synchronously.
      if (changed) {
        controller.syncMainPanel(id)
      }
    },
    toggleLayoutSidebar: () => {
      state.toggleCount += 1
      state.collapsed = !state.collapsed
      if (!options?.deferredGeometrySync) {
        controller.syncLayoutGeometry(state.collapsed, state.drawer)
      }
    },
    getWorkspacesLabel: () => 'Workspaces',
    getUnpinnedPanelIds: () => panelPins.unpinned.getSnapshot(),
    hasPanelActions: () => state.hasPanelActions,
    trackEntryClick: (attrs: { menu_name: string; position: string }) => {
      state.analytics.push(attrs)
    },
  }

  controller = new LeftSidebarController(bridge, options)
  panelPins.unpinned.subscribe(() => { controller.refresh() })

  return {
    controller,
    slots,
    panelPins,
    state,
    addSlot(name, entry) {
      const list = slots.get(name) ?? []
      list.push(entry)
      slots.set(name, list)
      controller.refresh()
      return () => {
        const current = slots.get(name)
        if (!current) return
        const idx = current.indexOf(entry)
        if (idx >= 0) current.splice(idx, 1)
        controller.refresh()
      }
    },
    setMainPanelExternally(id) {
      state.activeMainPanel = id
      controller.syncMainPanel(id)
    },
    setDrawerMode(drawer, collapsed) {
      state.drawer = drawer
      if (collapsed !== undefined) state.collapsed = collapsed
      controller.syncLayoutGeometry(state.collapsed, state.drawer)
    },
    flushLayoutGeometry() {
      controller.syncLayoutGeometry(state.collapsed, state.drawer)
    },
  }
}

describe('LeftSidebarController two-level navigation behavior', () => {
  it('promotes stock sidebar.panellist entries to L1 and auto-collapses L2 for main-only panels', () => {
    const h = createHarness()
    h.addSlot('sidebar.panellist', { id: 'plugins', order: 10, label: 'Plugins' })
    h.addSlot('sidebar.panellist', { id: 'schedules', order: 20, label: 'Schedules' })

    const initial = h.controller.state.getSnapshot()
    expect(initial.sections.map((s) => s.id)).toEqual(['workspaces', 'plugins', 'schedules'])
    expect(initial.activeSectionId).toBe(WORKSPACES_SECTION_ID)
    expect(initial.activePaneSectionId).toBe(WORKSPACES_SECTION_ID)
    expect(initial.collapsed).toBe(false)

    // Clicking Plugins (main-only, no L2) switches main panel and collapses L2 so Workspaces doesn't linger.
    h.controller.activateSection('plugins')
    expect(h.state.activeMainPanel).toBe('plugins' as MainPanelId)
    expect(h.state.collapsed).toBe(true)
    expect(h.controller.activeSectionId).toBe('plugins')
    expect(h.state.analytics).toEqual([{ menu_name: 'plugin', position: 'sidebar' }])

    // External navigation returning to Conversation (e.g. New Session / opening a session) restores Workspaces & L2.
    h.setMainPanelExternally(null)
    expect(h.controller.activeSectionId).toBe(WORKSPACES_SECTION_ID)
    expect(h.state.collapsed).toBe(false)

    // Switching to Schedules collapses L2 again; clicking Workspaces directly switches main to null and expands L2.
    h.controller.activateSection('schedules')
    expect(h.state.activeMainPanel).toBe('schedules' as MainPanelId)
    expect(h.state.collapsed).toBe(true)

    h.controller.activateSection(WORKSPACES_SECTION_ID)
    expect(h.state.activeMainPanel).toBeNull()
    expect(h.state.collapsed).toBe(false)
    expect(h.controller.activeSectionId).toBe(WORKSPACES_SECTION_ID)

    // Clicking active Workspaces again toggles L2 collapse/expand.
    h.controller.activateSection(WORKSPACES_SECTION_ID)
    expect(h.state.collapsed).toBe(true)
    h.controller.activateSection(WORKSPACES_SECTION_ID)
    expect(h.state.collapsed).toBe(false)
  })

  it('keeps L2 open on main-only panels when autoCollapseOnMainPanel is disabled', () => {
    const h = createHarness({ autoCollapseOnMainPanel: false })
    h.addSlot('sidebar.panellist', { id: 'plugins', order: 10, label: 'Plugins' })

    h.controller.activateSection('plugins')
    expect(h.state.activeMainPanel).toBe('plugins' as MainPanelId)
    expect(h.state.collapsed).toBe(false)
    expect(h.controller.state.getSnapshot().activePaneSectionId).toBe(WORKSPACES_SECTION_ID)
  })

  it('supports zero-coupling pure-slot extensions and Cordis service extensions seamlessly', () => {
    const h = createHarness()
    h.addSlot('sidebar.panellist', { id: 'plugins', order: 50, label: 'Plugins' })

    // Track A: pure slot extension (no ctx.leftSidebar.registerSection call).
    const dropPromptsIcon = h.addSlot('sidebar.sections', { id: 'prompts', order: 5, label: 'Prompts' })
    const dropPromptsPanel = h.addSlot('sidebar.section.panel', { key: 'prompts' })

    // Track B: Cordis service extension placed in bottom rail band.
    const dropDocsMeta = h.controller.registerSection({
      id: 'docs',
      label: () => 'Docs',
      group: 'bottom',
      order: 10,
      hasPanel: true,
    })

    const sections = h.controller.sections.getSnapshot()
    expect(sections.map((s) => `${s.group}:${s.id}:${s.hasPanel}`)).toEqual([
      'primary:workspaces:true',
      'primary:prompts:true',
      'primary:plugins:false',
      'bottom:docs:true',
    ])

    // Duplicate service section registration throws deterministically.
    expect(() => h.controller.registerSection({ id: 'docs', label: 'Duplicate' })).toThrow()

    // Activate slot-only L2 extension: switches L2 pane without touching Conversation main panel.
    h.controller.activateSection('prompts')
    expect(h.controller.state.getSnapshot().activeSectionId).toBe('prompts')
    expect(h.controller.state.getSnapshot().activePaneSectionId).toBe('prompts')
    expect(h.state.collapsed).toBe(false)
    expect(h.state.activeMainPanel).toBeNull()

    // Switch to bottom-band Docs extension, then dispose it -> safely falls back to Workspaces.
    h.controller.activateSection('docs')
    expect(h.controller.activeSectionId).toBe('docs')
    dropDocsMeta()
    expect(h.controller.activeSectionId).toBe(WORKSPACES_SECTION_ID)

    // Switch back to slot-only Prompts extension and dispose it -> also falls back to Workspaces.
    h.controller.activateSection('prompts')
    expect(h.controller.activeSectionId).toBe('prompts')
    dropPromptsIcon()
    dropPromptsPanel()
    expect(h.controller.activeSectionId).toBe(WORKSPACES_SECTION_ID)
    expect(h.controller.state.getSnapshot().activePaneSectionId).toBe(WORKSPACES_SECTION_ID)
  })

  it('upgrades a bridged panellist entry to L2-capable when an extension attaches sidebar.section.panel', () => {
    const h = createHarness()
    h.addSlot('sidebar.panellist', { id: 'schedules', order: 10, label: 'Schedules' })
    h.addSlot('sidebar.section.panel', { key: 'schedules' })

    const schedules = h.controller.sections.getSnapshot().find((s) => s.id === 'schedules')
    expect(schedules?.hasPanel).toBe(true)

    // Clicking Schedules now keeps L2 open and selects both main='schedules' and L2='schedules'.
    h.controller.activateSection('schedules')
    expect(h.state.activeMainPanel).toBe('schedules' as MainPanelId)
    expect(h.state.collapsed).toBe(false)
    expect(h.controller.state.getSnapshot().activePaneSectionId).toBe('schedules')
  })

  it('does not double-toggle L2 when selectMainPanel notifies panelInfo synchronously before React commits geometry', () => {
    const h = createHarness({ deferredGeometrySync: true })
    h.addSlot('sidebar.panellist', { id: 'plugins', order: 10, label: 'Plugins' })
    h.addSlot('sidebar.panellist', { id: 'schedules', order: 20, label: 'Schedules' })
    h.addSlot('sidebar.panellist', { id: 'forge-review', order: 30, label: 'Code Review' })

    // Switching from Workspaces to a main-only L1 section must toggle layout sidebar exactly once.
    h.controller.activateSection('forge-review')
    expect(h.state.activeMainPanel).toBe('forge-review' as MainPanelId)
    expect(h.state.toggleCount).toBe(1)
    expect(h.state.collapsed).toBe(true)
    expect(h.controller.state.getSnapshot().collapsed).toBe(true)

    // Switching to another main-only section even before React flushes `syncLayoutGeometry()` must stay collapsed.
    h.controller.activateSection('schedules')
    expect(h.state.activeMainPanel).toBe('schedules' as MainPanelId)
    expect(h.state.toggleCount).toBe(1)
    expect(h.state.collapsed).toBe(true)

    // React commits collapsed geometry, then returning to Workspaces expands exactly once.
    h.flushLayoutGeometry()
    h.controller.activateSection(WORKSPACES_SECTION_ID)
    expect(h.state.activeMainPanel).toBeNull()
    expect(h.state.toggleCount).toBe(2)
    expect(h.state.collapsed).toBe(false)

    // `selectSection()` targeting a main-only panel also toggles exactly once without re-entrant cancellation.
    h.controller.selectSection('plugins')
    expect(h.state.activeMainPanel).toBe('plugins' as MainPanelId)
    expect(h.state.toggleCount).toBe(3)
    expect(h.state.collapsed).toBe(true)

    // External return to Conversation restores L2 exactly once.
    h.setMainPanelExternally(null)
    expect(h.controller.activeSectionId).toBe(WORKSPACES_SECTION_ID)
    expect(h.state.toggleCount).toBe(4)
    expect(h.state.collapsed).toBe(false)
  })

  it('respects panel pin state for customizable panellist entries while keeping plugins fixed', () => {
    const h = createHarness()
    h.addSlot('sidebar.panellist', { id: 'plugins', order: 10, label: 'Plugins' })
    h.addSlot('sidebar.panellist', { id: 'schedules', order: 20, label: 'Schedules' })

    h.panelPins.setPinned('plugins', false)
    h.panelPins.setPinned('schedules', false)
    expect(h.controller.sections.getSnapshot().map((s) => s.id)).toEqual(['workspaces', 'plugins'])

    h.panelPins.setPinned('schedules', true)
    expect(h.controller.sections.getSnapshot().map((s) => s.id)).toEqual(['workspaces', 'plugins', 'schedules'])
  })
})

describe('Built plugin bundle & DSH manifest verification', () => {
  it('verifies package.json, cordis.patch.yml, locale metadata, and icon.svg', () => {
    const pkg = JSON.parse(readFileSync(join(pluginRoot, 'package.json'), 'utf8'))
    expect(pkg.name).toBe('dsh-sidebar-enhance')
    expect(pkg.exports['.']).toBe('./lib/index.js')
    expect(pkg.exports['./client']).toBe('./lib/client.js')
    expect(pkg.exports['./icon']).toBe('./icon.svg')
    expect(pkg.dsh.bundle.patch).toBe('./cordis.patch.yml')
    expect(pkg.dsh.client.platform).toBe('web')

    const patch = readFileSync(join(pluginRoot, 'cordis.patch.yml'), 'utf8')
    expect(patch).toContain('id: ui-sidebar')
    expect(patch).toContain('disabled: true')
    expect(patch).toContain('name: dsh-sidebar-enhance')

    const enLocale = JSON.parse(readFileSync(join(pluginRoot, 'locale', 'en.json'), 'utf8'))
    const zhLocale = JSON.parse(readFileSync(join(pluginRoot, 'locale', 'zh.json'), 'utf8'))
    expect(typeof enLocale.meta.title).toBe('string')
    expect(typeof zhLocale.meta.title).toBe('string')

    const iconSvg = readFileSync(join(pluginRoot, 'icon.svg'), 'utf8')
    expect(iconSvg).toContain('<svg')
  })

  it('loads built Host entry with volatile Config defaults', async () => {
    const hostPath = join(pluginRoot, 'lib', 'index.js')
    expect(existsSync(hostPath)).toBe(true)
    const hostMod = await import(hostPath)
    expect(hostMod.name).toBe('sidebar-enhance')
    expect(typeof hostMod.apply).toBe('function')
    const resolved = hostMod.Config({})
    expect(resolved.autoCollapseOnMainPanel.get()).toBe(true)
    expect(resolved.defaultSection.get()).toBe('workspaces')
  })

  it('loads built Client ModuleLoader artifact, verifies allowed externals, slot declarations, and ctx.leftSidebar', () => {
    const clientPath = join(pluginRoot, 'lib', 'client.js')
    expect(existsSync(clientPath)).toBe(true)
    const source = readFileSync(clientPath, 'utf8')

    let registered: {
      id: string
      factory: (req: (id: string) => unknown) => Record<string, unknown>
      meta?: () => { stylesheets?: Record<string, { text: () => string }> }
    } | undefined

    const loader = {
      load(entry: typeof registered) {
        registered = entry
      },
    }

    // Execute the compiled client bundle against a sandboxed window.__ModuleLoader__.
    const runBundle = new Function('window', source)
    runBundle({ __ModuleLoader__: loader })

    expect(registered).toBeDefined()
    expect(registered!.id).toBe('dsh-sidebar-enhance')

    const requestedExternals: string[] = []
    const fakeReact = {
      memo: (fn: unknown) => fn,
      useCallback: (fn: unknown) => fn,
      useEffect: () => {},
      useLayoutEffect: () => {},
      useMemo: (fn: () => unknown) => fn(),
      useRef: (v: unknown) => ({ current: v }),
      useState: (v: unknown) => [typeof v === 'function' ? (v as () => unknown)() : v, () => {}],
      Fragment: Symbol('Fragment'),
    }
    const fakeRuntime = { jsx: () => null, jsxs: () => null, Fragment: fakeReact.Fragment }
    const fakeReactDom = { createPortal: (node: unknown) => node }

    const exportsObj = registered!.factory((specifier) => {
      requestedExternals.push(specifier)
      if (specifier === 'react') return fakeReact
      if (specifier === 'react/jsx-runtime') return fakeRuntime
      if (specifier === 'react-dom') return fakeReactDom
      throw new Error(`Unexpected runtime external requested: ${specifier}`)
    })

    // Confirm zero runtime dependency on ui-primitives or internal DSH client packages.
    expect(new Set(requestedExternals)).toEqual(new Set(['react', 'react/jsx-runtime', 'react-dom']))
    expect(exportsObj.inject).toEqual(['slots', 'layout', 'uiWorkspace', 'locale', 'shortcuts'])
    expect(typeof exportsObj.apply).toBe('function')

    // Confirm stylesheet metadata is emitted cleanly without redundant nested scroll-state container.
    const meta = registered!.meta?.()
    const cssText = meta?.stylesheets?.['src/client/sidebar-enhance.css']?.text() ?? ''
    expect(cssText).toContain('.dse-root')
    expect(cssText).toContain('.dse-rail')
    expect(cssText).toContain('.dse-pane')
    expect(cssText).toContain('.dse-pane[hidden]')
    expect(cssText).toContain('contain: layout style;')
    expect(cssText).not.toContain('container-type: scroll-state')
    expect(cssText).toContain('--dsh-sidebar-inline-padding')

    // Run `apply(fakeCtx)` and verify all standard + extensible slots & `ctx.leftSidebar` service.
    const cleanups: Array<() => void> = []
    const registeredFactories: string[] = []
    const registeredSlots: Array<{ name: string; children?: Record<string, unknown>; inject?: () => Record<string, unknown> }> = []
    const providedServices = new Map<string, unknown>()
    const registeredLocales: string[] = []
    const slotEntries = new Map<string, Array<{ options: Record<string, unknown> }>>()
    const slotListeners = new Map<string, Set<() => void>>()
    let layoutToggles = 0

    const panelInfoStore = createObservableStore<{ activePanelId: MainPanelId | null }>({ activePanelId: null })
    const shortcutsStore = createObservableStore<readonly unknown[]>([])

    const emitSlot = (name: string) => {
      for (const listener of slotListeners.get(name) ?? []) listener()
    }

    const fakeCtx = {
      effect(fn: () => void | (() => void)) {
        const dispose = fn()
        if (typeof dispose === 'function') cleanups.push(dispose)
      },
      get(service: string) {
        if (service === 'uiWorkspace') return { startSession: () => {} }
        return undefined
      },
      reflect: {
        provide(name: string, service: unknown) {
          providedServices.set(name, service)
          return () => { providedServices.delete(name) }
        },
      },
      locale: {
        register(ns: string) {
          registeredLocales.push(ns)
          return () => {}
        },
        bind: () => (key: string) => key,
        subscribe: () => () => {},
      },
      layout: {
        panelInfo: panelInfoStore,
        selectPanel: (id: MainPanelId | null) => {
          panelInfoStore.set({ activePanelId: id })
        },
        toggleSidebar: () => {
          layoutToggles += 1
        },
      },
      shortcuts: {
        catalog: shortcutsStore,
      },
      slots: {
        entriesOfSlot: (name: string) => slotEntries.get(name) ?? [],
        subscribe: (name: string, listener: () => void) => {
          let set = slotListeners.get(name)
          if (!set) {
            set = new Set()
            slotListeners.set(name, set)
          }
          set.add(listener)
          return () => { set?.delete(listener) }
        },
        inject(_name: string, cb: () => unknown) {
          const out = cb()
          if (out && typeof (out as Generator)[Symbol.iterator] === 'function') {
            for (const _disposer of out as Iterable<unknown>) {
              // consume yielded disposers
            }
          }
        },
        registerFactory(opts: { name: string }) {
          registeredFactories.push(opts.name)
          return () => {}
        },
        register(opts: { name: string; children?: Record<string, unknown>; inject?: () => Record<string, unknown> }) {
          registeredSlots.push(opts)
          return () => {}
        },
      },
    }

    ;(exportsObj.apply as (ctx: unknown) => void)(fakeCtx)

    expect(providedServices.has('leftSidebar')).toBe(true)
    expect(registeredLocales).toContain('sidebar')
    expect(registeredLocales).toContain('sidebar.enhance')
    expect(registeredFactories).toEqual([
      'sidebar.panel.icon',
      'sidebar.panel.trailing',
      'sidebar.section.icon',
      'sidebar.section.badge.host',
    ])

    const sidebarReg = registeredSlots.find((s) => s.name === 'sidebar')
    expect(sidebarReg).toBeDefined()
    expect(Object.keys(sidebarReg!.children ?? {}).sort()).toEqual([
      'sidebar.brand.mark',
      'sidebar.brand.name',
      'sidebar.footer.action',
      'sidebar.panellist.actions',
      'sidebar.section.header.action',
      'sidebar.section.panel',
      'sidebar.session.action',
      'sidebar.settings',
      'sidebar.toggle.badge',
      'sidebar.workspaces',
    ])
    expect(registeredSlots.some((s) => s.name === 'shell.leading')).toBe(true)

    // Verify badge/trailing occupancy trackers stay empty until occupants actually register.
    const injected = sidebarReg!.inject!() as {
      hooks: {
        panelTrailingIds: { getSnapshot: () => ReadonlySet<string> }
        sectionBadgeIds: { getSnapshot: () => ReadonlySet<string> }
        hasToggleBadge: { getSnapshot: () => boolean }
      }
    }
    expect(injected.hooks.panelTrailingIds.getSnapshot().size).toBe(0)
    expect(injected.hooks.sectionBadgeIds.getSnapshot().size).toBe(0)
    expect(injected.hooks.hasToggleBadge.getSnapshot()).toBe(false)

    slotEntries.set('sidebar.panellist.trailing', [{ options: { id: 'schedules' } }])
    emitSlot('sidebar.panellist.trailing')
    expect(injected.hooks.panelTrailingIds.getSnapshot().has('schedules')).toBe(true)

    slotEntries.set('sidebar.section.badge', [{ options: { id: 'prompts' } }])
    emitSlot('sidebar.section.badge')
    expect(injected.hooks.sectionBadgeIds.getSnapshot().has('prompts')).toBe(true)

    slotEntries.set('sidebar.toggle.badge', [{ options: {} }])
    emitSlot('sidebar.toggle.badge')
    expect(injected.hooks.hasToggleBadge.getSnapshot()).toBe(true)

    // Switching to a main-only L1 section via `ctx.leftSidebar.activateSection()` must toggle once,
    // not twice via re-entrant `layout.panelInfo` notification.
    slotEntries.set('sidebar.panellist', [
      { options: { id: 'plugins', order: 10, label: 'Plugins' } },
      { options: { id: 'forge-review', order: 20, label: 'Code Review' } },
    ])
    emitSlot('sidebar.panellist')
    const leftSidebar = providedServices.get('leftSidebar') as {
      activateSection: (id: string) => void
      activeSectionId: string
    }
    const togglesBeforeActivate = layoutToggles
    leftSidebar.activateSection('forge-review')
    expect(leftSidebar.activeSectionId).toBe('forge-review')
    expect(panelInfoStore.getSnapshot().activePanelId).toBe('forge-review' as MainPanelId)
    expect(layoutToggles).toBe(togglesBeforeActivate + 1)

    // Geometry-only layout ticks that keep the same activePanelId must not trigger spurious sidebar toggles.
    panelInfoStore.set({ activePanelId: 'forge-review' as MainPanelId })
    expect(layoutToggles).toBe(togglesBeforeActivate + 1)

    // Verify clean teardown removes provided service.
    for (const dispose of cleanups) dispose()
    expect(providedServices.has('leftSidebar')).toBe(false)
  })
})
