/**
 * Behavioral tests for `dsh-sidebar-enhance`:
 * 1. Two-level L1/L2 navigation and menu replacement across sections
 * 2. Dual-track extensibility (pure slots + Cordis service) & HMR disposal
 * 3. Built browser artifact (`lib/client.js`) & Host bundle (`lib/index.js`) contract verification
 */

import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { MainPanelId } from "@deepseek-ai/dsh-client-ui-layout/client";
import { WORKSPACES_SECTION_ID } from "../src/client/contract.ts";
import { LeftSidebarController, type SlotEntryMetadata } from "../src/client/controller.ts";
import { createPanelPins } from "../src/client/panel-pins.ts";
import {
  SidebarResizeController,
  type ResizeDriverHost,
  type ResizeFrameElement,
  type SidebarResizeMode,
  type StyleWritableElement,
} from "../src/client/resize-driver.ts";
import { createObservableStore } from "../src/client/store.ts";
import { LAYOUT_RESIZE_GUIDE_ATTR, LAYOUT_RESIZING_ATTR } from "../src/client/styles.ts";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

interface FakeHarness {
  readonly controller: LeftSidebarController;
  readonly slots: Map<string, SlotEntryMetadata[]>;
  readonly panelPins: ReturnType<typeof createPanelPins>;
  readonly state: {
    activeMainPanel: MainPanelId | null;
    collapsed: boolean;
    drawer: boolean;
    hasPanelActions: boolean;
    toggleCount: number;
    analytics: Array<{ menu_name: string; position: string }>;
  };
  addSlot(name: string, entry: SlotEntryMetadata): () => void;
  setMainPanelExternally(id: MainPanelId | null): void;
  setDrawerMode(drawer: boolean, collapsed?: boolean): void;
  flushLayoutGeometry(): void;
}

function createHarness(options?: {
  defaultSection?: string;
  workbench?: boolean;
  deferredGeometrySync?: boolean;
}): FakeHarness {
  const slots = new Map<string, SlotEntryMetadata[]>();
  const panelPins = createPanelPins();
  const state = {
    activeMainPanel: null as MainPanelId | null,
    collapsed: false,
    drawer: false,
    hasPanelActions: true,
    toggleCount: 0,
    analytics: [] as Array<{ menu_name: string; position: string }>,
  };

  let controller!: LeftSidebarController;

  const bridge = {
    workbenchEnabled: () => options?.workbench ?? false,
    getSlotEntries: (slotName: string) => slots.get(slotName) ?? [],
    getActiveMainPanelId: () => state.activeMainPanel,
    selectMainPanel: (id: MainPanelId | null) => {
      const changed = state.activeMainPanel !== id;
      state.activeMainPanel = id;
      if (state.drawer) {
        state.collapsed = true;
        if (!options?.deferredGeometrySync) {
          controller.syncLayoutGeometry(state.collapsed, state.drawer);
        }
      }
      // Mirror real `ctx.layout.selectPanel()`: notifies `panelInfo` subscribers synchronously.
      if (changed) {
        controller.syncMainPanel(id);
      }
    },
    toggleLayoutSidebar: () => {
      state.toggleCount += 1;
      state.collapsed = !state.collapsed;
      if (!options?.deferredGeometrySync) {
        controller.syncLayoutGeometry(state.collapsed, state.drawer);
      }
    },
    getWorkspacesLabel: () => "Workspaces",
    getUnpinnedPanelIds: () => panelPins.unpinned.getSnapshot(),
    hasPanelActions: () => state.hasPanelActions,
    trackEntryClick: (attrs: { menu_name: string; position: string }) => {
      state.analytics.push(attrs);
    },
  };

  controller = new LeftSidebarController(bridge, options);
  panelPins.unpinned.subscribe(() => {
    controller.refresh();
  });

  return {
    controller,
    slots,
    panelPins,
    state,
    addSlot(name, entry) {
      const list = slots.get(name) ?? [];
      list.push(entry);
      slots.set(name, list);
      controller.refresh();
      return () => {
        const current = slots.get(name);
        if (!current) return;
        const idx = current.indexOf(entry);
        if (idx >= 0) current.splice(idx, 1);
        controller.refresh();
      };
    },
    setMainPanelExternally(id) {
      state.activeMainPanel = id;
      controller.syncMainPanel(id);
    },
    setDrawerMode(drawer, collapsed) {
      state.drawer = drawer;
      if (collapsed !== undefined) state.collapsed = collapsed;
      controller.syncLayoutGeometry(state.collapsed, state.drawer);
    },
    flushLayoutGeometry() {
      controller.syncLayoutGeometry(state.collapsed, state.drawer);
    },
  };
}

