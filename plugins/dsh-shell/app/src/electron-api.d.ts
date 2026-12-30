declare module "electron" {
  export interface Rectangle {
    x: number;
    y: number;
    width: number;
    height: number;
  }

  export interface Display {
    workArea: Rectangle;
  }

  export interface Input {
    type: "keyDown" | "keyUp" | string;
    key: string;
    code: string;
    control: boolean;
    meta: boolean;
    alt: boolean;
    shift: boolean;
    isAutoRepeat: boolean;
    isComposing: boolean;
  }

  export interface Event {
    preventDefault(): void;
  }

  export interface HandlerDetails {
    url: string;
    frameName: string;
    disposition: string;
  }

  export type WindowOpenHandlerResponse = { action: "deny" } | { action: "allow" };

  export interface ContextMenuParams {
    selectionText: string;
    isEditable: boolean;
    editFlags: {
      canUndo: boolean;
      canRedo: boolean;
      canCut: boolean;
      canCopy: boolean;
      canPaste: boolean;
      canSelectAll: boolean;
    };
    linkURL: string;
  }

  export interface NavigationHistory {
    canGoBack(): boolean;
    canGoForward(): boolean;
    goBack(): void;
    goForward(): void;
  }

  export interface WebContents {
    readonly navigationHistory: NavigationHistory;
    getURL(): string;
    reload(): void;
    reloadIgnoringCache(): void;
    toggleDevTools(): void;
    insertCSS(css: string): Promise<string>;
    executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
    setWindowOpenHandler(handler: (details: HandlerDetails) => WindowOpenHandlerResponse): void;
    cut(): void;
    copy(): void;
    paste(): void;
    selectAll(): void;
    undo(): void;
    redo(): void;
    inspectElement(x: number, y: number): void;
    on(event: "dom-ready", listener: () => void): this;
    on(event: "did-finish-load", listener: () => void): this;
    on(event: "did-navigate", listener: () => void): this;
    on(event: "did-navigate-in-page", listener: () => void): this;
    on(
      event: "did-fail-load",
      listener: (
        event: Event,
        errorCode: number,
        errorDescription: string,
        validatedURL: string,
        isMainFrame: boolean,
      ) => void,
    ): this;
    on(event: "will-navigate", listener: (event: Event, url: string) => void): this;
    on(event: "before-input-event", listener: (event: Event, input: Input) => void): this;
    on(event: "context-menu", listener: (event: Event, params: ContextMenuParams) => void): this;
  }

  export interface BrowserWindowConstructorOptions {
    width?: number;
    height?: number;
    x?: number;
    y?: number;
    minWidth?: number;
    minHeight?: number;
    title?: string;
    icon?: string;
    show?: boolean;
    backgroundColor?: string;
    autoHideMenuBar?: boolean;
    titleBarStyle?: "default" | "hidden" | "hiddenInset" | "customButtonsOnHover";
    webPreferences?: {
      preload?: string;
      contextIsolation?: boolean;
      nodeIntegration?: boolean;
      sandbox?: boolean;
      spellcheck?: boolean;
    };
  }

  export class BrowserWindow {
    constructor(options?: BrowserWindowConstructorOptions);
    readonly webContents: WebContents;
    loadURL(url: string): Promise<void>;
    show(): void;
    focus(): void;
    restore(): void;
    maximize(): void;
    isMinimized(): boolean;
    isMaximized(): boolean;
    isDestroyed(): boolean;
    getBounds(): Rectangle;
    getNormalBounds(): Rectangle;
    setTitle(title: string): void;
    once(event: "ready-to-show", listener: () => void): this;
    on(
      event: "resize" | "move" | "maximize" | "unmaximize" | "close" | "closed",
      listener: () => void,
    ): this;
    static getAllWindows(): BrowserWindow[];
  }

  export interface MenuItemConstructorOptions {
    label?: string;
    type?: "normal" | "separator" | "submenu" | "checkbox" | "radio";
    role?:
      | "about"
      | "hide"
      | "hideOthers"
      | "unhide"
      | "quit"
      | "undo"
      | "redo"
      | "cut"
      | "copy"
      | "paste"
      | "selectAll"
      | "resetZoom"
      | "zoomIn"
      | "zoomOut"
      | "togglefullscreen"
      | "minimize"
      | "zoom"
      | "close";
    accelerator?: string;
    enabled?: boolean;
    submenu?: MenuItemConstructorOptions[];
    click?: () => void;
  }

  export class Menu {
    popup(options?: { window?: BrowserWindow }): void;
    static buildFromTemplate(template: MenuItemConstructorOptions[]): Menu;
    static setApplicationMenu(menu: Menu | null): void;
  }

  export interface Session {
    setPermissionRequestHandler(
      handler:
        | ((
            webContents: WebContents,
            permission: string,
            callback: (permissionGranted: boolean) => void,
            details: { requestingUrl?: string; securityOrigin?: string },
          ) => void)
        | null,
    ): void;
  }

  export const session: {
    readonly defaultSession: Session;
  };

  export const screen: {
    getAllDisplays(): Display[];
  };

  export const nativeTheme: {
    readonly shouldUseDarkColors: boolean;
  };

  export const shell: {
    openExternal(url: string): Promise<void>;
  };

  export const ipcMain: {
    on(channel: string, listener: (event: { sender: WebContents }) => void): void;
  };

  export const ipcRenderer: {
    send(channel: string, ...args: unknown[]): void;
  };

  export const contextBridge: {
    exposeInMainWorld(apiKey: string, api: unknown): void;
  };

  export const app: {
    readonly dock?: { setIcon(image: string): void };
    setName(name: string): void;
    setPath(name: "userData", path: string): void;
    getPath(name: "appData" | "userData"): string;
    whenReady(): Promise<void>;
    quit(): void;
    on(event: "window-all-closed" | "activate" | "before-quit", listener: () => void): void;
  };
}
