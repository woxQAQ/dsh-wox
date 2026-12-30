/**
 * L1 Fixed Activity Icon Rail (`56px`).
 *
 * Always stays pinned at the left edge of the sidebar column:
 * - Top: Brand mark (acts as L2 expand/collapse affordance when collapsed) + primary functional zones
 * - Middle: Optional More popover (`sidebar.panellist.actions`) for unpinned global panels & plugin creation
 * - Bottom: Bottom-banded extension sections + `sidebar.footer.action` + `sidebar.settings` (icon-only rail mode)
 */

import { memo, useCallback, useMemo, useState } from "react";
import type {
  PropsLocale,
  PropsRenderFactories,
  PropsRenderSlots,
} from "@deepseek-ai/dsh-client-ui-slots/client";
import type { MainPanelId } from "@deepseek-ai/dsh-client-ui-layout/client";
import {
  WORKSPACES_SECTION_ID,
  type ResolvedSidebarSection,
  type SidebarSectionId,
} from "./contract.ts";
import {
  AppsMoreIcon,
  BrandFallbackMark,
  FallbackSectionIcon,
  PanelLeftIcon,
  WorkspacesIcon,
} from "./icons.tsx";
import { FIXED_PANEL_ID } from "./panel-pins.ts";
import { PopoverMenu, Tooltip } from "./primitives.tsx";

const BRAND_MARK_OWNER = { size: 22 } as const;
const BRAND_MARK_OPTS = { fallback: <BrandFallbackMark size={22} /> } as const;
const EMPTY_OWNER = {} as const;
const RAIL_WIDE_FALSE = { wide: false } as const;

export interface RailBarProps
  extends
    PropsRenderSlots<
      | "sidebar.brand.mark"
      | "sidebar.toggle.badge"
      | "sidebar.panellist.actions"
      | "sidebar.footer.action"
      | "sidebar.settings"
    >,
    PropsRenderFactories,
    PropsLocale<"sidebar.enhance"> {
  readonly sections: readonly ResolvedSidebarSection[];
  readonly activeSectionId: SidebarSectionId;
  readonly activeMainPanelId: MainPanelId | null;
  readonly collapsed: boolean;
  readonly drawer: boolean;
  readonly windowsTitlebar: boolean;
  readonly hasEntryActions: boolean;
  readonly panelTrailingIds: ReadonlySet<string>;
  readonly sectionBadgeIds: ReadonlySet<string>;
  readonly hasToggleBadge: boolean;
  readonly allPanellist: readonly { id: MainPanelId; order: number; label: string }[];
  readonly unpinned: readonly string[];
  readonly toggleShortcutKeys?: readonly string[] | undefined;
  readonly toggleShortcutAria?: string | undefined;
  readonly onToggleSidebar: () => void;
  readonly onActivateSection: (id: SidebarSectionId) => void;
  readonly onOpenMorePanel: (id: string) => void;
  readonly onPinnedChange: (id: string, pinned: boolean) => void;
  readonly onTrackMoreClick: () => void;
}

function renderSectionGlyph(
  section: ResolvedSidebarSection,
  active: boolean,
  renderFactorySlot: PropsRenderFactories["renderFactorySlot"],
) {
  if (section.hasCustomIcon) {
    return renderFactorySlot("sidebar.section.icon", { id: section.id, size: 18, active });
  }
  if (section.source === "panellist") {
    return renderFactorySlot("sidebar.panel.icon", { id: section.id, size: 18, active });
  }
  if (section.id === WORKSPACES_SECTION_ID) {
    return <WorkspacesIcon size={18} />;
  }
  return <FallbackSectionIcon size={18} />;
}

function renderSectionBadge(
  section: ResolvedSidebarSection,
  active: boolean,
  renderFactorySlot: PropsRenderFactories["renderFactorySlot"],
) {
  if (section.source === "panellist") {
    return renderFactorySlot("sidebar.panel.trailing", { id: section.id, wide: false, active });
  }
  return renderFactorySlot("sidebar.section.badge.host", { id: section.id, active });
}

interface RailSectionButtonProps {
  readonly section: ResolvedSidebarSection;
  readonly isActive: boolean;
  readonly collapsed: boolean;
  readonly hasBadge: boolean;
  readonly tooltipSide: "right" | "bottom";
  readonly onActivateSection: (id: SidebarSectionId) => void;
  readonly renderFactorySlot: PropsRenderFactories["renderFactorySlot"];
}

const RailSectionButton = memo(function RailSectionButton({
  section,
  isActive,
  collapsed,
  hasBadge,
  tooltipSide,
  onActivateSection,
  renderFactorySlot,
}: RailSectionButtonProps) {
  const handleClick = useCallback(() => {
    onActivateSection(section.id);
  }, [onActivateSection, section.id]);

  return (
    <div
      className={`dse-rail-item${isActive ? " dse-rail-item-active" : ""}`}
      data-section-id={section.id}
      data-section-source={section.source}
      data-section-active={isActive || undefined}
    >
      <Tooltip label={section.label} side={tooltipSide}>
        <button
          type="button"
          className="dse-rail-btn"
          aria-label={section.label}
          aria-current={isActive ? "page" : undefined}
          aria-pressed={section.hasPanel ? isActive && !collapsed : undefined}
          onClick={handleClick}
        >
          <span className="dse-rail-glyph" aria-hidden="true">
            {renderSectionGlyph(section, isActive, renderFactorySlot)}
          </span>
          {hasBadge && (
            <span className="dse-rail-badge">
              {renderSectionBadge(section, isActive, renderFactorySlot)}
            </span>
          )}
        </button>
      </Tooltip>
    </div>
  );
});