describe("LeftSidebarController two-level navigation behavior", () => {
  it("keeps the current workspace tab when switching between explorer and sessions", () => {
    const h = createHarness({ workbench: true });
    const editor = "code-browser" as MainPanelId;
    h.controller.registerSection({
      id: editor,
      mainPanelId: editor,
      label: "Explorer",
      hasPanel: true,
    });
    h.controller.activateSection(editor);
    expect(h.state.activeMainPanel).toBeNull();
    h.setMainPanelExternally(editor);
    h.controller.activateSection(WORKSPACES_SECTION_ID);
    expect(h.state.activeMainPanel).toBe(editor);
    h.controller.activateSection(editor);
    h.setMainPanelExternally(null);
    expect(h.controller.activeSectionId).toBe(editor);
  });
  for (const deferredGeometrySync of [false, true]) {
    it(`publishes direct collapse and expand once each (deferred=${deferredGeometrySync})`, () => {
      const h = createHarness({ deferredGeometrySync });
      const { state } = h.controller;
      const changes: boolean[] = [];
      state.subscribe(() => changes.push(state.getSnapshot().collapsed));

      h.controller.collapse();
      expect(state.getSnapshot().collapsed).toBe(true);
      h.controller.collapse();
      h.flushLayoutGeometry();
      expect(changes).toEqual([true]);

      h.controller.expand();
      expect(state.getSnapshot().collapsed).toBe(false);
      h.controller.expand();
      h.flushLayoutGeometry();
      expect(changes).toEqual([true, false]);
      expect(h.state.toggleCount).toBe(2);
    });
  }

  it("replaces extension menus and clears them on main-only navigation or removal", () => {
    const h = createHarness();
    for (const id of ["files", "review", "plugins"]) h.addSlot("sidebar.panellist", { id });
    h.addSlot("sidebar.section.panel", { key: "files" });
    const removeReview = h.addSlot("sidebar.section.panel", { key: "review" });
    const snapshot = () => h.controller.state.getSnapshot();
    h.controller.activateSection("files");
    h.controller.activateSection("review");
    expect(snapshot()).toMatchObject({ activePaneSectionId: "review", collapsed: false });
    h.controller.activateSection("plugins");
    expect(snapshot()).toMatchObject({
      activePaneSectionId: WORKSPACES_SECTION_ID,
      collapsed: true,
    });
    expect(h.state.analytics.at(-1)).toEqual({ menu_name: "plugin", position: "sidebar" });
    h.setMainPanelExternally(null);
    expect(snapshot()).toMatchObject({ activeSectionId: WORKSPACES_SECTION_ID, collapsed: false });
    h.setMainPanelExternally("review" as MainPanelId);
    removeReview();
    expect(snapshot()).toMatchObject({
      activePaneSectionId: WORKSPACES_SECTION_ID,
      collapsed: true,
    });
  });

  it("opens the destination menu and preserves explicit opt-out and same-section toggles", () => {
    const h = createHarness();
    h.addSlot("sidebar.panellist", { id: "plugins" });
    h.controller.activateSection(WORKSPACES_SECTION_ID);
    expect(h.state.collapsed).toBe(true);
    h.controller.activateSection("plugins");
    expect(h.state.toggleCount).toBe(1);
    h.controller.selectSection(WORKSPACES_SECTION_ID, { expand: false });
    expect(h.state.collapsed).toBe(true);
    h.controller.activateSection("plugins");
    h.controller.activateSection(WORKSPACES_SECTION_ID);
    expect(h.state.collapsed).toBe(false);
    expect(h.state.activeMainPanel).toBeNull();
  });

  it("closes for More entries and leaves drawer dismissal to the host", () => {
    const h = createHarness();
    h.addSlot("sidebar.panellist", { id: "schedules" });
    h.panelPins.setPinned("schedules", false);
    h.setMainPanelExternally("schedules" as MainPanelId);
    expect(h.state.collapsed).toBe(true);
    h.controller.refresh();
    expect(h.controller.activeSectionId).toBe("schedules");
    h.setMainPanelExternally(null);
    expect(h.state.collapsed).toBe(false);
    h.setDrawerMode(true, false);
    h.addSlot("sidebar.panellist", { id: "plugins" });
    h.controller.activateSection("plugins");
    expect(h.state.collapsed).toBe(true);
    expect(h.state.toggleCount).toBe(2);
  });

  it("supports zero-coupling pure-slot extensions and Cordis service extensions seamlessly", () => {
    const h = createHarness();
    h.addSlot("sidebar.panellist", { id: "plugins", order: 50, label: "Plugins" });

    // Track A: pure slot extension (no ctx.leftSidebar.registerSection call).
    const dropPromptsIcon = h.addSlot("sidebar.sections", {
      id: "prompts",
      order: 5,
      label: "Prompts",
    });
    const dropPromptsPanel = h.addSlot("sidebar.section.panel", { key: "prompts" });

    // Track B: Cordis service extension placed in bottom rail band.
    const dropDocsMeta = h.controller.registerSection({
      id: "docs",
      label: () => "Docs",
      group: "bottom",
      order: 10,
      hasPanel: true,
    });

    const sections = h.controller.sections.getSnapshot();
    expect(sections.map((s) => `${s.group}:${s.id}:${s.hasPanel}`)).toEqual([
      "primary:workspaces:true",
      "primary:prompts:true",
      "primary:plugins:false",
      "bottom:docs:true",
    ]);

    // Duplicate service section registration throws deterministically.
    expect(() => h.controller.registerSection({ id: "docs", label: "Duplicate" })).toThrow();

    // Activate slot-only L2 extension: switches L2 pane without touching Conversation main panel.
    h.controller.activateSection("prompts");
    expect(h.controller.state.getSnapshot().activeSectionId).toBe("prompts");
    expect(h.controller.state.getSnapshot().activePaneSectionId).toBe("prompts");
    expect(h.state.collapsed).toBe(false);
    expect(h.state.activeMainPanel).toBeNull();

    // Switch to bottom-band Docs extension, then dispose it -> safely falls back to Workspaces.
    h.controller.activateSection("docs");
    expect(h.controller.activeSectionId).toBe("docs");
    dropDocsMeta();
    expect(h.controller.activeSectionId).toBe(WORKSPACES_SECTION_ID);

    // Switch back to slot-only Prompts extension and dispose it -> also falls back to Workspaces.
    h.controller.activateSection("prompts");
    expect(h.controller.activeSectionId).toBe("prompts");
    dropPromptsIcon();
    dropPromptsPanel();
    expect(h.controller.activeSectionId).toBe(WORKSPACES_SECTION_ID);
    expect(h.controller.state.getSnapshot().activePaneSectionId).toBe(WORKSPACES_SECTION_ID);
  });

  it("upgrades a bridged panellist entry to L2-capable when an extension attaches sidebar.section.panel", () => {
    const h = createHarness();
    h.addSlot("sidebar.panellist", { id: "schedules", order: 10, label: "Schedules" });
    h.addSlot("sidebar.section.panel", { key: "schedules" });

    const schedules = h.controller.sections.getSnapshot().find((s) => s.id === "schedules");
    expect(schedules?.hasPanel).toBe(true);

    // Clicking Schedules now keeps L2 open and selects both main='schedules' and L2='schedules'.
    h.controller.activateSection("schedules");
    expect(h.state.activeMainPanel).toBe("schedules" as MainPanelId);
    expect(h.state.collapsed).toBe(false);
    expect(h.controller.state.getSnapshot().activePaneSectionId).toBe("schedules");
  });

  it("avoids double toggles on main-only panel switches even when layout geometry sync is deferred", () => {
    const h = createHarness({ deferredGeometrySync: true });
    h.addSlot("sidebar.panellist", { id: "plugins", order: 10, label: "Plugins" });
    h.addSlot("sidebar.panellist", { id: "schedules", order: 20, label: "Schedules" });
    h.addSlot("sidebar.panellist", { id: "forge-review", order: 30, label: "Code Review" });

    h.controller.activateSection("forge-review");
    expect(h.state.activeMainPanel).toBe("forge-review" as MainPanelId);
    expect(h.state.toggleCount).toBe(1);
    expect(h.state.collapsed).toBe(true);

    h.controller.activateSection("schedules");
    expect(h.state.activeMainPanel).toBe("schedules" as MainPanelId);
    expect(h.state.toggleCount).toBe(1);
    expect(h.state.collapsed).toBe(true);

    h.flushLayoutGeometry();
    h.controller.activateSection(WORKSPACES_SECTION_ID);
    expect(h.state.activeMainPanel).toBeNull();
    expect(h.state.toggleCount).toBe(2);
    expect(h.state.collapsed).toBe(false);

    h.controller.selectSection("plugins");
    expect(h.state.activeMainPanel).toBe("plugins" as MainPanelId);
    expect(h.state.toggleCount).toBe(3);
    expect(h.state.collapsed).toBe(true);

    h.setMainPanelExternally(null);
    expect(h.controller.activeSectionId).toBe(WORKSPACES_SECTION_ID);
    expect(h.state.toggleCount).toBe(4);
    expect(h.state.collapsed).toBe(false);
  });

  it("respects panel pin state for customizable panellist entries while keeping plugins fixed", () => {
    const h = createHarness();
    h.addSlot("sidebar.panellist", { id: "plugins", order: 10, label: "Plugins" });
    h.addSlot("sidebar.panellist", { id: "schedules", order: 20, label: "Schedules" });

    h.panelPins.setPinned("plugins", false);
    h.panelPins.setPinned("schedules", false);
    expect(h.controller.sections.getSnapshot().map((s) => s.id)).toEqual(["workspaces", "plugins"]);

    h.panelPins.setPinned("schedules", true);
    expect(h.controller.sections.getSnapshot().map((s) => s.id)).toEqual([
      "workspaces",
      "plugins",
      "schedules",
    ]);
  });
});

