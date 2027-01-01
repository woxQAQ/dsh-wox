/**
 * Electron main process entry for the `dsh-shell` desktop viewer.
 *
 * Reads the authenticated workspace URL from `DSH_SHELL_URL` (never argv),
 * isolates Chromium storage per DSH profile, routes external links to the
 * default browser, and exits cleanly so `dsh` can honor `exitOnClose`.
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  app,
  BrowserWindow,
  ipcMain,
  nativeTheme,
  screen,
  session,
  shell,
  type Input,
} from "electron";
import {
  buildLoadErrorHtml,
  buildMissingTargetHtml,
  buildPageOverrideCss,
  MIN_WINDOW_SIZE,
  parseShellTargetUrl,
  resolveExternalUrl,
  resolveProfileStorageKey,
  RETRY_IPC_CHANNEL,
  PREVIEW_IPC_CHANNEL,
  sanitizeWindowBounds,
  TOGGLE_SETTINGS_SCRIPT,
  windowTitleForProfile,
  type WindowBounds,
} from "./contract.ts";
import { buildContextMenu, syncApplicationMenu, type ShellActions } from "./menu.ts";
import { previewAccess } from "./preview.ts";

const ALLOWED_PERMISSIONS = new Set([
  "media",
  "notifications",
  "clipboard-read",
  "clipboard-sanitized-write",
]);

const targetUrl = parseShellTargetUrl(process.env.DSH_SHELL_URL);
const targetOrigin = targetUrl !== null ? new URL(targetUrl).origin : null;
const profile = process.env.DSH_SHELL_PROFILE?.trim();
const windowTitle = windowTitleForProfile(profile);
const iconPath = join(
  __dirname,
  "..",
  "assets",
  process.platform === "darwin" ? "icon-macos.png" : "icon.png",
);

app.setName("DeepSeek Harness");
app.setPath(
  "userData",
  join(app.getPath("appData"), "dsh-shell", resolveProfileStorageKey(profile)),
);

let mainWindow: BrowserWindow | null = null;
let reservePreview: ReturnType<typeof previewAccess> | undefined;
let saveBoundsTimer: ReturnType<typeof setTimeout> | null = null;

function windowStatePath(): string {
  return join(app.getPath("userData"), "window-state.json");
}

function loadWindowBounds(): WindowBounds {
  const displays = screen.getAllDisplays().map((display) => display.workArea);
  try {
    const parsed: unknown = JSON.parse(readFileSync(windowStatePath(), "utf8"));
    return sanitizeWindowBounds(parsed, displays);
  } catch {
    return sanitizeWindowBounds(null, displays);
  }
}

function saveWindowBounds(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const normal = win.getNormalBounds();
  const state: WindowBounds = {
    width: normal.width,
    height: normal.height,
    x: normal.x,
    y: normal.y,
    maximized: win.isMaximized(),
  };
  try {
    const file = windowStatePath();
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify(state, null, 2)}\n`);
  } catch {
    // Persisting window geometry is best-effort; never fail shutdown on disk errors.
  }
}

function scheduleSaveBounds(win: BrowserWindow): void {
  if (saveBoundsTimer !== null) clearTimeout(saveBoundsTimer);
  saveBoundsTimer = setTimeout(() => {
    saveBoundsTimer = null;
    saveWindowBounds(win);
  }, 250);
}

function encodeHtmlDataUrl(html: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function loadWorkspace(win: BrowserWindow): void {
  if (targetUrl !== null) {
    void win.loadURL(targetUrl);
  } else {
    void win.loadURL(encodeHtmlDataUrl(buildMissingTargetHtml()));
  }
}

function isPrimaryModifier(input: Input): boolean {
  const isMac = process.platform === "darwin";
  return isMac ? input.meta && !input.control : input.control && !input.meta;
}

function createMainWindow(): BrowserWindow {
  const bounds = loadWindowBounds();
  const win = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    ...(bounds.x !== undefined ? { x: bounds.x } : {}),
    ...(bounds.y !== undefined ? { y: bounds.y } : {}),
    minWidth: MIN_WINDOW_SIZE.width,
    minHeight: MIN_WINDOW_SIZE.height,
    title: windowTitle,
    icon: iconPath,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#0b1120" : "#ffffff",
    autoHideMenuBar: process.platform !== "darwin",
    titleBarStyle: "default",
    webPreferences: {
      webviewTag: targetOrigin !== null,
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  const wc = win.webContents;
  if (targetOrigin)
    reservePreview = previewAccess(wc, targetOrigin, (key) => session.fromPartition(key));

  const actions: ShellActions = {
    canGoBack: () => !win.isDestroyed() && wc.navigationHistory.canGoBack(),
    canGoForward: () => !win.isDestroyed() && wc.navigationHistory.canGoForward(),
    hasUrl: () => targetUrl !== null,
    currentUrl: () => {
      if (win.isDestroyed()) return targetUrl;
      const live = parseShellTargetUrl(wc.getURL());
      return live ?? targetUrl;
    },
    goBack: () => {
      if (!win.isDestroyed() && wc.navigationHistory.canGoBack()) {
        wc.navigationHistory.goBack();
      }
    },
    goForward: () => {
      if (!win.isDestroyed() && wc.navigationHistory.canGoForward()) {
        wc.navigationHistory.goForward();
      }
    },
    reload: () => {
      if (win.isDestroyed()) return;
      if (wc.getURL().startsWith("data:")) {
        loadWorkspace(win);
      } else {
        wc.reload();
      }
    },
    forceReload: () => {
      if (win.isDestroyed()) return;
      if (wc.getURL().startsWith("data:")) {
        loadWorkspace(win);
      } else {
        wc.reloadIgnoringCache();
      }
    },
    toggleDevTools: () => {
      if (!win.isDestroyed()) wc.toggleDevTools();
    },
    openSettings: () => {
      if (win.isDestroyed() || targetUrl === null || wc.getURL().startsWith("data:")) return;
      void wc.executeJavaScript(TOGGLE_SETTINGS_SCRIPT, true).catch(() => {});
    },
    showMainWindow: () => {
      if (win.isDestroyed()) return;
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    },
  };

  const refreshMenu = (): void => {
    syncApplicationMenu(actions);
  };

  refreshMenu();

  win.once("ready-to-show", () => {
    if (bounds.maximized) win.maximize();
    win.show();
  });

  win.on("resize", () => scheduleSaveBounds(win));
  win.on("move", () => scheduleSaveBounds(win));
  win.on("maximize", () => scheduleSaveBounds(win));
  win.on("unmaximize", () => scheduleSaveBounds(win));
  win.on("close", () => {
    if (saveBoundsTimer !== null) {
      clearTimeout(saveBoundsTimer);
      saveBoundsTimer = null;
    }
    saveWindowBounds(win);
  });
  win.on("closed", () => {
    if (mainWindow === win) {
      mainWindow = null;
      reservePreview = undefined;
    }
  });

  const pageCss = buildPageOverrideCss(process.platform);
  wc.on("dom-ready", () => {
    if (parseShellTargetUrl(wc.getURL()) !== null) {
      void wc.insertCSS(pageCss).catch(() => {});
    }
    refreshMenu();
  });
  wc.on("did-finish-load", refreshMenu);
  wc.on("did-navigate", refreshMenu);
  wc.on("did-navigate-in-page", refreshMenu);

  wc.on("did-fail-load", (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    // Ignore benign cancellations (e.g. redirects or user-triggered reload).
    if (!isMainFrame || errorCode === -3) return;
    void win.loadURL(encodeHtmlDataUrl(buildLoadErrorHtml(errorDescription)));
    refreshMenu();
  });

  wc.setWindowOpenHandler(({ url }) => {
    const external = resolveExternalUrl(url, targetOrigin, { newWindow: true });
    if (external !== null) {
      void shell.openExternal(external);
    }
    return { action: "deny" };
  });

  wc.on("will-navigate", (event, url) => {
    if (url.startsWith("data:")) return;
    const external = resolveExternalUrl(url, targetOrigin);
    if (external !== null) {
      event.preventDefault();
      void shell.openExternal(external);
    }
  });

  // Handle shell-level shortcuts reliably even when the Linux menu bar is hidden.
  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown" || input.isAutoRepeat || input.isComposing) return;
    if (!isPrimaryModifier(input) || input.alt) return;

    if (!input.shift && (input.code === "Comma" || input.key === ",")) {
      event.preventDefault();
      actions.openSettings();
      return;
    }
    if (!input.shift && (input.code === "BracketLeft" || input.key === "[")) {
      event.preventDefault();
      actions.goBack();
      return;
    }
    if (!input.shift && (input.code === "BracketRight" || input.key === "]")) {
      event.preventDefault();
      actions.goForward();
      return;
    }
    if (input.shift && (input.code === "KeyO" || input.key.toLowerCase() === "o")) {
      const current = actions.currentUrl();
      if (current !== null) {
        event.preventDefault();
        void shell.openExternal(current);
      }
    }
  });

  wc.on("context-menu", (_event, params) => {
    const menu = buildContextMenu(params, wc);
    menu?.popup({ window: win });
  });

  loadWorkspace(win);
  return win;
}

function configurePermissions(): void {
  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      if (targetOrigin === null || !ALLOWED_PERMISSIONS.has(permission)) {
        callback(false);
        return;
      }
      const rawOrigin = details.securityOrigin ?? details.requestingUrl ?? webContents.getURL();
      try {
        callback(new URL(rawOrigin).origin === targetOrigin);
      } catch {
        callback(false);
      }
    },
  );
}

ipcMain.handle(PREVIEW_IPC_CHANNEL, (event, value) => reservePreview?.(event, value) ?? null);

ipcMain.on(RETRY_IPC_CHANNEL, (event) => {
  if (mainWindow === null || mainWindow.isDestroyed()) return;
  if (event.sender !== mainWindow.webContents) return;
  if (!event.sender.getURL().startsWith("data:")) return;
  loadWorkspace(mainWindow);
});

const handleTerminationSignal = (): void => {
  app.quit();
};
process.once("SIGTERM", handleTerminationSignal);
process.once("SIGINT", handleTerminationSignal);

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  if (mainWindow === null || mainWindow.isDestroyed()) {
    mainWindow = createMainWindow();
  } else {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

void app.whenReady().then(() => {
  app.dock?.setIcon(iconPath);
  configurePermissions();
  mainWindow = createMainWindow();
});
