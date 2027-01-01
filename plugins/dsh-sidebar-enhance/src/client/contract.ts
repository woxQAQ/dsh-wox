/**
 * Public slot & Cordis service contracts for `dsh-sidebar-enhance`.
 *
 * Extensions can mount new L1/L2 functional zones through either or both tracks:
 * 1. Declarative Slots (zero runtime coupling):
 *    - `sidebar.sections` (`list`, root): L1 rail icon (`id`, `order`, `label`)
 *    - `sidebar.section.panel` (`keyed`, root): L2 contextual menu body (`key: id`)
 *    - `sidebar.section.badge` (`list`, root, inline): optional L1 corner badge (`id`)
 *    - `sidebar.section.header.action` (`list`, root): optional L2 header actions
 * 2. Cordis Service (`ctx.leftSidebar`):
 *    - `registerSection(def)`: declarative section metadata (`group`, `mainPanelId`, `onActivate`, etc.)
 *    - `selectSection` / `toggleSection` / `expand` / `collapse`
 *    - `state` / `sections` reactive snapshots
 *
 * Standard `@deepseek-ai/dsh-client-ui-sidebar` slots (`sidebar.workspaces`,
 * `sidebar.settings`, `sidebar.panellist`, `sidebar.footer.action`, etc.) remain
 * declared under the exact same names so existing DSH plugins work unchanged.
 */

import type { MainPanelId } from "@deepseek-ai/dsh-client-ui-layout/client";
import type { ShortcutCatalogEntry } from "@deepseek-ai/dsh-client-shortcuts/client";
import type { WorkspaceId } from "@deepseek-ai/dsh-api-workspace-controller/client";
import type {
  InjectFace,
  PropsLocale,
  PropsRenderFactories,
  PropsRenderSlots,
  PropsRuntime,
} from "@deepseek-ai/dsh-client-ui-slots/client";
// Pull in stock sidebar & layout SlotMap/SlotFactoryMap augmentations (type-only).
import type {} from "@deepseek-ai/dsh-client-ui-layout/client";
import type {} from "@deepseek-ai/dsh-client-ui-sidebar/client";
import type { ObservableSnapshot } from "./store.ts";
import type { SidebarEnhanceLocaleKey } from "./locales.ts";

/** Reserved id of the built-in Workspaces/Sessions L1 functional zone. */
export const WORKSPACES_SECTION_ID = "workspaces";

/** Unique identifier of an L1 functional zone. */
export type SidebarSectionId = string;

/** Placement band of an L1 icon on the fixed rail. */
export type SidebarSectionGroup = "primary" | "bottom";

/** Origin of a resolved L1 section entry. */
export type SidebarSectionSource = "builtin" | "extension" | "panellist";

/** Declarative metadata passed to `ctx.leftSidebar.registerSection()`. */
export interface LeftSidebarSectionDefinition {
  /** Unique stable id matching optional `sidebar.sections` / `sidebar.section.panel` keys. */
  readonly id: SidebarSectionId;
  /** Visible label (string or locale-aware getter) for tooltip, L2 title, and aria-label. */
  readonly label: string | (() => string);
  /** Ascending sort order within its group; ties keep registration order. */
  readonly order?: number;
  /** Rail band placement: `'primary'` (top, default) or `'bottom'` (footer). */
  readonly group?: SidebarSectionGroup;
  /**
   * Optional main-area panel to select when activated:
   * - `null`: switch main area to Conversation
   * - `MainPanelId`: switch main area to that registered `main` slot key
   * - `undefined`: keep current main area unchanged
   */
  readonly mainPanelId?: MainPanelId | null;
  /**
   * Explicit override for whether this section owns an L2 panel.
   * When omitted, automatically inferred as `true` if a `sidebar.section.panel`
   * entry is registered for `id` (or for the built-in `'workspaces'` section).
   */
  readonly hasPanel?: boolean;
  /** Optional custom handler invoked on click instead of standard selection. */
  readonly onActivate?: () => void;
}

/** Normalized runtime section rendered on the L1 fixed icon rail. */
export interface ResolvedSidebarSection {
  readonly id: SidebarSectionId;
  readonly label: string;
  readonly order: number;
  readonly group: SidebarSectionGroup;
  readonly source: SidebarSectionSource;
  readonly hasPanel: boolean;
  readonly mainPanelId?: MainPanelId | null;
  readonly hasCustomIcon: boolean;
  readonly onActivate?: () => void;
}

