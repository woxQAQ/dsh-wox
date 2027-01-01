/**
 * Pure shell contract shared between the Electron main process, menu/input
 * routing, and behavioral tests.
 */

export interface WindowBounds {
  readonly width: number;
  readonly height: number;
  readonly x?: number;
  readonly y?: number;
  readonly maximized?: boolean;
}

export interface DisplayWorkArea {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export const DEFAULT_WINDOW_BOUNDS: Readonly<{ width: number; height: number }> = {
  width: 1280,
  height: 840,
};

export const MIN_WINDOW_SIZE: Readonly<{ width: number; height: number }> = {
  width: 760,
  height: 520,
};

export const RETRY_IPC_CHANNEL = "dsh-shell:retry";
export const PREVIEW_IPC_CHANNEL = "dsh-shell:reserve-preview";

const ALLOWED_TARGET_PROTOCOLS = new Set(["http:", "https:"]);
const ALLOWED_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

/**
 * Validate the authenticated `dsh` Web UI URL passed through `DSH_SHELL_URL`.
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
 * Decide whether a link or navigation target should open in the user's default
 * browser instead of inside the shell window.
 */
export function resolveExternalUrl(
  rawUrl: string | undefined,
  baseOrigin: string | null,
  options: { readonly newWindow?: boolean } = {},
): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (!ALLOWED_EXTERNAL_PROTOCOLS.has(parsed.protocol)) {
    return null;
  }
  if (parsed.protocol === "mailto:") {
    return parsed.href;
  }
  if (options.newWindow) {
    return parsed.href;
  }
  if (baseOrigin !== null && parsed.origin !== baseOrigin) {
    return parsed.href;
  }
  return null;
}

/**
 * Map a DSH profile name to a filesystem-safe directory segment so concurrent
 * profiles do not contend for the same Chromium `userData` lock.
 */
export function resolveProfileStorageKey(profile: string | undefined): string {
  const trimmed = profile?.trim();
  if (!trimmed) return "web";
  const sanitized = trimmed.replace(/[^a-zA-Z0-9._-]+/gu, "_").replace(/^\.+/u, "");
  return sanitized.length > 0 ? sanitized : "web";
}

/**
 * Window title derived from the active DSH profile name.
 */
export function windowTitleForProfile(profile: string | undefined): string {
  const trimmed = profile?.trim();
  return trimmed && trimmed !== "web" ? `DeepSeek Harness (${trimmed})` : "DeepSeek Harness";
}

/**
 * Validate persisted window bounds against the currently attached displays so
 * windows never reopen off-screen after monitor layout changes.
 */
export function sanitizeWindowBounds(
  candidate: unknown,
  displays: readonly DisplayWorkArea[],
): WindowBounds {
  if (typeof candidate !== "object" || candidate === null) {
    return { ...DEFAULT_WINDOW_BOUNDS };
  }
  const record = candidate as Record<string, unknown>;
  const rawWidth =
    typeof record.width === "number" && Number.isFinite(record.width)
      ? Math.round(record.width)
      : DEFAULT_WINDOW_BOUNDS.width;
  const rawHeight =
    typeof record.height === "number" && Number.isFinite(record.height)
      ? Math.round(record.height)
      : DEFAULT_WINDOW_BOUNDS.height;

  const width = Math.max(MIN_WINDOW_SIZE.width, rawWidth);
  const height = Math.max(MIN_WINDOW_SIZE.height, rawHeight);
  const maximized = record.maximized === true;

  const rawX =
    typeof record.x === "number" && Number.isFinite(record.x) ? Math.round(record.x) : undefined;
  const rawY =
    typeof record.y === "number" && Number.isFinite(record.y) ? Math.round(record.y) : undefined;

  if (rawX === undefined || rawY === undefined || displays.length === 0) {
    return maximized ? { width, height, maximized } : { width, height };
  }

  // Keep saved coordinates only if a usable portion of the title/body intersects a display.
  const visible = displays.some((area) => {
    const overlapX = Math.min(rawX + width, area.x + area.width) - Math.max(rawX, area.x);
    const overlapY = Math.min(rawY + height, area.y + area.height) - Math.max(rawY, area.y);
    return overlapX >= 100 && overlapY >= 80;
  });

  if (!visible) {
    return maximized ? { width, height, maximized } : { width, height };
  }

  return maximized
    ? { width, height, x: rawX, y: rawY, maximized }
    : { width, height, x: rawX, y: rawY };
}