describe("Built plugin bundle & DSH manifest verification", () => {
  it("verifies package.json, cordis.patch.yml, locale metadata, and icon.svg", () => {
    const pkg = JSON.parse(readFileSync(join(pluginRoot, "package.json"), "utf8"));
    expect(pkg.name).toBe("dsh-sidebar-enhance");
    expect(pkg.exports["."]).toBe("./lib/index.js");
    expect(pkg.exports["./client"]).toBe("./lib/client.js");
    expect(pkg.exports["./icon"]).toBe("./icon.svg");
    expect(pkg.dsh.bundle.patch).toBe("./cordis.patch.yml");
    expect(pkg.dsh.client.platform).toBe("web");

    const patch = readFileSync(join(pluginRoot, "cordis.patch.yml"), "utf8");
    expect(patch).toContain("id: ui-sidebar");
    expect(patch).toContain("disabled: true");
    expect(patch).toContain("name: dsh-sidebar-enhance");

    const enLocale = JSON.parse(readFileSync(join(pluginRoot, "locale", "en.json"), "utf8"));
    const zhLocale = JSON.parse(readFileSync(join(pluginRoot, "locale", "zh.json"), "utf8"));
    expect(typeof enLocale.meta.title).toBe("string");
    expect(typeof zhLocale.meta.title).toBe("string");

    const iconSvg = readFileSync(join(pluginRoot, "icon.svg"), "utf8");
    expect(iconSvg).toContain("<svg");
  });

  it("loads built Host entry with volatile Config defaults", async () => {
    const hostPath = join(pluginRoot, "lib", "index.js");
    expect(existsSync(hostPath)).toBe(true);
    const hostMod = await import(hostPath);
    expect(hostMod.name).toBe("sidebar-enhance");
    expect(typeof hostMod.apply).toBe("function");
    const resolved = hostMod.Config({});
    expect(resolved.defaultSection.get()).toBe("workspaces");
    expect(resolved.resizeMode.get()).toBe("preview");
    expect(hostMod.Config({ resizeMode: "live" }).resizeMode.get()).toBe("live");
  });

  it("loads built Client ModuleLoader artifact, verifies allowed externals, slot declarations, and ctx.leftSidebar", () => {
    const clientPath = join(pluginRoot, "lib", "client.js");
    expect(existsSync(clientPath)).toBe(true);
    const source = readFileSync(clientPath, "utf8");

    let registered:
      | {
          id: string;
          factory: (req: (id: string) => unknown) => Record<string, unknown>;
          meta?: () => { stylesheets?: Record<string, { text: () => string }> };
        }
      | undefined;

    const loader = {
      load(entry: typeof registered) {
        registered = entry;
      },
    };

    // Execute the compiled client bundle against a sandboxed window.__ModuleLoader__.
    const runBundle = new Function("window", source);
    runBundle({ __ModuleLoader__: loader });

    expect(registered).toBeDefined();
    expect(registered!.id).toBe("dsh-sidebar-enhance");

    const requestedExternals: string[] = [];
    const fakeReact = {
      memo: (fn: unknown) => fn,
      useCallback: (fn: unknown) => fn,
      useEffect: () => {},
      useLayoutEffect: () => {},
      useMemo: (fn: () => unknown) => fn(),
      useRef: (v: unknown) => ({ current: v }),
      useState: (v: unknown) => [typeof v === "function" ? (v as () => unknown)() : v, () => {}],
      Fragment: Symbol("Fragment"),
    };
    const fakeRuntime = { jsx: () => null, jsxs: () => null, Fragment: fakeReact.Fragment };
    const fakeReactDom = { createPortal: (node: unknown) => node };

    const noopIcon = () => null;
    const exportsObj = registered!.factory((specifier) => {
      requestedExternals.push(specifier);
      if (specifier === "react") return fakeReact;
      if (specifier === "react/jsx-runtime") return fakeRuntime;
      if (specifier === "react-dom") return fakeReactDom;
      if (specifier === "@deepseek-ai/dsh-client-ui-primitives/client") {
        return {
          FishLogo: noopIcon,
          IconAppsAddOutlineRegular: noopIcon,
          IconLayersOutlineRegular: noopIcon,
          IconNewChatOutlineRegular: noopIcon,
          IconPanelLeftOutlineRegular: noopIcon,
          IconWorkspaceTreeOutlineRegular: noopIcon,
        };
      }
      throw new Error(`Unexpected runtime external requested: ${specifier}`);
    });

    // Confirm allowed browser externals (React + shared DSH ui-primitives icons).
    expect(new Set(requestedExternals)).toEqual(
      new Set([
        "react",
        "react/jsx-runtime",
        "react-dom",
        "@deepseek-ai/dsh-client-ui-primitives/client",
      ]),
    );
    expect(exportsObj.inject).toEqual(["slots", "layout", "uiWorkspace", "locale", "shortcuts"]);
    expect(typeof exportsObj.apply).toBe("function");

    // Confirm stylesheet metadata is emitted cleanly without redundant nested scroll-state container.
    const meta = registered!.meta?.();
    const cssText = meta?.stylesheets?.["src/client/sidebar-enhance.css"]?.text() ?? "";
    expect(cssText).toContain(".dse-root");
    expect(cssText).toContain(".dse-rail");
    expect(cssText).toContain(".dse-pane");
    expect(cssText).toContain(".dse-pane[hidden]");
    expect(cssText).toContain("contain: layout style;");
    expect(cssText).toContain("width: 100%;");
    expect(cssText).toContain(`html[${LAYOUT_RESIZING_ATTR}]`);
    expect(cssText).not.toContain("container-type: scroll-state");
    expect(cssText).toContain("--dsh-sidebar-inline-padding");

    // Run `apply(fakeCtx)` and verify all standard + extensible slots & `ctx.leftSidebar` service.
    const cleanups: Array<() => void> = [];
    const registeredFactories: string[] = [];
    const registeredSlots: Array<{
      name: string;
      children?: Record<string, unknown>;
      inject?: () => Record<string, unknown>;
    }> = [];
    const providedServices = new Map<string, unknown>();
    const registeredLocales: string[] = [];
    const slotEntries = new Map<string, Array<{ options: Record<string, unknown> }>>();
    const slotListeners = new Map<string, Set<() => void>>();
    let layoutToggles = 0;

    const panelInfoStore = createObservableStore<{ activePanelId: MainPanelId | null }>({
      activePanelId: null,
    });
    const shortcutsStore = createObservableStore<readonly unknown[]>([]);

    const emitSlot = (name: string) => {
      for (const listener of slotListeners.get(name) ?? []) listener();
    };

    const fakeCtx = {
      effect(fn: () => void | (() => void)) {
        const dispose = fn();
        if (typeof dispose === "function") cleanups.push(dispose);
      },
      get(service: string) {
        if (service === "uiWorkspace") return { startSession: () => {} };
        return undefined;
      },
      reflect: {
        provide(name: string, service: unknown) {
          providedServices.set(name, service);
          return () => {
            providedServices.delete(name);
          };
        },
      },
      locale: {
        register(ns: string) {
          registeredLocales.push(ns);
          return () => {};
        },
        bind: () => (key: string) => key,
        subscribe: () => () => {},
      },
      layout: {
        panelInfo: panelInfoStore,
        selectPanel: (id: MainPanelId | null) => {
          panelInfoStore.set({ activePanelId: id });
        },
        toggleSidebar: () => {
          layoutToggles += 1;
        },
      },
      shortcuts: {
        catalog: shortcutsStore,
      },
      slots: {
        entriesOfSlot: (name: string) => slotEntries.get(name) ?? [],
        subscribe: (name: string, listener: () => void) => {
          let set = slotListeners.get(name);
          if (!set) {
            set = new Set();
            slotListeners.set(name, set);
          }
          set.add(listener);
          return () => {
            set?.delete(listener);
          };
        },
        inject(_name: string, cb: () => unknown) {
          const out = cb();
          if (out && typeof (out as Generator)[Symbol.iterator] === "function") {
            for (const _disposer of out as Iterable<unknown>) {
              // consume yielded disposers
            }
          }
        },
        registerFactory(opts: { name: string }) {
          registeredFactories.push(opts.name);
          return () => {};
        },
        register(opts: {
          name: string;
          children?: Record<string, unknown>;
          inject?: () => Record<string, unknown>;
        }) {
          registeredSlots.push(opts);
          return () => {};
        },
      },
    };

    (exportsObj.apply as (ctx: unknown) => void)(fakeCtx);

    expect(providedServices.has("leftSidebar")).toBe(true);
    expect(registeredLocales).toContain("sidebar");
    expect(registeredLocales).toContain("sidebar.enhance");
    expect(registeredFactories).toEqual([
      "sidebar.panel.icon",
      "sidebar.panel.trailing",
      "sidebar.section.icon",
      "sidebar.section.badge.host",
    ]);

    const sidebarReg = registeredSlots.find((s) => s.name === "sidebar");
    expect(sidebarReg).toBeDefined();
    expect(Object.keys(sidebarReg!.children ?? {}).sort()).toEqual([
      "sidebar.brand.mark",
      "sidebar.brand.name",
      "sidebar.footer.action",
      "sidebar.panellist.actions",
      "sidebar.section.header.action",
      "sidebar.section.panel",
      "sidebar.session.action",
      "sidebar.settings",
      "sidebar.toggle.badge",
      "sidebar.workspaces",
      "sidebar.workspaces.content",
    ]);
    expect(registeredSlots.some((s) => s.name === "shell.leading")).toBe(true);

    // Verify badge/trailing occupancy trackers stay empty until occupants actually register.
    const injected = sidebarReg!.inject!() as {
      hooks: {
        panelTrailingIds: { getSnapshot: () => ReadonlySet<string> };
        sectionBadgeIds: { getSnapshot: () => ReadonlySet<string> };
        hasToggleBadge: { getSnapshot: () => boolean };
        hasWorkspaceContent: { getSnapshot: () => boolean; subscribe(fn: () => void): () => void };
      };
    };
    expect(injected.hooks.panelTrailingIds.getSnapshot().size).toBe(0);
    expect(injected.hooks.sectionBadgeIds.getSnapshot().size).toBe(0);
    expect(injected.hooks.hasToggleBadge.getSnapshot()).toBe(false);
    const key = "sidebar.workspaces.content";
    expect(sidebarReg!.children?.[key]).toEqual({ kind: "single", scope: "root" });
    const content = injected.hooks.hasWorkspaceContent;
    const changes = [content.getSnapshot()];
    const off = content.subscribe(() => changes.push(content.getSnapshot()));
    slotEntries.set(key, [{ options: {} }]);
    emitSlot(key);
    slotEntries.delete(key);
    emitSlot(key);
    off();
    emitSlot(key);
    expect(changes).toEqual([false, true, false]);

    slotEntries.set("sidebar.panellist.trailing", [{ options: { id: "schedules" } }]);
    emitSlot("sidebar.panellist.trailing");
    expect(injected.hooks.panelTrailingIds.getSnapshot().has("schedules")).toBe(true);

    slotEntries.set("sidebar.section.badge", [{ options: { id: "prompts" } }]);
    emitSlot("sidebar.section.badge");
    expect(injected.hooks.sectionBadgeIds.getSnapshot().has("prompts")).toBe(true);

    slotEntries.set("sidebar.toggle.badge", [{ options: {} }]);
    emitSlot("sidebar.toggle.badge");
    expect(injected.hooks.hasToggleBadge.getSnapshot()).toBe(true);

    // Switching to a main-only L1 section via `ctx.leftSidebar.activateSection()` must close L2.
    slotEntries.set("sidebar.panellist", [
      { options: { id: "plugins", order: 10, label: "Plugins" } },
      { options: { id: "forge-review", order: 20, label: "Code Review" } },
    ]);
    emitSlot("sidebar.panellist");
    const leftSidebar = providedServices.get("leftSidebar") as {
      activateSection: (id: string) => void;
      activeSectionId: string;
    };
    const togglesBeforeActivate = layoutToggles;
    leftSidebar.activateSection("forge-review");
    expect(leftSidebar.activeSectionId).toBe("forge-review");
    expect(panelInfoStore.getSnapshot().activePanelId).toBe("forge-review" as MainPanelId);
    expect(layoutToggles).toBe(togglesBeforeActivate + 1);

    // Geometry-only layout ticks that keep the same activePanelId must not trigger spurious sidebar toggles.
    panelInfoStore.set({ activePanelId: "forge-review" as MainPanelId });
    expect(layoutToggles).toBe(togglesBeforeActivate + 1);

    // Verify clean teardown removes provided service.
    for (const dispose of cleanups) dispose();
    expect(providedServices.has("leftSidebar")).toBe(false);
  });
});

