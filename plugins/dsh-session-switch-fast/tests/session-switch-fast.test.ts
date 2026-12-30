/**
 * End-to-end behavioral tests for `dsh-session-switch-fast`.
 *
 * Exercises the full navigation-to-layout-and-DOM pipeline (including built Host
 * and Client bundles loaded through DSH's `window.__ModuleLoader__` contract)
 * rather than testing isolated helper functions.
 */

import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_SESSION_SWITCH_FAST_CONFIG, type SessionSwitchFastConfig } from "../src/types.ts";
import {
  LAYOUT_WIDTHS_STORAGE_KEY,
  SIDEBAR_RIGHT_STORAGE_PREFIX,
  predictRightbarPresentation,
  type FrameGeometrySnapshot,
  type StorageReader,
} from "../src/client/rightbar-probe.ts";
import { SESSION_SWITCHING_ATTR } from "../src/client/styles.ts";
import { SessionSwitchCoordinator } from "../src/client/switch-guard.ts";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

interface StoredTabSpec {
  readonly id: string;
  readonly kind: string;
  readonly contentId: string;
  readonly host?: "dock" | "float";
}

function makePersistedRightbarPayload(
  sessionId: string,
  options: {
    expanded: boolean;
    mode?: "push" | "fullscreen";
    tabs?: readonly StoredTabSpec[];
  },
): string {
  const tabs: Record<string, { id: string; kind: string; contentId: string; title: string }> = {};
  const dockTabIds: string[] = [];
  const floatIds: string[] = [];
  const nodes: Record<string, unknown> = {};

  for (const tab of options.tabs ?? [{ id: "tab1", kind: "files", contentId: "sidebar://files" }]) {
    tabs[tab.id] = { id: tab.id, kind: tab.kind, contentId: tab.contentId, title: tab.kind };
    if (tab.host === "float") {
      const floatPaneId = `float${floatIds.length + 1}`;
      floatIds.push(floatPaneId);
      nodes[floatPaneId] = {
        kind: "pane",
        id: floatPaneId,
        host: "float",
        tabs: [tab.id],
        activeTabId: tab.id,
        rect: { x: 40, y: 40, width: 400, height: 300 },
      };
    } else {
      dockTabIds.push(tab.id);
    }
  }

  nodes["pane1"] = {
    kind: "pane",
    id: "pane1",
    host: "dock",
    tabs: dockTabIds,
    ...(dockTabIds[0] !== undefined ? { activeTabId: dockTabIds[0] } : {}),
  };

  return JSON.stringify({
    bySession: {
      [sessionId]: {
        minted: Math.max(2, Object.keys(tabs).length + 2),
        layout: {
          nodes,
          tabs,
          rootId: "pane1",
          floats: floatIds,
          activePaneId: "pane1",
          expanded: options.expanded,
          mode: options.mode ?? "push",
        },
      },
    },
  });
}

interface SwitchHarnessOptions {
  initialSessionId?: string | undefined;
  initialPanelId?: string | null;
  geometry?: Partial<FrameGeometrySnapshot>;
  config?: Partial<SessionSwitchFastConfig>;
}

