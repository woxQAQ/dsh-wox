/** Window-chrome leading controls for narrow drawer and collapsed macOS sidebar (`shell.leading`). */

import { memo } from "react";
import type {
  InjectFace,
  PropsLocale,
  PropsRuntime,
} from "@deepseek-ai/dsh-client-ui-slots/client";
import type {} from "@deepseek-ai/dsh-client-ui-layout/client";
import type { SidebarEnhancedInjected } from "./contract.ts";
import { NewChatIcon, PanelLeftIcon } from "./icons.tsx";
import { Tooltip } from "./primitives.tsx";

export type HeaderLeadingControlsProps = PropsRuntime<"shell.leading"> &
  InjectFace<SidebarEnhancedInjected> &
  PropsLocale<"sidebar.enhance">;

export const HeaderLeadingControls = memo(function HeaderLeadingControls({
  toggleSidebar,
  startSession,
  trackEntryClick,
  useRemoteAccess,
  useShortcuts,
  t,
}: HeaderLeadingControlsProps) {
  const canStartSession = useRemoteAccess("session/create");
  const desktop =
    typeof document !== "undefined" && document.documentElement.hasAttribute("data-platform");
  const shortcut = useShortcuts((rows) => rows.find((row) => row.id === "sidebar.left.toggle"));
  const newShortcut = useShortcuts((rows) => rows.find((row) => row.id === "session.new"));

  return (
    <div className="dse-leading-controls">
      <Tooltip label={t("toggle.open")} shortcutKeys={shortcut?.keys} side="bottom">
        <button
          data-sidebar-opener
          type="button"
          className="dse-leading-btn"
          aria-label={t("toggle.open")}
          aria-keyshortcuts={shortcut?.aria}
          onClick={() => {
            toggleSidebar();
          }}
        >
          <PanelLeftIcon size={16} />
        </button>
      </Tooltip>
      {desktop && canStartSession && (
        <Tooltip label={t("session.new.label")} shortcutKeys={newShortcut?.keys} side="bottom">
          <button
            type="button"
            className="dse-leading-btn"
            aria-label={t("session.new.label")}
            aria-keyshortcuts={newShortcut?.aria}
            onClick={() => {
              trackEntryClick({ menu_name: "new_session", position: "titlebar" });
              startSession();
            }}
          >
            <NewChatIcon size={16} />
          </button>
        </Tooltip>
      )}
    </div>
  );
});
