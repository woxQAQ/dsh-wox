import { openUrl } from "nsh";
import { Application, Menu, type MenuItem } from "nsh/desktop";
import process from "process";

export interface ShellActions {
  canGoBack: () => boolean;
  canGoForward: () => boolean;
  hasUrl: () => boolean;
  currentUrl: () => string | null;
  goBack: () => void;
  goForward: () => void;
  reload: () => void;
  openSettings: () => void;
  showMainWindow: () => void;
}

export function syncApplicationMenu(actions: ShellActions): void {
  const hasUrl = actions.hasUrl();
  const isMac = process.platform === "macos";
  const macHideItems: MenuItem[] = isMac
    ? [
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
      ]
    : [];

  Menu.setApplicationMenu([
    {
      label: "DSH",
      submenu: [
        ...(isMac
          ? [{ role: "about" } as MenuItem, { type: "separator" } as MenuItem]
          : []),
        {
          label: "Settings…",
          shortcut: "mod+,",
          disabled: !hasUrl,
          onSelect: actions.openSettings,
        },
        { type: "separator" },
        {
          label: "Show Window",
          onSelect: actions.showMainWindow,
        },
        ...macHideItems,
        { type: "separator" },
        {
          label: "Quit DSH",
          role: "quit",
          onSelect: () => Application.quit(),
        },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        {
          label: "Back",
          shortcut: "mod+[",
          disabled: !actions.canGoBack(),
          onSelect: actions.goBack,
        },
        {
          label: "Forward",
          shortcut: "mod+]",
          disabled: !actions.canGoForward(),
          onSelect: actions.goForward,
        },
        {
          label: "Reload",
          shortcut: "mod+r",
          disabled: !hasUrl,
          onSelect: actions.reload,
        },
        { type: "separator" },
        {
          label: "Open in Browser",
          shortcut: "mod+shift+o",
          disabled: !hasUrl,
          onSelect: () => {
            const target = actions.currentUrl();
            if (target) void openUrl(target);
          },
        },
        { type: "separator" },
        { role: "toggleFullScreen" },
      ],
    },
    {
      label: "Window",
      submenu: [
        { role: "minimize" },
        { role: "zoom" },
        { type: "separator" },
        { role: "close" },
      ],
    },
  ]);
}