/**
 * Behavioral harness mirroring stock `@deepseek-ai/dsh-client-ui-layout` (`AppFrame` + `DragHandle`)
 * event dispatch order: window capture listeners run before React's DragHandle listeners.
 */
interface FakeResizeElement extends ResizeFrameElement {
  readonly attrs: Map<string, string>;
  readonly props: Map<string, string>;
  readonly children: FakeResizeElement[];
  parentElement: FakeResizeElement | null;
  gridWrites: number;
  leftWrites: number;
  transformWrites: number;
  panelWidthWrites: number;
  measuredWidth: number;
}

function createFakeResizeElement(
  attrs: Record<string, string> = {},
  measuredWidth = 0,
): FakeResizeElement {
  const attrMap = new Map<string, string>(Object.entries(attrs));
  const propMap = new Map<string, string>();
  const children: FakeResizeElement[] = [];
  let gridTemplateColumns = "";
  let left = "";
  let visibility = "";
  let transform = "";

  const el: FakeResizeElement = {
    attrs: attrMap,
    props: propMap,
    children,
    parentElement: null,
    gridWrites: 0,
    leftWrites: 0,
    transformWrites: 0,
    panelWidthWrites: 0,
    measuredWidth,
    style: {
      get gridTemplateColumns() {
        return gridTemplateColumns;
      },
      set gridTemplateColumns(value: string) {
        gridTemplateColumns = value;
        el.gridWrites += 1;
      },
      get left() {
        return left;
      },
      set left(value: string) {
        left = value;
        el.leftWrites += 1;
      },
      get visibility() {
        return visibility;
      },
      set visibility(value: string) {
        visibility = value;
      },
      get transform() {
        return transform;
      },
      set transform(value: string) {
        transform = value;
        el.transformWrites += 1;
      },
      getPropertyValue(name: string) {
        return propMap.get(name) ?? "";
      },
      setProperty(name: string, value: string) {
        propMap.set(name, value);
        if (name === "--dsh-sidebar-right-panel-width") {
          el.panelWidthWrites += 1;
        }
      },
      removeProperty(name: string) {
        const prev = propMap.get(name) ?? "";
        propMap.delete(name);
        return prev;
      },
    },
    getAttribute(name: string) {
      return attrMap.get(name) ?? null;
    },
    hasAttribute(name: string) {
      return attrMap.has(name);
    },
    setAttribute(name: string, value: string) {
      attrMap.set(name, value);
    },
    removeAttribute(name: string) {
      attrMap.delete(name);
    },
    getBoundingClientRect() {
      return { width: el.measuredWidth };
    },
    querySelector<T extends StyleWritableElement = StyleWritableElement>(
      selector: string,
    ): T | null {
      const list = el.querySelectorAll<T>(selector);
      return list.length > 0 ? (list[0] ?? null) : null;
    },
    querySelectorAll<T extends StyleWritableElement = StyleWritableElement>(
      selector: string,
    ): ArrayLike<T> {
      const matches: FakeResizeElement[] = [];
      const walk = (node: FakeResizeElement, insideRightbarCol: boolean): void => {
        for (const child of node.children) {
          const inRightbar = insideRightbarCol || child.hasAttribute("data-rightbar-col");
          if (
            (selector === "[data-rightbar-col]" && child.hasAttribute("data-rightbar-col")) ||
            (selector === '[data-side="sidebar"]' &&
              child.getAttribute("data-side") === "sidebar") ||
            (selector === '[data-side="rightbar"]' &&
              child.getAttribute("data-side") === "rightbar") ||
            (selector === '[data-rightbar-col] [data-sidebar-right-panel="push"]' &&
              insideRightbarCol &&
              child.getAttribute("data-sidebar-right-panel") === "push")
          ) {
            matches.push(child);
          }
          walk(child, inRightbar);
        }
      };
      walk(el, false);
      return matches as unknown as ArrayLike<T>;
    },
  };
  return el;
}

