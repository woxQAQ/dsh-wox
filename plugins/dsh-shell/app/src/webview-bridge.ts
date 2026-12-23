export type WebViewBridgeMessage = {
  type: "openExternal";
  url: string;
};

const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const ALLOWED_TARGET_PROTOCOLS = new Set(["http:", "https:"]);

/**
 * Validate the target `dsh` Web UI URL provided by the Host plugin over
 * `DSH_SHELL_URL`.
 */
export function parseShellTargetUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (!ALLOWED_TARGET_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }
  return parsed.href;
}

/**
 * Script evaluated in the page to open or close dsh's Settings panel.
 * Triggered by the native shell's `mod+,` keybinding and in-page fallback.
 */
export const TOGGLE_SETTINGS_SCRIPT =
  "window.__dshShellToggleSettings && window.__dshShellToggleSettings()";

/**
 * Injected into dsh web before page scripts run:
 * 1. Restores a system monospace fallback (`ui-monospace, monospace`) in
 *    `--dsh-font-family-code-default` before CJK sans fallbacks so Linux
 *    fontconfig monospace fonts work out of the box, while preserving any
 *    user-configured `--dsh-font-family-code` from dsh Settings.
 * 2. Disables `[data-animating]` transitions that cause WebKitGTK Wayland
 *    GPU tile artifacts during column reflows.
 * 3. Disables `text-autospace` because WebKit's autospace shaping misplaces
 *    glyph advances and overlaps CJK-adjacent digits (e.g. `6分55秒`, `共123个`)
 *    when a single font supplies both CJK and Latin glyphs.
 * 4. Routes external links (`target="_blank"`, cross-origin anchors, and
 *    `window.open`) to the host shell via `window.nsh.postMessage` so they
 *    open in the user's default browser without leaving the dsh workspace.
 * 5. Exposes `window.__dshShellToggleSettings()` and binds `Ctrl+,` / `Cmd+,`
 *    so Settings opens/closes smoothly on Linux and macOS web sessions.
 */