function createSwitchHarness(options: SwitchHarnessOptions = {}) {
  let currentSessionId = options.initialSessionId;
  let currentPanelId: string | null = options.initialPanelId ?? null;
  let mountedSessionId = options.initialSessionId;
  const liveExpanded = new Map<string, { expanded: boolean; fullscreen: boolean }>();
  const storageMap = new Map<string, string>();
  const geometry: FrameGeometrySnapshot = {
    viewportWidth: 1440,
    sidebarCollapsed: false,
    sidebarOccupied: true,
    darwin: false,
    windowsTitlebar: false,
    ...options.geometry,
  };

  const events: string[] = [];
  let switchingAttr = false;
  let reentrantNotifyOnLayoutWrite = true;

  let nextFrameId = 1;
  const pendingFrames = new Map<number, () => void>();
  let nextTimerId = 1;
  const pendingTimers = new Map<number, { fn: () => void; ms: number }>();

  const storage: StorageReader = {
    getItem: (key) => storageMap.get(key) ?? null,
  };

  let coordinator: SessionSwitchCoordinator;

  coordinator = new SessionSwitchCoordinator(
    {
      readNavigation: () => ({
        sessionId: currentSessionId,
        activePanelId: currentPanelId,
      }),
      predictRightbar: (sessionId) =>
        predictRightbarPresentation(
          sessionId,
          {
            mountedSessionId,
            isExpanded: () => liveExpanded.get(sessionId)?.expanded ?? false,
            isFullscreen: () => liveExpanded.get(sessionId)?.fullscreen ?? false,
          },
          storage,
          geometry,
        ),
      openRightbar: (track, fullscreen) => {
        events.push(`openRightbar(track=${String(track)},fullscreen=${String(fullscreen)})`);
        // Simulate stock `layout.panelInfo` firing synchronously on any layout store write.
        if (reentrantNotifyOnLayoutWrite) coordinator.handleNavigationChange();
      },
      closeRightbar: () => {
        events.push("closeRightbar()");
        if (reentrantNotifyOnLayoutWrite) coordinator.handleNavigationChange();
      },
      setSwitching: (active) => {
        switchingAttr = active;
        events.push(`switching=${String(active)}`);
      },
      scheduleFrame: (cb) => {
        const id = nextFrameId++;
        pendingFrames.set(id, cb);
        return () => {
          pendingFrames.delete(id);
        };
      },
      scheduleTimeout: (cb, ms) => {
        const id = nextTimerId++;
        pendingTimers.set(id, { fn: cb, ms });
        return () => {
          pendingTimers.delete(id);
        };
      },
    },
    {
      ...DEFAULT_SESSION_SWITCH_FAST_CONFIG,
      ...options.config,
    },
  );

  return {
    coordinator,
    events,
    storageMap,
    liveExpanded,
    get switchingAttr() {
      return switchingAttr;
    },
    get pendingFrameCount() {
      return pendingFrames.size;
    },
    get pendingTimerCount() {
      return pendingTimers.size;
    },
    setGeometry(patch: Partial<FrameGeometrySnapshot>) {
      Object.assign(geometry, patch);
    },
    setReentrant(enabled: boolean) {
      reentrantNotifyOnLayoutWrite = enabled;
    },
    persistRightbar(sessionId: string, spec: Parameters<typeof makePersistedRightbarPayload>[1]) {
      storageMap.set(
        `${SIDEBAR_RIGHT_STORAGE_PREFIX}${sessionId}`,
        makePersistedRightbarPayload(sessionId, spec),
      );
    },
    switchSession(nextSessionId: string | undefined) {
      currentSessionId = nextSessionId;
      mountedSessionId = currentPanelId === null ? nextSessionId : undefined;
      coordinator.handleNavigationChange();
    },
    switchPanel(nextPanelId: string | null) {
      currentPanelId = nextPanelId;
      mountedSessionId = nextPanelId === null ? currentSessionId : undefined;
      coordinator.handleNavigationChange();
    },
    emitGeometryOnlyTick() {
      coordinator.handleNavigationChange();
    },
    flushOneFrame() {
      const entries = [...pendingFrames.entries()];
      pendingFrames.clear();
      for (const [, fn] of entries) fn();
    },
    flushTimers() {
      const entries = [...pendingTimers.entries()];
      pendingTimers.clear();
      for (const [, { fn }] of entries) fn();
    },
  };
}

