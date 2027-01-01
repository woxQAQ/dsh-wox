/**
 * Browser client entry for `dsh-sidebar-enhance`.
 *
 * - Provides `ctx.leftSidebar` Cordis service for programmatic navigation and
 *   declarative L1/L2 section registration.
 * - Declares all standard `@deepseek-ai/dsh-client-ui-sidebar` slots & factories
 *   so every existing DSH plugin (`ui-workspace`, `ui-settings`, `ui-plugin-manager`,
 *   `ui-schedule`, `ui-cordis`, `ui-brand-official`, `ui-entry-customization`)
 *   works unchanged.
 * - Declares root-scoped extension seats (`sidebar.workspaces.content`, `sidebar.sections`,
 *   `sidebar.section.panel`, `sidebar.section.badge`, `sidebar.section.header.action`)
 *   so external plugins can mount new L1/L2 zones with zero coupling.
 */

import type { Context as ClientContext } from "@deepseek-ai/cordis";
import type { MainPanelId } from "@deepseek-ai/dsh-client-ui-layout/client";
import type { FactoryComponentPropsOf } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { SidebarSectionInjected } from "@deepseek-ai/dsh-client-ui-sidebar/client";
import type { SyncedConfig } from "@deepseek-ai/dsh-client-config/types";
import type { Config as SidebarEnhanceHostConfig } from "../index.ts";
import type {} from "@deepseek-ai/dsh-client-locale/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type {} from "@deepseek-ai/dsh-client-shortcuts/client";
import type {} from "@deepseek-ai/dsh-client-product-analytics/client";
import type { SidebarEnhancedInjected } from "./contract.ts";
import { LeftSidebarController, type SlotEntryMetadata } from "./controller.ts";
import { HeaderLeadingControls } from "./HeaderLeadingControls.tsx";
import { de, en, es, fr, ja, pt, ru, zh } from "./locales.ts";
import { createPanelPins } from "./panel-pins.ts";
import { installSidebarResizeDriver } from "./resize-driver.ts";
import { SidebarEnhancedRoot } from "./SidebarEnhancedRoot.tsx";
import { createObservableStore } from "./store.ts";

export {
  WORKSPACES_SECTION_ID,
  type ILeftSidebarService,
  type LeftSidebarSectionDefinition,
  type LeftSidebarState,
  type ResolvedSidebarSection,
  type SelectSectionOptions,
  type SidebarSectionBadgeOwnerProps,
  type SidebarSectionGroup,
  type SidebarSectionHeaderActionOwnerProps,
  type SidebarSectionIconOwnerProps,
  type SidebarSectionId,
  type SidebarSectionPanelOwnerProps,
  type SidebarSectionSource,
} from "./contract.ts";
export { LeftSidebarController } from "./controller.ts";
export {
  installSidebarResizeDriver,
  SidebarResizeController,
  type SidebarResizeDriverHandle,
  type SidebarResizeMode,
} from "./resize-driver.ts";
export { LAYOUT_RESIZE_GUIDE_ATTR, LAYOUT_RESIZING_ATTR } from "./styles.ts";

const SIDEBAR_SECTION_INJECT: SidebarSectionInjected = {
  hooks: { sectionScroller: (_standard, { useSectionScroller }) => useSectionScroller },
};

const ENHANCE_NS = "sidebar.enhance";
const STOCK_NS = "sidebar";

function resolveSlotLabel(label: string | (() => string) | undefined): string | undefined {
  return typeof label === "function" ? label() : label;
}

function PanelIcon({
  id,
  size,
  active,
  renderSlot,
}: FactoryComponentPropsOf<"sidebar.panel.icon">) {
  return renderSlot("sidebar.panellist", { size, active }, { only: id });
}

function PanelTrailing({
  id,
  wide,
  active,
  renderSlot,
}: FactoryComponentPropsOf<"sidebar.panel.trailing">) {
  return renderSlot("sidebar.panellist.trailing", { wide, active }, { only: id });
}