export const WEBVIEW_BOOTSTRAP_SCRIPT = `
(() => {
  if (window.__dshShellBridgeInstalled) return;
  window.__dshShellBridgeInstalled = true;

  const STYLE_ID = "dsh-shell-monospace-fallback";
  const STYLE_CSS = [
    ":root:root {",
    "  --dsh-font-family-code-default: 'SF Mono', 'JetBrains Mono', 'Fira Code', Consolas, 'Liberation Mono', Menlo, ui-monospace, monospace, 'PingFang SC', 'Microsoft YaHei';",
    "}",
    ":where(code, pre, kbd, samp) {",
    "  font-family: var(--ds-font-family-code, ui-monospace, monospace);",
    "}",
    "/* Avoid 300ms grid-template-columns reflow thrash that causes WebKitGTK Wayland GPU tile artifacts. */",
    "[data-animating] {",
    "  transition: none !important;",
    "}",
    "/* WebKit text-autospace misplaces advances and overlaps CJK-adjacent digits in unified CJK+Latin fonts. */",
    "html, body {",
    "  text-autospace: no-autospace !important;",
    "}",
  ].join("\\n");

  const ensureStyle = () => {
    const parent = document.head || document.documentElement;
    if (!parent) return;
    let el = document.getElementById(STYLE_ID);
    if (!el) {
      el = document.createElement("style");
      el.id = STYLE_ID;
      el.textContent = STYLE_CSS;
      parent.appendChild(el);
    } else if (document.head && el.parentNode !== document.head) {
      document.head.appendChild(el);
    }
  };

  ensureStyle();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", ensureStyle, { once: true });
  }

  const findFiberProp = (element, propName) => {
    if (!element) return undefined;
    const fiberKey = Object.keys(element).find(
      (k) => k.startsWith("__reactFiber$") || k.startsWith("__reactInternalInstance$"),
    );
    if (!fiberKey) return undefined;
    let fiber = element[fiberKey];
    let depth = 0;
    while (fiber && depth < 40) {
      const props = fiber.memoizedProps;
      if (props && typeof props[propName] === "function") {
        return props[propName];
      }
      fiber = fiber.return;
      depth += 1;
    }
    return undefined;
  };

  let lastSettingsToggleAt = 0;
  window.__dshShellToggleSettings = () => {
    const now = Date.now();
    if (now - lastSettingsToggleAt < 160) return false;
    lastSettingsToggleAt = now;

    // If Settings modal is already open, close it.
    const settingsModal = document.querySelector('[data-shortcut-modal="settings"]');
    if (settingsModal) {
      const onClose = findFiberProp(settingsModal, "onClose");
      if (onClose) {
        onClose();
        return true;
      }
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
      return true;
    }

    // Ignore when another modal owns focus.
    const otherModal = document.querySelector('[role="dialog"][aria-modal="true"]');
    if (otherModal) return false;

    // 1. Direct React prop hook on AccountMenu launcher or SettingsRoot trigger.
    const candidates = document.querySelectorAll(
      'button[aria-haspopup="menu"], button[aria-haspopup="dialog"]',
    );
    for (const el of candidates) {
      const openSettings = findFiberProp(el, "openSettings");
      if (openSettings) {
        openSettings();
        return true;
      }
    }

    // 2. Fallback: plain settings dialog trigger button (when AccountMenu is absent).
    const dialogTrigger = document.querySelector('button[aria-haspopup="dialog"]');
    if (dialogTrigger instanceof HTMLElement) {
      dialogTrigger.click();
      return true;
    }

    // 3. Fallback: dispatch dsh's web-mode shortcut (Cmd+Option+, on macOS).
    const isMac = /mac|darwin/i.test(navigator.platform || "");
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: ",",
        code: "Comma",
        ctrlKey: !isMac,
        metaKey: isMac,
        altKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    return true;
  };

  window.addEventListener(
    "keydown",
    (event) => {
      if (event.defaultPrevented || event.repeat || event.isComposing) return;
      const isMac = /mac|darwin/i.test(navigator.platform || "");
      const primary = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
      if (!primary || event.altKey || event.shiftKey) return;
      if (event.code !== "Comma" && event.key !== ",") return;

      if (window.__dshShellToggleSettings()) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );

  const postOpenExternal = (href) => {
    if (!window.nsh || typeof window.nsh.postMessage !== "function") return false;
    window.nsh.postMessage(JSON.stringify({ type: "openExternal", url: href }));
    return true;
  };

  const resolveExternalHref = (rawHref, targetAttr) => {
    if (!rawHref) return null;
    let parsed;
    try {
      parsed = new URL(rawHref, window.location.href);
    } catch {
      return null;
    }
    if (parsed.protocol === "mailto:") return parsed.href;
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;

    const isCrossOrigin = parsed.origin !== window.location.origin;
    const isBlankTarget =
      typeof targetAttr === "string" && targetAttr.toLowerCase() === "_blank";
    if (isCrossOrigin || isBlankTarget) {
      return parsed.href;
    }
    return null;
  };

  document.addEventListener(
    "click",
    (event) => {
      if (event.defaultPrevented) return;
      if (event.button !== 0 && event.button !== 1) return;
      const target = event.target;
      const anchor =
        target && typeof target.closest === "function"
          ? target.closest("a[href]")
          : null;
      if (!anchor) return;
      if (anchor.hasAttribute("download")) return;

      const rawHref = anchor.getAttribute("href");
      const targetAttr = anchor.getAttribute("target");
      const external = resolveExternalHref(rawHref, targetAttr);
      if (!external) return;

      if (postOpenExternal(external)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );

  const originalOpen =
    typeof window.open === "function" ? window.open.bind(window) : null;
  window.open = (url, target, features) => {
    if (typeof url === "string" || url instanceof URL) {
      const external = resolveExternalHref(String(url), "_blank");
      if (external && postOpenExternal(external)) {
        return null;
      }
    }
    return originalOpen ? originalOpen(url, target, features) : null;
  };
})();
`;

export function parseWebViewBridgeMessage(
  raw: string,
): WebViewBridgeMessage | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }

  if (typeof data !== "object" || data === null) return null;
  const candidate = data as { type?: unknown; url?: unknown };
  if (candidate.type !== "openExternal" || typeof candidate.url !== "string") {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate.url);
  } catch {
    return null;
  }

  if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }

  return { type: "openExternal", url: parsed.href };
}