describe("SessionSwitchCoordinator end-to-end navigation behavior", () => {
  it("pre-aligns rightbar track and suppresses grid transitions across session switches without affecting manual toggles", () => {
    const h = createSwitchHarness({ initialSessionId: "sess-a" });
    h.persistRightbar("sess-b", { expanded: true, mode: "push" });
    h.persistRightbar("sess-c", { expanded: false, mode: "push" });

    // Manual toggle / geometry-only layout ticks in the same session must never suppress animations.
    h.emitGeometryOnlyTick();
    expect(h.events).toEqual([]);
    expect(h.switchingAttr).toBe(false);

    // Switching from session A (no rightbar) to cold session B (persisted open rightbar):
    // arms transition suppression and synchronously opens the rightbar track before React renders.
    h.switchSession("sess-b");
    expect(h.switchingAttr).toBe(true);
    expect(h.events).toEqual(["switching=true", "openRightbar(track=true,fullscreen=false)"]);

    // First rAF keeps suppression active while the browser paints the committed frame.
    h.flushOneFrame();
    expect(h.switchingAttr).toBe(true);

    // Second rAF releases suppression cleanly so future manual toggles animate normally.
    h.flushOneFrame();
    expect(h.switchingAttr).toBe(false);
    expect(h.pendingTimerCount).toBe(0);

    // Switching from session B (rightbar open) to session C (rightbar closed) closes synchronously.
    h.events.length = 0;
    h.switchSession("sess-c");
    expect(h.switchingAttr).toBe(true);
    expect(h.events).toEqual(["switching=true", "closeRightbar()"]);
    h.flushOneFrame();
    h.flushOneFrame();
    expect(h.switchingAttr).toBe(false);
  });

  it("respects fullscreen mode, narrow auto-fullscreen, and insufficient width canShow guards", () => {
    const h = createSwitchHarness({
      initialSessionId: "sess-a",
      geometry: { viewportWidth: 1440 },
    });
    h.persistRightbar("sess-fs", { expanded: true, mode: "fullscreen" });
    h.persistRightbar("sess-push", { expanded: true, mode: "push" });

    // Wide viewport + persisted fullscreen retains track and sets fullscreen=true.
    h.switchSession("sess-fs");
    expect(h.events).toEqual(["switching=true", "openRightbar(track=true,fullscreen=true)"]);
    h.flushOneFrame();
    h.flushOneFrame();

    // Narrow viewport (< 768px) promotes push rightbar to auto-fullscreen without a track.
    h.events.length = 0;
    h.setGeometry({ viewportWidth: 640 });
    h.switchSession("sess-push");
    expect(h.events).toEqual(["switching=true", "openRightbar(track=false,fullscreen=true)"]);
    h.flushOneFrame();
    h.flushOneFrame();

    // Width just above 768px where `viewport - collapsedSidebar(56) - centerMin(400) < rightbarMin(300)`
    // (755 - 56 - 400 = 299 < 300 -> impossible; check 768? 768-56-400=312 >= 300; check desktop wide 1024 with wide saved sidebar):
    // At 1024px with sidebar width 360px: 1024 - 360 - 400 = 264 < 300 -> normal rightbar cannot fit (`canShow=false`).
    h.events.length = 0;
    h.storageMap.set(LAYOUT_WIDTHS_STORAGE_KEY, JSON.stringify({ sidebar: 360, rightbar: 420 }));
    h.setGeometry({ viewportWidth: 1024, sidebarCollapsed: false });
    h.persistRightbar("sess-tight", { expanded: true, mode: "push" });
    h.switchSession("sess-tight");
    expect(h.events).toEqual(["switching=true", "closeRightbar()"]);
  });

  it("distinguishes cold transient dsh-content:// tabs from live in-memory retained sessions", () => {
    const h = createSwitchHarness({ initialSessionId: "sess-a" });
    // Session with only a transient content tab persisted on disk: cold restore collapses it.
    h.persistRightbar("sess-transient-cold", {
      expanded: true,
      mode: "push",
      tabs: [{ id: "tab1", kind: "preview", contentId: "dsh-content://preview/1" }],
    });
    // Session with transient + persistent tab: stays open on cold restore.
    h.persistRightbar("sess-mixed", {
      expanded: true,
      mode: "push",
      tabs: [
        { id: "tab1", kind: "preview", contentId: "dsh-content://preview/1" },
        { id: "tab2", kind: "files", contentId: "sidebar://files" },
      ],
    });
    // Session with only transient tab BUT still retained live in memory: stays open.
    h.persistRightbar("sess-transient-live", {
      expanded: true,
      mode: "push",
      tabs: [{ id: "tab1", kind: "preview", contentId: "dsh-content://preview/2" }],
    });
    h.liveExpanded.set("sess-transient-live", { expanded: true, fullscreen: false });

    h.switchSession("sess-transient-cold");
    expect(h.events).toEqual(["switching=true", "closeRightbar()"]);
    h.flushOneFrame();
    h.flushOneFrame();

    h.events.length = 0;
    h.switchSession("sess-mixed");
    expect(h.events).toEqual(["switching=true", "openRightbar(track=true,fullscreen=false)"]);
    h.flushOneFrame();
    h.flushOneFrame();

    h.events.length = 0;
    h.switchSession("sess-transient-live");
    expect(h.events).toEqual(["switching=true", "openRightbar(track=true,fullscreen=false)"]);
  });

  it("handles global panel transitions, rapid back-to-back switches, fallback timers, config toggles, and clean disposal", () => {
    const h = createSwitchHarness({ initialSessionId: "sess-open" });
    h.persistRightbar("sess-open", { expanded: true, mode: "push" });
    h.persistRightbar("sess-next", { expanded: true, mode: "push" });

    // Leaving Conversation for a global panel closes rightbar immediately with suppression.
    h.switchPanel("plugins");
    expect(h.events).toEqual(["switching=true", "closeRightbar()"]);

    // Switching between two global panels does not re-arm or emit redundant calls.
    h.events.length = 0;
    h.switchPanel("schedules");
    expect(h.events).toEqual([]);

    // Returning from global panel to Conversation restores the active session's rightbar.
    h.switchPanel(null);
    expect(h.events).toEqual(["openRightbar(track=true,fullscreen=false)"]);

    // Rapid switch during the first frame extends suppression without premature release.
    h.flushOneFrame();
    expect(h.switchingAttr).toBe(true);
    h.events.length = 0;
    h.switchSession("sess-next");
    expect(h.events).toEqual(["openRightbar(track=true,fullscreen=false)"]);
    expect(h.switchingAttr).toBe(true);
    h.flushOneFrame();
    expect(h.switchingAttr).toBe(true);

    // Fallback timeout releases suppression even if rAF is throttled in a background tab.
    h.flushTimers();
    expect(h.switchingAttr).toBe(false);
    expect(h.pendingFrameCount).toBe(0);

    // Disabling `suppressTrackAnimation` mid-switch releases DOM state immediately.
    h.events.length = 0;
    h.switchSession("sess-open");
    expect(h.switchingAttr).toBe(true);
    h.coordinator.updateConfig({ suppressTrackAnimation: false, prealignRightbar: false });
    expect(h.switchingAttr).toBe(false);

    // With both flags off, further switches neither touch layout nor mark DOM.
    h.events.length = 0;
    h.switchSession("sess-next");
    expect(h.events).toEqual([]);

    // Disposal clears any active suppression and pending timers.
    h.coordinator.updateConfig({ suppressTrackAnimation: true, prealignRightbar: true });
    h.switchSession("sess-open");
    expect(h.switchingAttr).toBe(true);
    h.coordinator.dispose();
    expect(h.switchingAttr).toBe(false);
    expect(h.pendingFrameCount).toBe(0);
    expect(h.pendingTimerCount).toBe(0);
  });
});