/**
 * CSS injected into the loaded DSH Web UI via `webContents.insertCSS`.
 *
 * - Keeps user-configured `--dsh-font-family-text` / `--dsh-font-family-code`
 *   overrides intact while fixing the default fallback stacks.
 * - Restores `monospace` ahead of CJK sans fallbacks so Linux fontconfig
 *   monospace fonts resolve cleanly without matching `ui-monospace` to sans.
 * - On Linux, puts `system-ui, sans-serif` ahead of `Segoe UI` (which can
 *   alias to unrelated fonts on fontconfig setups) and lets Chromium follow
 *   fontconfig antialiasing instead of forcing grayscale smoothing.
 */
export function buildPageOverrideCss(platform: NodeJS.Platform = process.platform): string {
  const rules = [
    ":root:root {",
    "  --dsh-font-family-code-default: 'SF Mono', 'JetBrains Mono', 'Fira Code', Consolas, 'Liberation Mono', Menlo, monospace, 'PingFang SC', 'Microsoft YaHei';",
    ...(platform === "linux"
      ? [
          "  --dsh-font-family-text-default: system-ui, -apple-system, BlinkMacSystemFont, sans-serif, 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', Helvetica, Arial;",
        ]
      : []),
    "}",
    ":where(code, pre, kbd, samp) {",
    "  font-family: var(--ds-font-family-code, monospace);",
    "}",
  ];

  if (platform === "linux") {
    rules.push("html, body {", "  -webkit-font-smoothing: auto;", "}");
  }

  return `${rules.join("\n")}\n`;
}

/**
 * Script evaluated in the DSH page to open or close the Settings dialog.
 * Bound to `Cmd/Ctrl + ,` and the native Settings menu item.
 */
export const TOGGLE_SETTINGS_SCRIPT = `
(() => {
  const now = Date.now();
  if (typeof window.__dshShellLastSettingsToggleAt === "number" && now - window.__dshShellLastSettingsToggleAt < 160) {
    return false;
  }
  window.__dshShellLastSettingsToggleAt = now;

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

  const otherModal = document.querySelector('[role="dialog"][aria-modal="true"]');
  if (otherModal) return false;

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

  const dialogTrigger = document.querySelector('button[aria-haspopup="dialog"]');
  if (dialogTrigger instanceof HTMLElement) {
    dialogTrigger.click();
    return true;
  }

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
})();
`.trim();

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Fallback page displayed when the viewer is invoked directly without `DSH_SHELL_URL`.
 */
export function buildMissingTargetHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<title>DeepSeek Harness</title>
<style>
  :root { color-scheme: light dark; }
  html, body {
    margin: 0; height: 100%;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
    background: Canvas; color: CanvasText;
    display: grid; place-items: center;
  }
  main { max-width: 520px; padding: 32px; line-height: 1.55; }
  h1 { margin: 0 0 10px; font-size: 18px; font-weight: 600; }
  p { margin: 0; font-size: 13.5px; opacity: 0.78; }
  code { font-family: monospace; font-size: 0.95em; }
</style>
</head>
<body>
  <main data-testid="missing-target-view">
    <h1>No DeepSeek Harness server URL</h1>
    <p>This viewer is managed by the <code>dsh-shell</code> plugin. Launch DeepSeek Harness via <code>dsh web</code> so the plugin supplies <code>DSH_SHELL_URL</code>.</p>
  </main>
</body>
</html>`;
}

/**
 * Recovery page shown when loading the target `dsh` Web UI fails.
 */
export function buildLoadErrorHtml(errorDescription: string): string {
  const safeReason = escapeHtml(errorDescription || "Unable to load DeepSeek Harness workspace.");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<title>DeepSeek Harness</title>
<style>
  :root { color-scheme: light dark; }
  html, body {
    margin: 0; height: 100%;
    font-family: system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
    background: Canvas; color: CanvasText;
    display: grid; place-items: center;
  }
  main { max-width: 520px; padding: 32px; line-height: 1.55; }
  h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; }
  p { margin: 0 0 18px; font-size: 13.5px; opacity: 0.78; word-break: break-word; }
  button {
    font: inherit; font-size: 13px; font-weight: 500;
    padding: 7px 14px; border-radius: 6px; cursor: pointer;
    border: 1px solid color-mix(in srgb, CanvasText 22%, transparent);
    background: color-mix(in srgb, CanvasText 8%, Canvas); color: CanvasText;
  }
  button:hover { background: color-mix(in srgb, CanvasText 14%, Canvas); }
</style>
</head>
<body>
  <main data-testid="load-error-view">
    <h1>Could not connect to DeepSeek Harness</h1>
    <p>${safeReason}</p>
    <button type="button" id="retry-btn">Retry</button>
  </main>
  <script>
    document.getElementById("retry-btn")?.addEventListener("click", () => {
      window.__dshShellStatus?.retry();
    });
  </script>
</body>
</html>`;
}