/** Snapshot published by `ctx.leftSidebar.state`. */
export interface LeftSidebarState {
  /** Currently active L1 section id. */
  readonly activeSectionId: SidebarSectionId;
  /** Current menu, or Workspaces for a manual reopen on a main-only section. */
  readonly activePaneSectionId: SidebarSectionId;
  /** Whether the L2 panel is currently collapsed (only L1 rail visible). */
  readonly collapsed: boolean;
  /** Whether the sidebar is currently presented as a narrow-viewport modal drawer. */
  readonly drawer: boolean;
  /** All resolved sections in ascending `(group, order)` sequence. */
  readonly sections: readonly ResolvedSidebarSection[];
}

/** Options accepted by `ctx.leftSidebar.selectSection()`. */
export interface SelectSectionOptions {
  /** Expand L2 when targeting a section with an L2 panel (default `true`). */
  readonly expand?: boolean;
  /** Synchronize `ctx.layout.selectPanel()` when the section declares `mainPanelId` (default `true`). */
  readonly syncMainPanel?: boolean;
}

/** Programmatic controller service exposed at `ctx.leftSidebar`. */
export interface ILeftSidebarService {
  /** Reactive snapshot of the entire L1/L2 navigation state. */
  readonly state: ObservableSnapshot<LeftSidebarState>;
  /** Reactive snapshot of resolved L1 sections. */
  readonly sections: ObservableSnapshot<readonly ResolvedSidebarSection[]>;
  /** Currently active L1 section id. */
  readonly activeSectionId: SidebarSectionId;
  /**
   * Register declarative metadata for an L1 functional zone.
   * Pairs naturally with `sidebar.sections` (icon) and `sidebar.section.panel` (L2 body).
   * @returns disposer that unregisters this section definition.
   */
  registerSection(definition: LeftSidebarSectionDefinition): () => void;
  /** Select an L1 functional zone by id. */
  selectSection(id: SidebarSectionId, options?: SelectSectionOptions): void;
  /** User-facing activation (click on L1 icon): selects or toggles L2 collapse. */
  activateSection(id: SidebarSectionId): void;
  /** Toggle L2 collapse for a section (expands and selects if inactive; collapses if active). */
  toggleSection(id: SidebarSectionId): void;
  /** Ensure the L2 panel is expanded (no-op if already expanded). */
  expand(): void;
  /** Ensure the L2 panel is collapsed to the L1 rail (no-op if already collapsed). */
  collapse(): void;
}

/** Owner props delivered to each `sidebar.sections` icon registration. */
export interface SidebarSectionIconOwnerProps {
  /** Requested icon edge size in px (18 on L1 rail). */
  readonly size: number;
  /** True while this section is active on the L1 rail. */
  readonly active: boolean;
}

/** Owner props delivered to each `sidebar.section.badge` registration. */
export interface SidebarSectionBadgeOwnerProps {
  /** True while this section is active on the L1 rail. */
  readonly active: boolean;
}

/** Owner props delivered to each `sidebar.section.panel` L2 body component. */
export interface SidebarSectionPanelOwnerProps {
  /** Active L1 section id that owns this L2 pane. */
  readonly sectionId: SidebarSectionId;
  /** Always true while rendered in the L2 pane. */
  readonly wide: boolean;
  /** Ensure the L2 pane is expanded. */
  readonly expandSidebar: () => void;
  /** Collapse the L2 pane back to the L1 rail. */
  readonly collapseSidebar: () => void;
  /** Switch to another L1 section programmatically. */
  readonly selectSection: (id: SidebarSectionId, options?: SelectSectionOptions) => void;
}

/** Owner props delivered to each `sidebar.section.header.action` registration. */
export interface SidebarSectionHeaderActionOwnerProps {
  /** Currently rendered L2 section id. */
  readonly sectionId: SidebarSectionId;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Extensible two-level left sidebar navigation controller. */
    leftSidebar: ILeftSidebarService;
  }
}

declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface LocaleNamespaceMap {
    /** Enhanced two-level sidebar strings (extends stock `sidebar` keys). */
    "sidebar.enhance": SidebarEnhanceLocaleKey;
  }

  interface SlotFactoryMap {
    /** Render one extension section's L1 icon registered in `sidebar.sections`. */
    "sidebar.section.icon": {
      scope: "root";
      props: SidebarSectionIconOwnerProps & { readonly id: string };
      children: { "sidebar.sections": { kind: "list"; scope: "root" } };
    };
    /** Render one extension section's L1 corner badge registered in `sidebar.section.badge`. */
    "sidebar.section.badge.host": {
      scope: "root";
      props: SidebarSectionBadgeOwnerProps & { readonly id: string };
      children: { "sidebar.section.badge": { kind: "list"; scope: "root"; inline: true } };
    };
  }

  interface SlotMap {
    /** Optional body replacing both the new-session row and the native project browser. */
    "sidebar.workspaces.content": { kind: "single"; scope: "root" };
    /**
     * L1 functional zone icon list. Register with `{ name: 'sidebar.sections', id, order?, label? }`.
     * Pairs with `sidebar.section.panel` (`key: id`) and/or `ctx.leftSidebar.registerSection()`.
     */
    "sidebar.sections": {
      kind: "list";
      scope: "root";
      owner: SidebarSectionIconOwnerProps;
    };
    /**
     * L2 contextual menu panel keyed by L1 section `id`.
     * Register with `{ name: 'sidebar.section.panel', key: id }`.
     */
    "sidebar.section.panel": {
      kind: "keyed";
      scope: "root";
      owner: SidebarSectionPanelOwnerProps;
    };
    /**
     * Optional non-interactive corner badge rendered on an L1 section icon (`id` matches section id).
     */
    "sidebar.section.badge": {
      kind: "list";
      scope: "root";
      inline: true;
      owner: SidebarSectionBadgeOwnerProps;
    };
    /**
     * Optional action buttons rendered in the L2 panel header beside the collapse control.
     */
    "sidebar.section.header.action": {
      kind: "list";
      scope: "root";
      owner: SidebarSectionHeaderActionOwnerProps;
    };
  }
}

/** Internal injected props supplied to `SidebarEnhancedRoot` and `HeaderLeadingControls`. */
export type SidebarEnhancedInjected = {
  startSession: (workspaceId?: WorkspaceId) => void;
  toggleSidebar: () => void;
  selectPanel: (id: MainPanelId | null) => void;
  setPinned: (id: string, pinned: boolean) => void;
  activateSection: (id: SidebarSectionId) => void;
  selectSection: (id: SidebarSectionId, options?: SelectSectionOptions) => void;
  expandSidebar: () => void;
  collapseSidebar: () => void;
  syncLayoutGeometry: (collapsed: boolean, drawer: boolean) => void;
  trackEntryClick: (attributes: { menu_name: string; position: string }) => void;
  hooks: {
    sidebarState: ObservableSnapshot<LeftSidebarState>;
    panels: ObservableSnapshot<readonly { id: MainPanelId; order: number; label: string }[]>;
    shortcuts: ObservableSnapshot<readonly ShortcutCatalogEntry[]>;
    entryPins: ObservableSnapshot<readonly string[]>;
    entryActions: ObservableSnapshot<boolean>;
    panelTrailingIds: ObservableSnapshot<ReadonlySet<string>>;
    sectionBadgeIds: ObservableSnapshot<ReadonlySet<string>>;
    hasToggleBadge: ObservableSnapshot<boolean>;
    hasWorkspaceContent: ObservableSnapshot<boolean>;
  };
};

export type SidebarEnhancedRootProps = PropsRuntime<"sidebar"> &
  PropsRenderSlots<
    | "sidebar.brand.mark"
    | "sidebar.brand.name"
    | "sidebar.toggle.badge"
    | "sidebar.panellist.actions"
    | "sidebar.workspaces"
    | "sidebar.workspaces.content"
    | "sidebar.settings"
    | "sidebar.footer.action"
    | "sidebar.session.action"
    | "sidebar.section.panel"
    | "sidebar.section.header.action"
  > &
  PropsRenderFactories &
  InjectFace<SidebarEnhancedInjected> &
  PropsLocale<"sidebar.enhance">;
