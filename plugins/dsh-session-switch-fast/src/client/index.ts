/**
 * Browser client entry for `dsh-session-switch-fast`.
 *
 * Subscribes to `ctx.uiSession.adapter.current` and `ctx.layout.panelInfo`
 * to synchronously pre-align the right-sidebar layout track and suppress
 * `AppFrame`'s 240ms grid reflow transition across session switches.
 */

import type { Context as ClientContext } from "@deepseek-ai/cordis";
import type { SyncedConfig } from "@deepseek-ai/dsh-client-config/types";
import type {} from "@deepseek-ai/dsh-client-ui-layout/client";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type {} from "@deepseek-ai/dsh-client-ui-sidebar-right/client";
import type { Config as SessionSwitchFastHostConfig } from "../index.ts";
import { DEFAULT_SESSION_SWITCH_FAST_CONFIG, type SessionSwitchFastConfig } from "../types.ts";
import {
  predictRightbarPresentation,
  type FrameGeometrySnapshot,
  type StorageReader,
} from "./rightbar-probe.ts";
import { SESSION_SWITCHING_ATTR } from "./styles.ts";
import { SessionSwitchCoordinator } from "./switch-guard.ts";

export { SessionSwitchCoordinator } from "./switch-guard.ts";
export { predictRightbarPresentation, readPersistedRightbarState } from "./rightbar-probe.ts";
export { SESSION_SWITCHING_ATTR, SESSION_SWITCH_FAST_CSS } from "./styles.ts";

export const inject = ["layout", "uiSession", "sidebarRight"];

function readConfig(config?: SyncedConfig<SessionSwitchFastHostConfig>): SessionSwitchFastConfig {
  return {
    suppressTrackAnimation:
      config?.suppressTrackAnimation?.get() ??
      DEFAULT_SESSION_SWITCH_FAST_CONFIG.suppressTrackAnimation,
    prealignRightbar:
      config?.prealignRightbar?.get() ?? DEFAULT_SESSION_SWITCH_FAST_CONFIG.prealignRightbar,
  };
}

function getStorage(): StorageReader | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function locateAppFrame(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  const rightbarCol = document.querySelector<HTMLElement>("[data-rightbar-col]");
  return rightbarCol?.parentElement ?? null;
}

function readGeometry(cachedViewportWidth: number): FrameGeometrySnapshot {
  if (typeof document === "undefined") {
    return {
      viewportWidth: cachedViewportWidth,
      sidebarCollapsed: false,
      sidebarOccupied: true,
      darwin: false,
      windowsTitlebar: false,
    };
  }

  const root = document.documentElement;
  const frame = locateAppFrame();
  const viewportWidth =
    cachedViewportWidth > 0
      ? cachedViewportWidth
      : typeof window !== "undefined"
        ? window.innerWidth
        : 0;

  return {
    viewportWidth,
    sidebarCollapsed: frame?.hasAttribute("data-sidebar-collapsed") ?? false,
    sidebarOccupied:
      frame !== null
        ? frame.querySelector(
            "[data-sidebar-rail], [data-sidebar-enhance], [data-sidebar-scrollport]",
          ) !== null || !frame.hasAttribute("data-sidebar-collapsed")
        : true,
    darwin: root.dataset.platform === "darwin",
    windowsTitlebar: root.hasAttribute("data-windows-titlebar"),
  };
}

