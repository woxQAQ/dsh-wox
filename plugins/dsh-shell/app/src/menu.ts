/**
 * Native application menu and context menu builders for the Electron viewer.
 */

import {
  app,
  Menu,
  shell,
  type ContextMenuParams,
  type MenuItemConstructorOptions,
  type WebContents,
} from 'electron'

export interface ShellActions {
  canGoBack: () => boolean
  canGoForward: () => boolean
  hasUrl: () => boolean
  currentUrl: () => string | null
  goBack: () => void
  goForward: () => void
  reload: () => void
  forceReload: () => void
  toggleDevTools: () => void
  openSettings: () => void
  showMainWindow: () => void
}

/**
 * Rebuild and install the native application menu reflecting current navigation state.
 */
export function syncApplicationMenu(actions: ShellActions): void {
  const hasUrl = actions.hasUrl()
  const isMac = process.platform === 'darwin'

  const appSubmenu: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'about' as const }, { type: 'separator' as const }] : []),
    {
      label: 'Settings…',
      accelerator: 'CmdOrCtrl+,',
      enabled: hasUrl,
      click: actions.openSettings,
    },
    { type: 'separator' },
    {
      label: 'Show Window',
      click: actions.showMainWindow,
    },
    ...(isMac
      ? [
          { type: 'separator' as const },
          { role: 'hide' as const },
          { role: 'hideOthers' as const },
          { role: 'unhide' as const },
        ]
      : []),
    { type: 'separator' },
    {
      label: 'Quit DeepSeek Harness',
      accelerator: 'CmdOrCtrl+Q',
      click: () => app.quit(),
    },
  ]

  const template: MenuItemConstructorOptions[] = [
    {
      label: 'DSH',
      submenu: appSubmenu,
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        {
          label: 'Back',
          accelerator: 'CmdOrCtrl+[',
          enabled: actions.canGoBack(),
          click: actions.goBack,
        },
        {
          label: 'Forward',
          accelerator: 'CmdOrCtrl+]',
          enabled: actions.canGoForward(),
          click: actions.goForward,
        },
        {
          label: 'Reload',
          accelerator: 'CmdOrCtrl+R',
          enabled: hasUrl,
          click: actions.reload,
        },
        {
          label: 'Force Reload',
          accelerator: 'CmdOrCtrl+Shift+R',
          enabled: hasUrl,
          click: actions.forceReload,
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        {
          label: 'Open in Browser',
          accelerator: 'CmdOrCtrl+Shift+O',
          enabled: hasUrl,
          click: () => {
            const target = actions.currentUrl()
            if (target) void shell.openExternal(target)
          },
        },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        {
          label: 'Toggle Developer Tools',
          accelerator: isMac ? 'Alt+Command+I' : 'Ctrl+Shift+I',
          click: actions.toggleDevTools,
        },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

/**
 * Build a minimal context menu for text selection, editable inputs, and links.
 */
export function buildContextMenu(
  params: ContextMenuParams,
  webContents: WebContents,
): Menu | null {
  const items: MenuItemConstructorOptions[] = []

  if (params.linkURL && /^https?:|^mailto:/iu.test(params.linkURL)) {
    items.push({
      label: 'Open Link in Browser',
      click: () => {
        void shell.openExternal(params.linkURL)
      },
    })
  }

  if (params.isEditable) {
    if (items.length > 0) items.push({ type: 'separator' })
    items.push(
      { label: 'Undo', enabled: params.editFlags.canUndo, click: () => webContents.undo() },
      { label: 'Redo', enabled: params.editFlags.canRedo, click: () => webContents.redo() },
      { type: 'separator' },
      { label: 'Cut', enabled: params.editFlags.canCut, click: () => webContents.cut() },
      { label: 'Copy', enabled: params.editFlags.canCopy, click: () => webContents.copy() },
      { label: 'Paste', enabled: params.editFlags.canPaste, click: () => webContents.paste() },
      {
        label: 'Select All',
        enabled: params.editFlags.canSelectAll,
        click: () => webContents.selectAll(),
      },
    )
  } else if (params.selectionText.trim().length > 0) {
    if (items.length > 0) items.push({ type: 'separator' })
    items.push({
      label: 'Copy',
      enabled: params.editFlags.canCopy,
      click: () => webContents.copy(),
    })
  }

  return items.length > 0 ? Menu.buildFromTemplate(items) : null
}