describe("Built plugin bundle & DSH manifest verification", () => {
  it("loads lib/index.js and lib/client.js cleanly through DSH ModuleLoader and wires subscriptions & CSS", async () => {
    const manifest = JSON.parse(readFileSync(join(pluginRoot, "package.json"), "utf8")) as {
      name: string;
      dsh: { bundle: { patch: string }; client: { platform: string; inject: string[] } };
    };
    expect(manifest.name).toBe("dsh-session-switch-fast");
    expect(manifest.dsh.client.platform).toBe("web");
    expect(manifest.dsh.client.inject).toEqual([
      "@deepseek-ai/dsh-client-ui-layout",
      "@deepseek-ai/dsh-client-ui-session",
      "@deepseek-ai/dsh-client-ui-sidebar-right",
    ]);

    const patchText = readFileSync(join(pluginRoot, "cordis.patch.yml"), "utf8");
    expect(patchText).toContain("name: dsh-session-switch-fast");
    expect(patchText).not.toContain("disabled: true");

    // Verify Host bundle exports `name`, `Config`, and `apply`.
    const hostPath = join(pluginRoot, "lib", "index.js");
    expect(existsSync(hostPath)).toBe(true);
    const hostMod = (await import(hostPath)) as {
      name: string;
      Config: unknown;
      apply: () => void;
    };
    expect(hostMod.name).toBe("session-switch-fast");
    expect(typeof hostMod.apply).toBe("function");
    expect(hostMod.Config).toBeDefined();

    // Verify Client bundle loads via `window.__ModuleLoader__.load`, registers CSS, and handles live switches.
    const clientBundlePath = join(pluginRoot, "lib", "client.js");
    expect(existsSync(clientBundlePath)).toBe(true);
    const clientCode = readFileSync(clientBundlePath, "utf8");

    let loadedSpec:
      | {
          id: string;
          factory: (req: (id: string) => unknown) => {
            inject: string[];
            apply: (ctx: unknown) => void;
          };
          meta?: () => { stylesheets?: Record<string, { text: () => string }> };
        }
      | undefined;

    const attrs = new Map<string, string>();
    const fakeDocument = {
      documentElement: {
        dataset: {} as Record<string, string>,
        setAttribute: (k: string, v: string) => {
          attrs.set(k, v);
        },
        removeAttribute: (k: string) => {
          attrs.delete(k);
        },
        hasAttribute: (k: string) => attrs.has(k),
      },
      body: null,
      querySelector: () => null,
    };

    const storageBacking = new Map<string, string>();
    storageBacking.set(
      `${SIDEBAR_RIGHT_STORAGE_PREFIX}s2`,
      makePersistedRightbarPayload("s2", { expanded: true, mode: "push" }),
    );

    const prevWindow = (globalThis as Record<string, unknown>).window;
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;

    try {
      (globalThis as Record<string, unknown>).document = fakeDocument;
      (globalThis as Record<string, unknown>).localStorage = {
        getItem: (k: string) => storageBacking.get(k) ?? null,
      };
      (globalThis as Record<string, unknown>).window = {
        innerWidth: 1440,
        addEventListener: () => {},
        removeEventListener: () => {},
        __ModuleLoader__: {
          load: (spec: typeof loadedSpec) => {
            loadedSpec = spec;
          },
        },
      };

      new Function(clientCode)();
      expect(loadedSpec).toBeDefined();
      expect(loadedSpec!.id).toBe("dsh-session-switch-fast");

      const sheets = loadedSpec!.meta?.().stylesheets;
      expect(sheets).toBeDefined();
      const cssText = Object.values(sheets!)[0]!.text();
      expect(cssText).toContain(`html[${SESSION_SWITCHING_ATTR}]`);
      expect(cssText).toContain("[data-rightbar-col]");
      expect(cssText).toContain("transition: none !important");

      const clientExports = loadedSpec!.factory(() => ({}));
      expect(clientExports.inject).toEqual(["layout", "uiSession", "sidebarRight"]);

      let sessionKey: string | undefined = "s1";
      let activePanelId: string | null = null;
      const sessionListeners = new Set<() => void>();
      const panelListeners = new Set<() => void>();
      const layoutCalls: string[] = [];
      const cleanups: (() => void)[] = [];

      const fakeCtx = {
        layout: {
          panelInfo: {
            getSnapshot: () => ({ activePanelId }),
            subscribe: (fn: () => void) => {
              panelListeners.add(fn);
              return () => {
                panelListeners.delete(fn);
              };
            },
          },
          openRightbar: (track: boolean, fullscreen: boolean) => {
            layoutCalls.push(`open:${String(track)}:${String(fullscreen)}`);
          },
          closeRightbar: () => {
            layoutCalls.push("close");
          },
        },
        uiSession: {
          adapter: {
            current: {
              getSnapshot: () => ({ key: sessionKey }),
              subscribe: (fn: () => void) => {
                sessionListeners.add(fn);
                return () => {
                  sessionListeners.delete(fn);
                };
              },
            },
          },
        },
        sidebarRight: {
          mounted: { getSnapshot: () => sessionKey },
          isExpanded: () => false,
          isFullscreen: () => false,
        },
        effect: (fn: () => (() => void) | undefined) => {
          const cleanup = fn();
          if (typeof cleanup === "function") cleanups.push(cleanup);
        },
      };

      clientExports.apply(fakeCtx);

      // Trigger switch s1 -> s2 (where s2 has persisted open rightbar).
      sessionKey = "s2";
      for (const fn of sessionListeners) fn();

      expect(attrs.has(SESSION_SWITCHING_ATTR)).toBe(true);
      expect(layoutCalls).toEqual(["open:true:false"]);

      // Unload cleanly removes DOM attribute and subscriptions.
      for (const dispose of cleanups) dispose();
      expect(attrs.has(SESSION_SWITCHING_ATTR)).toBe(false);
      expect(sessionListeners.size).toBe(0);
      expect(panelListeners.size).toBe(0);
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
    }
  });
});