function appendChild(parent: FakeResizeElement, child: FakeResizeElement): FakeResizeElement {
  child.parentElement = parent;
  parent.children.push(child);
  return child;
}

interface FakeResizeScenario {
  readonly controller: SidebarResizeController;
  readonly docAttrs: Map<string, string>;
  readonly frame: FakeResizeElement;
  readonly sidebarHandle: FakeResizeElement;
  readonly rightbarHandle: FakeResizeElement | null;
  readonly hiddenRightPanel: FakeResizeElement | null;
  readonly activeRightPanel: FakeResizeElement | null;
  readonly reactStats: {
    downCalls: number;
    moveCalls: number;
    upCalls: number;
    cancelCalls: number;
    committedSidebar: number[];
    committedRightbar: number[];
  };
  dispatch(
    type: "pointerdown" | "pointermove" | "pointerup" | "pointercancel" | "lostpointercapture",
    opts: {
      target: FakeResizeElement;
      clientX: number;
      pointerId?: number;
      button?: number;
    },
  ): void;
  flushFrame(): void;
  pendingFrameCount(): number;
}

function createResizeScenario(options: {
  viewportWidth: number;
  sidebarWidth: number;
  rightbarWidth?: number;
  rightbarMax?: number;
  rightbarTrack?: boolean;
  windowsTitlebar?: boolean;
  gridTemplateOverride?: string;
  mode?: SidebarResizeMode;
}): FakeResizeScenario {
  const docAttrs = new Map<string, string>();
  if (options.windowsTitlebar) docAttrs.set("data-windows-titlebar", "");

  const rightbarWidth = options.rightbarWidth ?? 0;
  const rightbarMax = options.rightbarMax ?? rightbarWidth;
  const rightbarTrack = options.rightbarTrack ?? rightbarWidth > 0;

  const frameAttrs: Record<string, string> = {};
  if (!rightbarTrack) frameAttrs["data-rightbar-collapsed"] = "";
  const frame = createFakeResizeElement(frameAttrs, options.viewportWidth);
  frame.style.gridTemplateColumns =
    options.gridTemplateOverride ??
    `${options.sidebarWidth}px minmax(${rightbarTrack ? 400 : 0}px, 1fr) minmax(0px, ${rightbarTrack ? rightbarMax : 0}px)`;
  frame.gridWrites = 0;
  if (options.windowsTitlebar) {
    frame.style.setProperty("--dsh-windows-sidebar-width", `${options.sidebarWidth}px`);
  }

  const rightbarCol = appendChild(frame, createFakeResizeElement({ "data-rightbar-col": "" }));

  let hiddenRightPanel: FakeResizeElement | null = null;
  let activeRightPanel: FakeResizeElement | null = null;
  let rightbarHandle: FakeResizeElement | null = null;

  if (rightbarWidth > 0) {
    // Place a hidden background SessionView BEFORE the active SessionView to verify
    // the driver never mutates a hidden background session's rightbar panel.
    const hiddenSession = appendChild(
      rightbarCol,
      createFakeResizeElement({
        "data-sidebar-right-session": "session-bg",
        hidden: "",
      }),
    );
    hiddenRightPanel = appendChild(
      hiddenSession,
      createFakeResizeElement({
        "data-sidebar-right-session": "session-bg",
        "data-sidebar-right-panel": "push",
      }),
    );
    hiddenRightPanel.style.setProperty("--dsh-sidebar-right-panel-width", `${rightbarWidth}px`);
    hiddenRightPanel.panelWidthWrites = 0;

    const activeSession = appendChild(
      rightbarCol,
      createFakeResizeElement({
        "data-sidebar-right-session": "session-active",
      }),
    );
    activeRightPanel = appendChild(
      activeSession,
      createFakeResizeElement({
        "data-sidebar-right-session": "session-active",
        "data-sidebar-right-panel": "push",
      }),
    );
    activeRightPanel.style.setProperty("--dsh-sidebar-right-panel-width", `${rightbarWidth}px`);
    activeRightPanel.panelWidthWrites = 0;

    rightbarHandle = appendChild(frame, createFakeResizeElement({ "data-side": "rightbar" }));
    rightbarHandle.style.left = `${options.viewportWidth - rightbarWidth}px`;
    rightbarHandle.leftWrites = 0;
  }

  const sidebarHandle = appendChild(frame, createFakeResizeElement({ "data-side": "sidebar" }));
  sidebarHandle.style.left = `${options.sidebarWidth}px`;
  sidebarHandle.leftWrites = 0;

  const windowListeners = new Map<string, Set<(event: unknown) => void>>();
  let nextRafId = 1;
  const pendingFrames = new Map<number, () => void>();

  const host: ResizeDriverHost = {
    documentElement: {
      hasAttribute: (name) => docAttrs.has(name),
      setAttribute: (name, value) => {
        docAttrs.set(name, value);
      },
      removeAttribute: (name) => {
        docAttrs.delete(name);
      },
    },
    addWindowListener: (type, listener) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(listener);
    },
    removeWindowListener: (type, listener) => {
      windowListeners.get(type)?.delete(listener);
    },
    requestFrame: (cb) => {
      const id = nextRafId++;
      pendingFrames.set(id, cb);
      return id;
    },
    cancelFrame: (id) => {
      pendingFrames.delete(id);
    },
    isElement: (value): value is StyleWritableElement =>
      typeof value === "object" && value !== null && "getAttribute" in value,
  };

  const controller = new SidebarResizeController(
    host,
    options.mode ? { mode: options.mode } : undefined,
  );

  // Mirror stock AppFrame DragHandle state machine.
  let activeReactDrag: {
    side: "sidebar" | "rightbar";
    pointerId: number;
    originX: number;
    base: number;
    moved: boolean;
  } | null = null;
  const reactStats = {
    downCalls: 0,
    moveCalls: 0,
    upCalls: 0,
    cancelCalls: 0,
    committedSidebar: [] as number[],
    committedRightbar: [] as number[],
  };

  return {
    controller,
    docAttrs,
    frame,
    sidebarHandle,
    rightbarHandle,
    hiddenRightPanel,
    activeRightPanel,
    reactStats,
    dispatch(type, opts) {
      let stopped = false;
      const event = {
        button: opts.button ?? 0,
        pointerId: opts.pointerId ?? 1,
        clientX: opts.clientX,
        target: opts.target,
        stopImmediatePropagation() {
          stopped = true;
        },
      };
      for (const listener of windowListeners.get(type) ?? []) {
        listener(event);
      }
      if (stopped) return;

      // Deliver to simulated stock React DragHandle.
      const side = opts.target.getAttribute("data-side");
      if (
        type === "pointerdown" &&
        (side === "sidebar" || side === "rightbar") &&
        event.button === 0
      ) {
        reactStats.downCalls += 1;
        activeReactDrag = {
          side,
          pointerId: event.pointerId,
          originX: event.clientX,
          base: side === "sidebar" ? options.sidebarWidth : rightbarWidth,
          moved: false,
        };
      } else if (type === "pointermove" && activeReactDrag?.pointerId === event.pointerId) {
        reactStats.moveCalls += 1;
        if (event.clientX !== activeReactDrag.originX) activeReactDrag.moved = true;
        const dx = event.clientX - activeReactDrag.originX;
        if (activeReactDrag.side === "sidebar")
          reactStats.committedSidebar.push(activeReactDrag.base + dx);
        else reactStats.committedRightbar.push(activeReactDrag.base - dx);
      } else if (type === "pointerup" && activeReactDrag?.pointerId === event.pointerId) {
        reactStats.upCalls += 1;
        if (activeReactDrag.moved || event.clientX !== activeReactDrag.originX) {
          const dx = event.clientX - activeReactDrag.originX;
          if (activeReactDrag.side === "sidebar")
            reactStats.committedSidebar.push(activeReactDrag.base + dx);
          else reactStats.committedRightbar.push(activeReactDrag.base - dx);
        }
        activeReactDrag = null;
      } else if (
        (type === "pointercancel" || type === "lostpointercapture") &&
        activeReactDrag?.pointerId === event.pointerId
      ) {
        reactStats.cancelCalls += 1;
        activeReactDrag = null;
      }
    },
    flushFrame() {
      const entries = [...pendingFrames.entries()];
      pendingFrames.clear();
      for (const [, cb] of entries) cb();
    },
    pendingFrameCount() {
      return pendingFrames.size;
    },
  };
}

