/**
 * End-to-end behavioral tests for the compiled Electron viewer bundle
 * (`app/dist/main.cjs` and `app/dist/preload.cjs`).
 *
 * Drives the actual compiled CJS entrypoints inside a fresh Node child process
 * with an in-memory `electron` harness so the full main/preload lifecycle runs
 * deterministically in headless CI and Nix sandboxes without requiring a display.
 */

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const appDir = join(pluginRoot, "app");
const mainBundle = join(appDir, "dist", "main.cjs");
const preloadBundle = join(appDir, "dist", "preload.cjs");

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-electron-viewer-test-"));
  tempDirs.push(dir);
  return dir;
}

beforeAll(() => {
  const res = spawnSync("bun", [join(pluginRoot, "scripts", "build.ts"), "--viewer-only"], {
    cwd: pluginRoot,
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw new Error(`Viewer build failed:\n${res.stdout}\n${res.stderr}`);
  }
});

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

interface HarnessReport {
  readonly appName: string | null;
  readonly dockIcon: string | null;
  readonly userDataPath: string | null;
  readonly createdOptions: Record<string, unknown> | null;
  readonly loadedUrls: string[];
  readonly insertedCss: string[];
  readonly externalUrls: string[];
  readonly windowOpenResults: Array<{ url: string; action: string }>;
  readonly willNavigatePrevented: Array<{ url: string; prevented: boolean }>;
  readonly permissionChecks: Array<{ origin: string; permission: string; granted: boolean }>;
  readonly executedScripts: string[];
  readonly retryReloadCount: number;
  readonly httpApi: string[];
  readonly trustedReservation: boolean;
  readonly preloadExposedOnData: boolean;
  readonly quitCount: number;
}

function runViewerHarness(options: {
  readonly platform?: "darwin" | "linux";
  readonly env: Record<string, string | undefined>;
  readonly appDataDir: string;
  readonly scenario: "workspace" | "missing-url";
}): HarnessReport {
  const driverPath = join(options.appDataDir, "driver.cjs");
  const reportPath = join(options.appDataDir, "report.json");

  writeFileSync(
    driverPath,
    `
const Module = require('node:module');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');

Object.defineProperty(process, 'platform', { value: ${JSON.stringify(options.platform ?? process.platform)} });
const appDataDir = ${JSON.stringify(options.appDataDir)};
const scenario = ${JSON.stringify(options.scenario)};
const mainBundle = ${JSON.stringify(mainBundle)};
const preloadBundle = ${JSON.stringify(preloadBundle)};

const state = {
  appName: null,
  dockIcon: null,
  userDataPath: null,
  createdOptions: null,
  loadedUrls: [],
  insertedCss: [],
  externalUrls: [],
  windowOpenResults: [],
  willNavigatePrevented: [],
  permissionChecks: [],
  executedScripts: [],
  retryReloadCount: 0,
  httpApi: [],
  trustedReservation: false,
  preloadExposedOnData: false,
  quitCount: 0,
};

const appEmitter = new EventEmitter();
const ipcHandlers = new Map();
let permissionHandler = null;
const windows = [];

class FakeWebContents extends EventEmitter {
  constructor() {
    super();
    this.currentUrl = 'about:blank';
    this.windowOpenHandler = null;
    this.navigationHistory = {
      canGoBack: () => false,
      canGoForward: () => false,
      goBack: () => {},
      goForward: () => {},
    };
  }
  getURL() { return this.currentUrl; }
  reload() { this.emit('dom-ready'); }
  reloadIgnoringCache() { this.emit('dom-ready'); }
  toggleDevTools() {}
  async insertCSS(css) { state.insertedCss.push(css); return 'css-key'; }
  async executeJavaScript(code) { state.executedScripts.push(code); return true; }
  setWindowOpenHandler(fn) { this.windowOpenHandler = fn; }
  cut() {}
  copy() {}
  paste() {}
  selectAll() {}
  undo() {}
  redo() {}
  inspectElement() {}
}

class FakeBrowserWindow extends EventEmitter {
  constructor(opts) {
    super();
    state.createdOptions = opts;
    this.webContents = new FakeWebContents();
    this._bounds = { x: opts.x ?? 120, y: opts.y ?? 90, width: opts.width ?? 1280, height: opts.height ?? 840 };
    this._maximized = false;
    this._destroyed = false;
    windows.push(this);
  }
  async loadURL(url) {
    this.webContents.currentUrl = url;
    state.loadedUrls.push(url);
    this.webContents.emit('dom-ready');
    this.webContents.emit('did-finish-load');
  }
  show() {}
  focus() {}
  restore() {}
  maximize() { this._maximized = true; }
  isMinimized() { return false; }
  isMaximized() { return this._maximized; }
  isDestroyed() { return this._destroyed; }
  getBounds() { return { ...this._bounds }; }
  getNormalBounds() { return { ...this._bounds }; }
  setTitle() {}
  static getAllWindows() { return windows; }
}

const fakeElectron = {
  app: {
    setName(name) { state.appName = name; },
    dock: process.platform === 'darwin' ? { setIcon(image) { state.dockIcon = image; } } : undefined,
    setPath(key, val) { if (key === 'userData') state.userDataPath = val; },
    getPath(key) {
      if (key === 'appData') return appDataDir;
      if (key === 'userData') return state.userDataPath ?? path.join(appDataDir, 'default');
      return appDataDir;
    },
    whenReady: () => Promise.resolve(),
    quit() { state.quitCount += 1; },
    on: (ev, fn) => appEmitter.on(ev, fn),
  },
  BrowserWindow: FakeBrowserWindow,
  Menu: {
    buildFromTemplate: (tpl) => ({ tpl, popup() {} }),
    setApplicationMenu: () => {},
  },
  nativeTheme: { shouldUseDarkColors: false },
  screen: {
    getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 2560, height: 1440 } }],
  },
  session: {
    defaultSession: {
      setPermissionRequestHandler: (fn) => { permissionHandler = fn; },
    },
  },
  shell: {
    openExternal: async (url) => { state.externalUrls.push(url); },
  },
  ipcMain: {
    handle(channel,fn){ ipcHandlers.set(channel,fn); },
    on(channel, fn) { ipcHandlers.set(channel, fn); },
  },
  ipcRenderer: {
    invoke(channel,url){
      const owner=windows[0].webContents;
      return Promise.resolve(ipcHandlers.get(channel)({sender:owner,senderFrame:owner.mainFrame},url));
    },
    send(channel) {
      const fn = ipcHandlers.get(channel);
      if (fn && windows[0]) fn({ sender: windows[0].webContents });
    },
  },
  contextBridge: {
    exposeInMainWorld(key, api) {
      globalThis.__lastExposed = { key, api };
    },
  },
};

const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return fakeElectron;
  return origLoad.apply(this, arguments);
};

function probePreload(protocol) {
  delete globalThis.__lastExposed;
  globalThis.location = { protocol };
  delete require.cache[preloadBundle];
  require(preloadBundle);
  return globalThis.__lastExposed ?? null;
}

require(mainBundle);

setTimeout(async () => {
  const win = windows[0];
  const wc = win.webContents;

  wc.mainFrame={url:wc.getURL()};
  const preview=probePreload('http:');
  state.httpApi=Object.keys(preview.api);
  state.trustedReservation=!!(await preview.api.reserve('https://example.com'));
  const dataBridge = probePreload('data:');
  state.preloadExposedOnData = dataBridge !== null;

  if (scenario === 'workspace') {
    // 1. External window.open should open externally and deny popup.
    const openRes = wc.windowOpenHandler({ url: 'https://example.com/docs', frameName: '', disposition: 'foreground-tab' });
    state.windowOpenResults.push({ url: 'https://example.com/docs', action: openRes.action });

    // 2. javascript: window.open must be denied without calling openExternal.
    const jsRes = wc.windowOpenHandler({ url: 'javascript:alert(1)', frameName: '', disposition: 'foreground-tab' });
    state.windowOpenResults.push({ url: 'javascript:alert(1)', action: jsRes.action });

    // 3. Same-origin navigation stays inside window; cross-origin navigation opens externally.
    for (const url of ['http://127.0.0.1:41234/session/42', 'https://github.com/deepseek-ai']) {
      let prevented = false;
      wc.emit('will-navigate', { preventDefault() { prevented = true; } }, url);
      state.willNavigatePrevented.push({ url, prevented });
    }

    // 4. Primary + Comma triggers Settings toggle script in page.
    let shortcutPrevented = false;
    wc.emit(
      'before-input-event',
      { preventDefault() { shortcutPrevented = true; } },
      {
        type: 'keyDown',
        key: ',',
        code: 'Comma',
        control: process.platform !== 'darwin',
        meta: process.platform === 'darwin',
        alt: false,
        shift: false,
        isAutoRepeat: false,
        isComposing: false,
      },
    );

    // 5. Permission handler allows media on workspace origin and denies others.
    for (const [origin, permission] of [
      ['http://127.0.0.1:41234', 'media'],
      ['https://evil.example', 'media'],
      ['http://127.0.0.1:41234', 'geolocation'],
    ]) {
      let granted = false;
      permissionHandler(wc, permission, (ok) => { granted = ok; }, { securityOrigin: origin });
      state.permissionChecks.push({ origin, permission, granted });
    }

    // 6. Main-frame load failure shows error view; clicking retry reloads target URL.
    const beforeFailureCount = state.loadedUrls.length;
    wc.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', 'http://127.0.0.1:41234/', true);
    dataBridge.api.retry();
    state.retryReloadCount = state.loadedUrls.length - beforeFailureCount;

    // 7. Closing persists window bounds and triggers quit on non-macOS.
    win._bounds = { x: 200, y: 120, width: 1440, height: 900 };
    win.emit('close');
    win._destroyed = true;
    win.emit('closed');
    appEmitter.emit('window-all-closed');
  } else {
    let granted = false;
    permissionHandler(wc, 'media', (ok) => { granted = ok; }, { securityOrigin: 'http://127.0.0.1:41234' });
    state.permissionChecks.push({ origin: 'http://127.0.0.1:41234', permission: 'media', granted });
  }

  fs.writeFileSync(${JSON.stringify(reportPath)}, JSON.stringify(state, null, 2));
  process.exit(0);
}, 30);
`,
  );

  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const [key, value] of Object.entries(options.env)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  const run = spawnSync("node", [driverPath], {
    env,
    encoding: "utf8",
    timeout: 10_000,
  });
  if (run.status !== 0) {
    throw new Error(
      `Electron viewer harness failed (exit ${run.status}):\n${run.stdout}\n${run.stderr}`,
    );
  }

  return JSON.parse(readFileSync(reportPath, "utf8")) as HarnessReport;
}

describe("compiled Electron viewer lifecycle", () => {
  test("isolates userData per profile, injects font CSS, enforces navigation/permission boundaries, recovers on error, and persists bounds", () => {
    const appDataDir = makeTempDir();
    const profileDir = join(appDataDir, "dsh-shell", "work_team");
    mkdirSync(profileDir, { recursive: true });
    // Seed off-screen persisted bounds to verify display workArea clamping.
    writeFileSync(
      join(profileDir, "window-state.json"),
      JSON.stringify({ x: 9999, y: 9999, width: 500, height: 400 }),
    );

    const report = runViewerHarness({
      appDataDir,
      scenario: "workspace",
      env: {
        DSH_SHELL_URL: "http://127.0.0.1:41234/?token=secret-abc",
        DSH_SHELL_PROFILE: "work/team",
      },
    });

    expect(existsSync(mainBundle)).toBe(true);
    expect(existsSync(preloadBundle)).toBe(true);
    expect(report.appName).toBe("DeepSeek Harness");
    expect(report.userDataPath).toBe(profileDir);
    expect(report.createdOptions?.width).toBe(760);
    expect(report.createdOptions?.height).toBe(520);
    expect(report.createdOptions?.x).toBeUndefined();
    expect(report.createdOptions?.y).toBeUndefined();
    expect(report.createdOptions?.title).toBe("DeepSeek Harness (work/team)");

    expect(report.loadedUrls[0]).toBe("http://127.0.0.1:41234/?token=secret-abc");
    expect(report.insertedCss[0]).toContain("--dsh-font-family-code-default");
    expect(report.insertedCss[0]).toContain("monospace");

    expect(report.httpApi).toEqual(["reserve"]);
    expect(report.trustedReservation).toBe(true);
    expect(report.preloadExposedOnData).toBe(true);

    expect(report.windowOpenResults).toEqual([
      { url: "https://example.com/docs", action: "deny" },
      { url: "javascript:alert(1)", action: "deny" },
    ]);
    expect(report.willNavigatePrevented).toEqual([
      { url: "http://127.0.0.1:41234/session/42", prevented: false },
      { url: "https://github.com/deepseek-ai", prevented: true },
    ]);
    expect(report.externalUrls).toEqual([
      "https://example.com/docs",
      "https://github.com/deepseek-ai",
    ]);

    expect(report.executedScripts.length).toBe(1);
    expect(report.executedScripts[0]).toContain("openSettings");

    expect(report.permissionChecks).toEqual([
      { origin: "http://127.0.0.1:41234", permission: "media", granted: true },
      { origin: "https://evil.example", permission: "media", granted: false },
      { origin: "http://127.0.0.1:41234", permission: "geolocation", granted: false },
    ]);

    // Error page loaded, then retry reloaded the workspace URL.
    expect(report.retryReloadCount).toBe(2);
    expect(report.loadedUrls[1]).toContain("data:text/html");
    expect(report.loadedUrls[1]).toContain("ERR_CONNECTION_REFUSED");
    expect(report.loadedUrls[2]).toBe("http://127.0.0.1:41234/?token=secret-abc");

    const persisted = JSON.parse(readFileSync(join(profileDir, "window-state.json"), "utf8")) as {
      width: number;
      height: number;
      x: number;
      y: number;
    };
    expect(persisted).toMatchObject({ x: 200, y: 120, width: 1440, height: 900 });
  });

  for (const platform of ["linux", "darwin"] as const) {
    test(`uses the bundled desktop icon on ${platform}`, () => {
      const report = runViewerHarness({
        platform,
        appDataDir: makeTempDir(),
        scenario: "missing-url",
        env: { DSH_SHELL_URL: undefined },
      });
      const isMac = platform === "darwin";
      const icon = join(appDir, "assets", isMac ? "icon-macos.png" : "icon.png");
      expect(report.createdOptions?.icon).toBe(icon);
      expect(report.dockIcon).toBe(isMac ? icon : null);
      expect(readFileSync(icon).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    });
  }

  test("renders missing-target guidance and denies permissions when launched without DSH_SHELL_URL", () => {
    const appDataDir = makeTempDir();
    const report = runViewerHarness({
      appDataDir,
      scenario: "missing-url",
      env: {
        DSH_SHELL_URL: undefined,
        DSH_SHELL_PROFILE: undefined,
      },
    });

    expect(report.loadedUrls).toHaveLength(1);
    expect(report.loadedUrls[0]).toContain("data:text/html");
    expect(decodeURIComponent(report.loadedUrls[0]!)).toContain("dsh web");
    expect(report.insertedCss).toHaveLength(0);
    expect(report.permissionChecks).toEqual([
      { origin: "http://127.0.0.1:41234", permission: "media", granted: false },
    ]);
  });
});