export const RailBar = memo(function RailBar({
  sections,
  activeSectionId,
  activeMainPanelId,
  collapsed,
  drawer,
  windowsTitlebar,
  hasEntryActions,
  panelTrailingIds,
  sectionBadgeIds,
  hasToggleBadge,
  allPanellist,
  unpinned,
  toggleShortcutKeys,
  toggleShortcutAria,
  onToggleSidebar,
  onActivateSection,
  onOpenMorePanel,
  onPinnedChange,
  onTrackMoreClick,
  renderSlot,
  renderFactorySlot,
  t,
}: RailBarProps) {
  const [moreOpen, setMoreOpen] = useState(false);
  const dismissMore = useCallback(() => {
    setMoreOpen(false);
  }, []);
  const toggleMore = useCallback(() => {
    onTrackMoreClick();
    setMoreOpen((prev) => !prev);
  }, [onTrackMoreClick]);

  const primarySections = useMemo(
    () => sections.filter((section) => section.group === "primary"),
    [sections],
  );
  const bottomSections = useMemo(
    () => sections.filter((section) => section.group === "bottom"),
    [sections],
  );
  const toggleLabel = collapsed ? t("toggle.open") : t("toggle.collapse");
  const tooltipSide = windowsTitlebar ? "bottom" : "right";

  const renderSection = (section: ResolvedSidebarSection) => {
    const hasBadge =
      section.source === "panellist"
        ? panelTrailingIds.has(section.id)
        : sectionBadgeIds.has(section.id);
    return (
      <RailSectionButton
        key={section.id}
        section={section}
        isActive={section.id === activeSectionId}
        collapsed={collapsed}
        hasBadge={hasBadge}
        tooltipSide={tooltipSide}
        onActivateSection={onActivateSection}
        renderFactorySlot={renderFactorySlot}
      />
    );
  };

  return (
    <aside
      className={`dse-rail${collapsed && !drawer ? " dse-rail-solo" : ""}`}
      aria-label={t("section.railLabel")}
      data-sidebar-rail
    >
      {/* Top brand / L2 toggle anchor */}
      <div className="dse-rail-top" data-window-drag>
        <Tooltip label={toggleLabel} shortcutKeys={toggleShortcutKeys} side={tooltipSide}>
          <button
            type="button"
            data-sidebar-toggle={collapsed ? true : undefined}
            data-modal-autofocus={drawer && collapsed ? true : undefined}
            className={`dse-rail-btn dse-rail-brand${collapsed ? " dse-rail-brand-collapsed" : ""}`}
            aria-label={toggleLabel}
            aria-keyshortcuts={toggleShortcutAria}
            onClick={onToggleSidebar}
          >
            <span className="dse-rail-mark" aria-hidden="true">
              {renderSlot("sidebar.brand.mark", BRAND_MARK_OWNER, BRAND_MARK_OPTS)}
            </span>
            <span className="dse-rail-expand-icon" aria-hidden="true">
              <PanelLeftIcon size={18} />
            </span>
            {collapsed && hasToggleBadge && (
              <span className="dse-rail-toggle-badge">
                {renderSlot("sidebar.toggle.badge", EMPTY_OWNER)}
              </span>
            )}
          </button>
        </Tooltip>
      </div>

      <div className="dse-rail-divider" aria-hidden="true" />

      {/* Primary functional zones */}
      <nav className="dse-rail-nav" aria-label={t("panels.label")}>
        {primarySections.map(renderSection)}

        {hasEntryActions && (
          <div className="dse-rail-item">
            <PopoverMenu
              open={moreOpen}
              onClose={dismissMore}
              anchor={
                <Tooltip label={t("panels.more")} side={tooltipSide} disabled={moreOpen}>
                  <button
                    type="button"
                    className={`dse-rail-btn${moreOpen ? " dse-rail-btn-open" : ""}`}
                    aria-label={t("panels.more")}
                    aria-haspopup="menu"
                    aria-expanded={moreOpen}
                    onClick={toggleMore}
                  >
                    <span className="dse-rail-glyph" aria-hidden="true">
                      <AppsMoreIcon size={18} />
                    </span>
                  </button>
                </Tooltip>
              }
            >
              {moreOpen &&
                renderSlot("sidebar.panellist.actions", {
                  entries: allPanellist
                    .filter(({ id }) => id !== FIXED_PANEL_ID)
                    .map(({ id, label }) => ({
                      id,
                      label,
                      pinned: !unpinned.includes(id),
                      active: id === activeMainPanelId,
                    })),
                  onOpen: (id) => {
                    dismissMore();
                    onOpenMorePanel(id);
                  },
                  onPinnedChange,
                  onDismiss: dismissMore,
                })}
            </PopoverMenu>
          </div>
        )}
      </nav>

      {/* Bottom fixed band: bottom sections + footer actions + settings */}
      <div className="dse-rail-bottom">
        {bottomSections.length > 0 && (
          <div className="dse-rail-bottom-sections">{bottomSections.map(renderSection)}</div>
        )}
        <div className="dse-rail-footer-actions">
          {renderSlot("sidebar.footer.action", RAIL_WIDE_FALSE)}
        </div>
        <div className="dse-rail-settings">{renderSlot("sidebar.settings", RAIL_WIDE_FALSE)}</div>
      </div>
    </aside>
  );
});