describe("SidebarResizeController layout resize behavior", () => {
  it("defaults to zero-reflow GPU preview mode for rightbar and sidebar drags with exact clamping and one final commit", () => {
    // 1400 viewport, 280 sidebar, 450 rightbar -> available for rightbar = 1400 - 280 - 400 = 720.
    const s = createResizeScenario({ viewportWidth: 1400, sidebarWidth: 280, rightbarWidth: 450 });

    // 1. Rightbar drag: widening left by 100px, then attempting to exceed center-protection clamp.
    s.dispatch("pointerdown", { target: s.rightbarHandle!, clientX: 950 });
    expect(s.reactStats.downCalls).toBe(1);
    expect(s.docAttrs.has(LAYOUT_RESIZING_ATTR)).toBe(false);
    expect(s.rightbarHandle!.hasAttribute(LAYOUT_RESIZE_GUIDE_ATTR)).toBe(false);

    s.dispatch("pointermove", { target: s.rightbarHandle!, clientX: 900 });
    s.dispatch("pointermove", { target: s.rightbarHandle!, clientX: 850 });
    expect(s.reactStats.moveCalls).toBe(0);
    expect(s.docAttrs.get(LAYOUT_RESIZING_ATTR)).toBe("rightbar");
    expect(s.rightbarHandle!.getAttribute(LAYOUT_RESIZE_GUIDE_ATTR)).toBe("rightbar");
    expect(s.pendingFrameCount()).toBe(1);

    s.flushFrame();
    // Zero layout-inducing writes occurred mid-drag!
    expect(s.frame.gridWrites).toBe(0);
    expect(s.activeRightPanel!.panelWidthWrites).toBe(0);
    expect(s.hiddenRightPanel!.panelWidthWrites).toBe(0);
    expect(s.rightbarHandle!.leftWrites).toBe(0);
    // Only GPU compositor transform updated to exact delta (-100px).
    expect(s.rightbarHandle!.style.transform).toBe("translate3d(-100px, 0, 0)");

    // Dragging past available center-protection limit (rightbar max usable = 720 -> handle left = 680 -> offset = -270).
    s.dispatch("pointermove", { target: s.rightbarHandle!, clientX: 400 });
    s.flushFrame();
    expect(s.rightbarHandle!.style.transform).toBe("translate3d(-270px, 0, 0)");
    const writesAtClamp = s.rightbarHandle!.transformWrites;

    // Further movement past clamp produces zero extra transform writes.
    s.dispatch("pointermove", { target: s.rightbarHandle!, clientX: 300 });
    s.flushFrame();
    expect(s.rightbarHandle!.transformWrites).toBe(writesAtClamp);

    // Dragging past RIGHTBAR_MIN (300 -> handle left = 1100 -> offset = +150).
    s.dispatch("pointermove", { target: s.rightbarHandle!, clientX: 1300 });
    s.flushFrame();
    expect(s.rightbarHandle!.style.transform).toBe("translate3d(150px, 0, 0)");

    // Release strips guide transform & attributes, leaves layout untouched for React's single commit.
    s.dispatch("pointerup", { target: s.rightbarHandle!, clientX: 850 });
    expect(s.frame.gridWrites).toBe(0);
    expect(s.activeRightPanel!.panelWidthWrites).toBe(0);
    expect(s.docAttrs.has(LAYOUT_RESIZING_ATTR)).toBe(false);
    expect(s.rightbarHandle!.hasAttribute(LAYOUT_RESIZE_GUIDE_ATTR)).toBe(false);
    expect(s.rightbarHandle!.style.transform).toBe("");
    expect(s.reactStats.upCalls).toBe(1);
    expect(s.reactStats.committedRightbar).toEqual([550]);

    // 2. Left sidebar drag in preview mode: clamped to [264, 420] with zero grid reflow mid-drag.
    s.dispatch("pointerdown", { target: s.sidebarHandle, clientX: 280 });
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 500 });
    s.flushFrame();
    expect(s.frame.gridWrites).toBe(0);
    expect(s.sidebarHandle.leftWrites).toBe(0);
    expect(s.sidebarHandle.getAttribute(LAYOUT_RESIZE_GUIDE_ATTR)).toBe("sidebar");
    expect(s.sidebarHandle.style.transform).toBe("translate3d(140px, 0, 0)");

    // Cancel cleanly clears guide & transform without committing.
    s.dispatch("pointercancel", { target: s.sidebarHandle, clientX: 500 });
    expect(s.docAttrs.has(LAYOUT_RESIZING_ATTR)).toBe(false);
    expect(s.sidebarHandle.hasAttribute(LAYOUT_RESIZE_GUIDE_ATTR)).toBe(false);
    expect(s.sidebarHandle.style.transform).toBe("");
    expect(s.reactStats.committedSidebar).toEqual([]);

    // 3. Switching mode mid-drag does not corrupt the active preview drag, and applies on the next drag.
    s.dispatch("pointerdown", { target: s.sidebarHandle, clientX: 280 });
    s.controller.setMode("live");
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 330 });
    s.flushFrame();
    expect(s.frame.gridWrites).toBe(0);
    expect(s.sidebarHandle.style.transform).toBe("translate3d(50px, 0, 0)");
    s.dispatch("pointerup", { target: s.sidebarHandle, clientX: 330 });
    expect(s.sidebarHandle.style.transform).toBe("");

    // Next drag uses live mode.
    s.dispatch("pointerdown", { target: s.sidebarHandle, clientX: 280 });
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 340 });
    s.flushFrame();
    expect(s.frame.gridWrites).toBe(1);
    expect(s.frame.style.gridTemplateColumns).toBe("340px minmax(400px, 1fr) minmax(0px, 450px)");
    expect(s.sidebarHandle.hasAttribute(LAYOUT_RESIZE_GUIDE_ATTR)).toBe(false);
    s.dispatch("pointerup", { target: s.sidebarHandle, clientX: 340 });

    s.controller.dispose();
  });

  it("coalesces left-sidebar pointermoves in live mode with zero mid-drag React commits and one final commit on pointerup", () => {
    const s = createResizeScenario({
      viewportWidth: 1440,
      sidebarWidth: 280,
      rightbarWidth: 420,
      windowsTitlebar: true,
      mode: "live",
    });

    s.dispatch("pointerdown", { target: s.sidebarHandle, clientX: 280 });
    expect(s.reactStats.downCalls).toBe(1);
    expect(s.docAttrs.has(LAYOUT_RESIZING_ATTR)).toBe(false);

    // Multiple high-frequency pointermove samples within one animation frame.
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 300 });
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 330 });
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 360 });

    // Zero React DragHandle moves or store commits mid-drag; one coalesced rAF queued.
    expect(s.reactStats.moveCalls).toBe(0);
    expect(s.reactStats.committedSidebar).toEqual([]);
    expect(s.docAttrs.get(LAYOUT_RESIZING_ATTR)).toBe("sidebar");
    expect(s.pendingFrameCount()).toBe(1);

    s.flushFrame();
    expect(s.frame.style.gridTemplateColumns).toBe("360px minmax(400px, 1fr) minmax(0px, 420px)");
    expect(s.sidebarHandle.style.left).toBe("360px");
    expect(s.frame.style.getPropertyValue("--dsh-windows-sidebar-width")).toBe("360px");
    // Rightbar had ample room (1440 - 360 - 400 = 680 >= 420), so zero rightbar DOM writes occurred.
    expect(s.activeRightPanel!.panelWidthWrites).toBe(0);
    expect(s.hiddenRightPanel!.panelWidthWrites).toBe(0);

    // Dragging past SIDEBAR_MAX (420) clamps once and skips redundant DOM writes on further movement.
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 500 });
    s.flushFrame();
    expect(s.frame.style.gridTemplateColumns).toBe("420px minmax(400px, 1fr) minmax(0px, 420px)");
    const writesAtClamp = s.frame.gridWrites;

    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 540 });
    s.flushFrame();
    expect(s.frame.gridWrites).toBe(writesAtClamp);

    // Releasing commits once to React/layoutStore and clears resizing attribute.
    s.dispatch("pointerup", { target: s.sidebarHandle, clientX: 350 });
    expect(s.docAttrs.has(LAYOUT_RESIZING_ATTR)).toBe(false);
    expect(s.frame.style.gridTemplateColumns).toBe("350px minmax(400px, 1fr) minmax(0px, 420px)");
    expect(s.sidebarHandle.style.left).toBe("350px");
    expect(s.reactStats.upCalls).toBe(1);
    expect(s.reactStats.committedSidebar).toEqual([350]);

    s.controller.dispose();
  });

  it("synchronizes rightbar concession in live mode when left-sidebar drag squeezes the viewport and ignores hidden sessions", () => {
    // 1080 - 280 - 400 = 400 available; rightbarMax is 450 so rightbar starts clamped at 400.
    const s = createResizeScenario({
      viewportWidth: 1080,
      sidebarWidth: 280,
      rightbarWidth: 400,
      rightbarMax: 450,
      mode: "live",
    });

    s.dispatch("pointerdown", { target: s.sidebarHandle, clientX: 280 });

    // Expanding left sidebar to 340 leaves 1080 - 340 - 400 = 340 for rightbar.
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 340 });
    s.flushFrame();
    expect(s.frame.style.gridTemplateColumns).toBe("340px minmax(400px, 1fr) minmax(0px, 450px)");
    expect(s.activeRightPanel!.style.getPropertyValue("--dsh-sidebar-right-panel-width")).toBe(
      "340px",
    );
    expect(s.hiddenRightPanel!.style.getPropertyValue("--dsh-sidebar-right-panel-width")).toBe(
      "400px",
    );
    expect(s.rightbarHandle!.style.left).toBe(`${1080 - 340}px`);

    // Expanding left sidebar to 400 leaves 280 < RIGHTBAR_MIN (300): rightbar track collapses and handle hides.
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 400 });
    s.flushFrame();
    expect(s.frame.style.gridTemplateColumns).toBe("400px minmax(0px, 1fr) minmax(0px, 0px)");
    expect(s.activeRightPanel!.style.getPropertyValue("--dsh-sidebar-right-panel-width")).toBe(
      "0px",
    );
    expect(s.rightbarHandle!.style.visibility).toBe("hidden");

    // Pulling left sidebar back to 264 gives 416 available (<= 450): rightbar smoothly restores.
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 264 });
    s.flushFrame();
    expect(s.frame.style.gridTemplateColumns).toBe("264px minmax(400px, 1fr) minmax(0px, 450px)");
    expect(s.activeRightPanel!.style.getPropertyValue("--dsh-sidebar-right-panel-width")).toBe(
      "416px",
    );
    expect(s.rightbarHandle!.style.visibility).toBe("");
    expect(s.rightbarHandle!.style.left).toBe(`${1080 - 416}px`);

    s.dispatch("pointerup", { target: s.sidebarHandle, clientX: 264 });
    expect(s.reactStats.committedSidebar).toEqual([264]);
    s.controller.dispose();
  });

  it("drives right-sidebar resize directly in live mode without React mid-drag updates and commits once on pointerup", () => {
    const s = createResizeScenario({
      viewportWidth: 1400,
      sidebarWidth: 280,
      rightbarWidth: 450,
      mode: "live",
    });

    s.dispatch("pointerdown", { target: s.rightbarHandle!, clientX: 950 });
    // Dragging left by 100px widens rightbar from 450 -> 550.
    s.dispatch("pointermove", { target: s.rightbarHandle!, clientX: 850 });
    expect(s.reactStats.moveCalls).toBe(0);
    expect(s.docAttrs.get(LAYOUT_RESIZING_ATTR)).toBe("rightbar");

    s.flushFrame();
    expect(s.frame.style.gridTemplateColumns).toBe("280px minmax(400px, 1fr) minmax(0px, 550px)");
    expect(s.activeRightPanel!.style.getPropertyValue("--dsh-sidebar-right-panel-width")).toBe(
      "550px",
    );
    expect(s.hiddenRightPanel!.panelWidthWrites).toBe(0);
    expect(s.rightbarHandle!.style.left).toBe(`${1400 - 550}px`);
    expect(s.sidebarHandle.style.left).toBe("280px");

    s.dispatch("pointerup", { target: s.rightbarHandle!, clientX: 850 });
    expect(s.docAttrs.has(LAYOUT_RESIZING_ATTR)).toBe(false);
    expect(s.reactStats.committedRightbar).toEqual([550]);
    s.controller.dispose();
  });

  it("restores original DOM styles in live mode on pointercancel, lostpointercapture, or return-to-origin release", () => {
    const s = createResizeScenario({
      viewportWidth: 1400,
      sidebarWidth: 280,
      rightbarWidth: 450,
      mode: "live",
    });

    // 1. Pointercancel mid-drag restores pre-drag styles and performs no store commit.
    s.dispatch("pointerdown", { target: s.sidebarHandle, clientX: 280 });
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 360 });
    s.flushFrame();
    expect(s.frame.style.gridTemplateColumns).toBe("360px minmax(400px, 1fr) minmax(0px, 450px)");

    s.dispatch("pointercancel", { target: s.sidebarHandle, clientX: 360 });
    expect(s.docAttrs.has(LAYOUT_RESIZING_ATTR)).toBe(false);
    expect(s.frame.style.gridTemplateColumns).toBe("280px minmax(400px, 1fr) minmax(0px, 450px)");
    expect(s.sidebarHandle.style.left).toBe("280px");
    expect(s.reactStats.cancelCalls).toBe(1);
    expect(s.reactStats.committedSidebar).toEqual([]);

    // 2. Drag away then return to exact originX and release: restores DOM cleanly and skips commit.
    s.dispatch("pointerdown", { target: s.rightbarHandle!, clientX: 950 });
    s.dispatch("pointermove", { target: s.rightbarHandle!, clientX: 880 });
    s.flushFrame();
    expect(s.activeRightPanel!.style.getPropertyValue("--dsh-sidebar-right-panel-width")).toBe(
      "520px",
    );

    s.dispatch("pointerup", { target: s.rightbarHandle!, clientX: 950 });
    expect(s.frame.style.gridTemplateColumns).toBe("280px minmax(400px, 1fr) minmax(0px, 450px)");
    expect(s.activeRightPanel!.style.getPropertyValue("--dsh-sidebar-right-panel-width")).toBe(
      "450px",
    );
    expect(s.rightbarHandle!.style.left).toBe("950px");
    expect(s.reactStats.committedRightbar).toEqual([]);

    s.controller.dispose();
  });

  it("fails open to stock React drag handling if AppFrame grid-template-columns format changes upstream", () => {
    const s = createResizeScenario({
      viewportWidth: 1400,
      sidebarWidth: 280,
      gridTemplateOverride: "280px 1fr 0px",
    });

    s.dispatch("pointerdown", { target: s.sidebarHandle, clientX: 280 });
    s.dispatch("pointermove", { target: s.sidebarHandle, clientX: 330 });
    // Event must reach stock React DragHandle untouched.
    expect(s.reactStats.moveCalls).toBe(1);
    expect(s.reactStats.committedSidebar).toEqual([330]);
    expect(s.docAttrs.has(LAYOUT_RESIZING_ATTR)).toBe(false);

    s.dispatch("pointerup", { target: s.sidebarHandle, clientX: 330 });
    s.controller.dispose();
  });
});