export function apply(
  ctx: ClientContext,
  config?: SyncedConfig<SessionSwitchFastHostConfig>,
): void {
  let cachedViewportWidth = typeof window !== "undefined" ? window.innerWidth : 0;

  // Track the AppFrame width passively so session switches perform zero forced layout reads.
  ctx.effect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return () => {};

    let frameObserver: ResizeObserver | undefined;
    let observedFrame: HTMLElement | null = null;

    const attachFrameObserver = (): void => {
      const frame = locateAppFrame();
      if (frame === observedFrame) return;
      frameObserver?.disconnect();
      observedFrame = frame;
      if (frame === null || typeof ResizeObserver === "undefined") return;
      const width = frame.clientWidth;
      if (width > 0) cachedViewportWidth = width;
      frameObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (entry.contentRect.width > 0) cachedViewportWidth = entry.contentRect.width;
        }
      });
      frameObserver.observe(frame);
    };

    const onWindowResize = (): void => {
      cachedViewportWidth =
        observedFrame !== null && observedFrame.clientWidth > 0
          ? observedFrame.clientWidth
          : window.innerWidth;
    };

    attachFrameObserver();
    window.addEventListener("resize", onWindowResize, { passive: true });

    // Re-attach once the AppFrame mounts if this plugin ran before first commit.
    let mutationObserver: MutationObserver | undefined;
    if (
      observedFrame === null &&
      typeof MutationObserver !== "undefined" &&
      document.body !== null
    ) {
      mutationObserver = new MutationObserver(() => {
        attachFrameObserver();
        if (observedFrame !== null) {
          mutationObserver?.disconnect();
          mutationObserver = undefined;
        }
      });
      mutationObserver.observe(document.body, { childList: true, subtree: true });
    }

    return () => {
      window.removeEventListener("resize", onWindowResize);
      frameObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, "session-switch-fast: track viewport width");

  const coordinator = new SessionSwitchCoordinator(
    {
      readNavigation: () => ({
        sessionId: ctx.uiSession.adapter.current.getSnapshot().key,
        activePanelId: ctx.layout.panelInfo.getSnapshot().activePanelId,
      }),
      predictRightbar: (sessionId) =>
        predictRightbarPresentation(
          sessionId,
          {
            mountedSessionId: ctx.sidebarRight.mounted.getSnapshot(),
            isExpanded: () => ctx.sidebarRight.isExpanded(),
            isFullscreen: () => ctx.sidebarRight.isFullscreen(),
          },
          getStorage(),
          readGeometry(cachedViewportWidth),
        ),
      openRightbar: (track, fullscreen) => {
        ctx.layout.openRightbar(track, fullscreen);
      },
      closeRightbar: () => {
        ctx.layout.closeRightbar();
      },
      setSwitching: (active) => {
        if (typeof document === "undefined") return;
        if (active) {
          document.documentElement.setAttribute(SESSION_SWITCHING_ATTR, "");
        } else {
          document.documentElement.removeAttribute(SESSION_SWITCHING_ATTR);
        }
      },
      scheduleFrame: (callback) => {
        if (typeof requestAnimationFrame === "undefined") {
          const id = setTimeout(callback, 16);
          return () => {
            clearTimeout(id);
          };
        }
        const id = requestAnimationFrame(() => {
          callback();
        });
        return () => {
          cancelAnimationFrame(id);
        };
      },
      scheduleTimeout: (callback, ms) => {
        const id = setTimeout(callback, ms);
        return () => {
          clearTimeout(id);
        };
      },
    },
    readConfig(config),
  );

  ctx.effect(
    () => () => {
      coordinator.dispose();
    },
    "session-switch-fast: coordinator lifetime",
  );

  const syncConfig = (): void => {
    coordinator.updateConfig(readConfig(config));
  };
  const suppressRef = config?.suppressTrackAnimation;
  if (suppressRef !== undefined) {
    ctx.effect(
      () => suppressRef.subscribe(syncConfig),
      "session-switch-fast: watch suppressTrackAnimation",
    );
  }
  const prealignRef = config?.prealignRightbar;
  if (prealignRef !== undefined) {
    ctx.effect(
      () => prealignRef.subscribe(syncConfig),
      "session-switch-fast: watch prealignRightbar",
    );
  }

  ctx.effect(
    () =>
      ctx.uiSession.adapter.current.subscribe(() => {
        coordinator.handleNavigationChange();
      }),
    "session-switch-fast: watch current session",
  );
  ctx.effect(
    () =>
      ctx.layout.panelInfo.subscribe(() => {
        coordinator.handleNavigationChange();
      }),
    "session-switch-fast: watch main panel",
  );
}