function SectionIcon({
  id,
  size,
  active,
  renderSlot,
}: FactoryComponentPropsOf<"sidebar.section.icon">) {
  return renderSlot("sidebar.sections", { size, active }, { only: id });
}

function SectionBadgeHost({
  id,
  active,
  renderSlot,
}: FactoryComponentPropsOf<"sidebar.section.badge.host">) {
  return renderSlot("sidebar.section.badge", { active }, { only: id });
}

interface WorkspaceNavigation {
  startSession(workspaceId?: Parameters<SidebarEnhancedInjected["startSession"]>[0]): void;
}

export const inject = ["slots", "layout", "uiWorkspace", "locale", "shortcuts"];

export function apply(ctx: ClientContext, config?: SyncedConfig<SidebarEnhanceHostConfig>): void {
  const workspaceNavigation = ctx.get("uiWorkspace") as unknown as WorkspaceNavigation;
  const dictionaries = { zh, en, ja, es, fr, de, ru, pt };

  ctx.effect(
    () => ctx.locale.register(ENHANCE_NS, dictionaries),
    "sidebar-enhance: enhance locale",
  );
  ctx.effect(
    () => ctx.locale.register(STOCK_NS, dictionaries),
    "sidebar-enhance: stock sidebar locale",
  );
  ctx.effect(() => {
    const resizeModeRef = config?.resizeMode;
    const driver = installSidebarResizeDriver({
      mode: resizeModeRef?.get() ?? "preview",
    });
    const unsubscribeMode = resizeModeRef?.subscribe(() => {
      driver.setMode(resizeModeRef.get() ?? "preview");
    });
    return () => {
      unsubscribeMode?.();
      driver.dispose();
    };
  }, "sidebar-enhance: layout resize driver");

  const t = ctx.locale.bind(ENHANCE_NS);
  const panelPins = createPanelPins();
  const panels = createObservableStore<
    readonly { id: MainPanelId; order: number; label: string }[]
  >([]);

  const readSlotMeta = (slotName: string): readonly SlotEntryMetadata[] =>
    ctx.slots.entriesOfSlot(slotName as never).map(({ options }) => ({
      id: options.id,
      key: options.key,
      order: options.order,
      label: options.label,
    }));

  const syncPanelsList = (): void => {
    const next = ctx.slots
      .entriesOfSlot("sidebar.panellist")
      .map(({ options }) => {
        const id = options.id as MainPanelId;
        return {
          id,
          order: options.order ?? 0,
          label: resolveSlotLabel(options.label) ?? id,
        };
      })
      .sort((a, b) => a.order - b.order);
    const prev = panels.getSnapshot();
    if (
      prev.length === next.length &&
      prev.every((entry, index) => {
        const candidate = next[index]!;
        return (
          entry.id === candidate.id &&
          entry.order === candidate.order &&
          entry.label === candidate.label
        );
      })
    ) {
      return;
    }
    panels.set(next);
  };

  const entryActions = {
    getSnapshot: () => ctx.slots.entriesOfSlot("sidebar.panellist.actions").length > 0,
    subscribe: (listener: () => void) => ctx.slots.subscribe("sidebar.panellist.actions", listener),
  };

  // Track which L1 sections actually have badge/trailing/toggle-badge occupants so RailBar
  // avoids mounting empty FactoryOutlets (each FactoryOutlet subscribes to ScopeBindingContext
  // and runs useMaybeIncarnation on every session switch).
  const createSlotIdSetTracker = (
    slotName: "sidebar.panellist.trailing" | "sidebar.section.badge",
  ) => {
    const store = createObservableStore<ReadonlySet<string>>(new Set());
    const sync = (): void => {
      const next = new Set<string>();
      for (const { options } of ctx.slots.entriesOfSlot(slotName as never)) {
        if (typeof options.id === "string" && options.id.length > 0) {
          next.add(options.id);
        }
      }
      const prev = store.getSnapshot();
      if (prev.size === next.size) {
        let same = true;
        for (const id of next) {
          if (!prev.has(id)) {
            same = false;
            break;
          }
        }
        if (same) return;
      }
      store.set(next);
    };
    return { store, sync };
  };

  const panelTrailingTracker = createSlotIdSetTracker("sidebar.panellist.trailing");
  const sectionBadgeTracker = createSlotIdSetTracker("sidebar.section.badge");
  const hasToggleBadge = {
    getSnapshot: () => ctx.slots.entriesOfSlot("sidebar.toggle.badge").length > 0,
    subscribe: (listener: () => void) => ctx.slots.subscribe("sidebar.toggle.badge", listener),
  };
  const hasWorkspaceContent = {
    getSnapshot: () => ctx.slots.entriesOfSlot("sidebar.workspaces.content").length > 0,
    subscribe: (listener: () => void) =>
      ctx.slots.subscribe("sidebar.workspaces.content", listener),
  };

  const controller = new LeftSidebarController(
    {
      getSlotEntries: readSlotMeta,
      workbenchEnabled: () => Boolean(ctx.get("workbench" as never)),
      getActiveMainPanelId: () => ctx.layout.panelInfo.getSnapshot().activePanelId,
      selectMainPanel: (id) => {
        ctx.layout.selectPanel(id);
      },
      toggleLayoutSidebar: () => {
        ctx.layout.toggleSidebar();
      },
      getWorkspacesLabel: () => t("section.workspaces"),
      getUnpinnedPanelIds: () => panelPins.unpinned.getSnapshot(),
      hasPanelActions: () => entryActions.getSnapshot(),
      trackEntryClick: (attributes) => {
        ctx.get("productAnalytics")?.track("sidebar_menu_click", attributes as never);
      },
    },
    {
      defaultSection: config?.defaultSection?.get() ?? "workspaces",
    },
  );

  const syncAll = (): void => {
    syncPanelsList();
    controller.refresh();
  };

  // Provide `ctx.leftSidebar` service so other client plugins can register & control sections.
  ctx.effect(() => {
    const disposeService = ctx.reflect.provide("leftSidebar", controller);
    return () => {
      void disposeService();
    };
  }, "sidebar-enhance: provide ctx.leftSidebar");

  // Subscribe to all slot & locale mutations that affect the L1 rail.
  ctx.effect(
    () => ctx.slots.subscribe("sidebar.panellist", syncAll),
    "sidebar-enhance: watch panellist",
  );
  ctx.effect(
    () => ctx.slots.subscribe("sidebar.sections", syncAll),
    "sidebar-enhance: watch sections",
  );
  ctx.effect(
    () => ctx.slots.subscribe("sidebar.section.panel", syncAll),
    "sidebar-enhance: watch section panels",
  );
  ctx.effect(
    () => ctx.slots.subscribe("sidebar.panellist.actions", syncAll),
    "sidebar-enhance: watch panel actions",
  );
  ctx.effect(
    () => ctx.slots.subscribe("sidebar.panellist.trailing", panelTrailingTracker.sync),
    "sidebar-enhance: watch panel trailing",
  );
  ctx.effect(
    () => ctx.slots.subscribe("sidebar.section.badge", sectionBadgeTracker.sync),
    "sidebar-enhance: watch section badges",
  );
  ctx.effect(() => ctx.locale.subscribe(syncAll), "sidebar-enhance: watch locale");
  ctx.effect(() => panelPins.unpinned.subscribe(syncAll), "sidebar-enhance: watch panel pins");

  // Keep L1/L2 synchronized with external main-panel transitions (Conversation <-> Global panels).
  // `ctx.layout.panelInfo` subscribes to the underlying layout store, so ignore geometry-only ticks
  // where `activePanelId` did not change.
  let lastMainPanelId = ctx.layout.panelInfo.getSnapshot().activePanelId;
  ctx.effect(
    () =>
      ctx.layout.panelInfo.subscribe(() => {
        const nextPanelId = ctx.layout.panelInfo.getSnapshot().activePanelId;
        if (nextPanelId === lastMainPanelId) return;
        lastMainPanelId = nextPanelId;
        controller.syncMainPanel(nextPanelId);
      }),
    "sidebar-enhance: watch layout.panelInfo",
  );

  const injectProps = (): SidebarEnhancedInjected => ({
    startSession: (workspaceId) => {
      workspaceNavigation.startSession(workspaceId);
    },
    toggleSidebar: () => {
      ctx.layout.toggleSidebar();
    },
    selectPanel: (id) => {
      ctx.layout.selectPanel(id);
    },
    setPinned: panelPins.setPinned,
    activateSection: (id) => {
      controller.activateSection(id);
    },
    selectSection: (id, options) => {
      controller.selectSection(id, options);
    },
    expandSidebar: () => {
      controller.expand();
    },
    collapseSidebar: () => {
      controller.collapse();
    },
    syncLayoutGeometry: (collapsed, drawer) => {
      controller.syncLayoutGeometry(collapsed, drawer);
    },
    trackEntryClick: (attributes) => {
      ctx.get("productAnalytics")?.track("sidebar_menu_click", attributes as never);
    },
    hooks: {
      sidebarState: controller.state,
      panels,
      shortcuts: ctx.shortcuts.catalog,
      entryPins: panelPins.unpinned,
      entryActions,
      panelTrailingIds: panelTrailingTracker.store,
      sectionBadgeIds: sectionBadgeTracker.store,
      hasToggleBadge,
      hasWorkspaceContent,
    },
  });

  ctx.slots.inject("sidebar", function* () {
    // Stock panel factories (required for ui-plugin-manager, ui-schedule, ui-entry-customization).
    yield ctx.slots.registerFactory(
      {
        name: "sidebar.panel.icon",
        scope: "root",
        inline: true,
        children: { "sidebar.panellist": { kind: "list", scope: "root" } },
      },
      PanelIcon,
    );
    yield ctx.slots.registerFactory(
      {
        name: "sidebar.panel.trailing",
        scope: "root",
        inline: true,
        children: { "sidebar.panellist.trailing": { kind: "list", scope: "root", inline: true } },
      },
      PanelTrailing,
    );

    // New extensible L1 section factories.
    yield ctx.slots.registerFactory(
      {
        name: "sidebar.section.icon",
        scope: "root",
        inline: true,
        children: { "sidebar.sections": { kind: "list", scope: "root" } },
      },
      SectionIcon,
    );
    yield ctx.slots.registerFactory(
      {
        name: "sidebar.section.badge.host",
        scope: "root",
        inline: true,
        children: { "sidebar.section.badge": { kind: "list", scope: "root", inline: true } },
      },
      SectionBadgeHost,
    );

    // Sidebar root registration declaring BOTH stock slots and extensible L2 seats.
    yield ctx.slots.register(
      {
        name: "sidebar",
        locale: ENHANCE_NS,
        children: {
          "sidebar.brand.mark": { kind: "single", scope: "root" },
          "sidebar.brand.name": { kind: "single", scope: "root" },
          "sidebar.toggle.badge": { kind: "single", scope: "root" },
          "sidebar.panellist.actions": { kind: "list", scope: "root" },
          "sidebar.workspaces": { kind: "single", scope: "root", inject: SIDEBAR_SECTION_INJECT },
          "sidebar.workspaces.content": { kind: "single", scope: "root" },
          "sidebar.settings": { kind: "single", scope: "root" },
          "sidebar.footer.action": { kind: "list", scope: "root" },
          "sidebar.session.action": { kind: "hoc", scope: "root" },
          "sidebar.section.panel": { kind: "keyed", scope: "root" },
          "sidebar.section.header.action": { kind: "list", scope: "root" },
        },
        inject: injectProps,
      },
      SidebarEnhancedRoot,
    );
  });

  ctx.slots.inject("shell.leading", () =>
    ctx.slots.register(
      {
        name: "shell.leading",
        locale: ENHANCE_NS,
        inject: injectProps,
      },
      HeaderLeadingControls,
    ),
  );

  panelTrailingTracker.sync();
  sectionBadgeTracker.sync();
  syncAll();
}
