/**
 * Client-side state controllers for `dsh-fonts`:
 * - `UiFontController`: owns the durable `uiFontFamily` preference, mirrors it
 *   onto `document.body` (`--dsh-font-family-ui` + `data-dsh-fonts-active`), and
 *   cleanly retracts all DOM mutations on dispose.
 * - `SystemFontsStore`: lazy fetch-once cache over `GET api/fonts.system` with
 *   explicit refresh support and connection-reset invalidation.
 * - `FontSettingsViewStore`: unified snapshot aggregating `ctx.theme` (text/code/terminal
 *   sizes and families) and `UiFontController` (UI font family) for `useSyncExternalStore`.
 */

import type {
  FontFamilies,
  FontSizes,
  ThemeSnapshot,
} from "@deepseek-ai/dsh-client-ui-theme/client";
import type { ConfigForm } from "@deepseek-ai/dsh-client-ui-settings/client";
import {
  FONTS_ACTIVE_ATTRIBUTE,
  normalizeFontFamily,
  SYSTEM_FONTS_ROUTE,
  UI_FONT_FAMILY_FIELD,
  UI_FONT_FAMILY_VARIABLE,
  type FontsSettings,
  type SystemFontInfo,
  type SystemFontsResponse,
} from "../shared.ts";

export interface UiFontControllerOptions {
  readonly form: ConfigForm<FontsSettings>;
  readonly fallbackInitial?: string | undefined;
  readonly doc?: Document | undefined;
}

function readBootUiFontFamily(doc: Document | undefined): string {
  if (doc?.body === undefined) return "";
  return normalizeFontFamily(doc.body.style.getPropertyValue(UI_FONT_FAMILY_VARIABLE));
}

/**
 * Owns the live `uiFontFamily` preference and projects it onto `document.body`.
 * Mirrors `ThemeRuntime`'s pending-write guard so a Host echo of an earlier
 * write never reverts a newer local edit.
 */
export class UiFontController {
  private readonly form: ConfigForm<FontsSettings>;
  private readonly doc: Document | undefined;
  private uiFontFamily: string;
  private pendingWrites = 0;
  private lastAccepted: string;
  private failed = false;
  private readonly listeners = new Set<() => void>();
  private readonly unsubscribeForm: () => void;
  private disposed = false;

  constructor(options: UiFontControllerOptions) {
    this.form = options.form;
    this.doc = options.doc ?? (typeof document !== "undefined" ? document : undefined);
    const boot = readBootUiFontFamily(this.doc);
    this.uiFontFamily = boot !== "" ? boot : normalizeFontFamily(options.fallbackInitial ?? "");
    this.lastAccepted = this.uiFontFamily;
    this.applyToDom();
    this.unsubscribeForm = this.form.subscribe(() => {
      this.adopt();
    });
    this.adopt();
  }

  getSnapshot = (): string => this.uiFontFamily;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  get saveFailed(): boolean {
    return this.failed;
  }

  setUiFontFamily(value: string): void {
    if (this.disposed) return;
    const normalized = normalizeFontFamily(value);
    if (this.uiFontFamily === normalized && !this.failed) return;
    this.pendingWrites += 1;
    this.update(normalized, false);
    void this.save(normalized);
  }

  private async save(value: string): Promise<void> {
    let accepted = false;
    try {
      accepted = await this.form.set(UI_FONT_FAMILY_FIELD, value);
    } catch {
      // Transport failures have no recovery read. Use the last accepted value.
    }
    this.pendingWrites -= 1;
    if (this.disposed) return;
    // ConfigForm serializes writes and only publishes the latest settlement.
    if (accepted) this.lastAccepted = value;
    if (this.pendingWrites === 0) this.update(this.lastAccepted, !accepted);
  }

  private adopt(): void {
    const section = this.form.getSnapshot().value;
    if (section === undefined) return;
    this.lastAccepted = normalizeFontFamily(section.uiFontFamily);
    if (this.pendingWrites === 0) this.update(this.lastAccepted, false);
  }

  private update(value: string, failed: boolean): void {
    if (this.uiFontFamily === value && this.failed === failed) return;
    this.uiFontFamily = value;
    this.failed = failed;
    this.applyToDom();
    this.emit();
  }

  private applyToDom(): void {
    const body = this.doc?.body;
    if (!body) return;
    body.setAttribute(FONTS_ACTIVE_ATTRIBUTE, "");
    if (this.uiFontFamily === "") {
      body.style.removeProperty(UI_FONT_FAMILY_VARIABLE);
    } else {
      body.style.setProperty(UI_FONT_FAMILY_VARIABLE, this.uiFontFamily);
    }
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribeForm();
    this.listeners.clear();
    const body = this.doc?.body;
    if (body) {
      body.removeAttribute(FONTS_ACTIVE_ATTRIBUTE);
      body.style.removeProperty(UI_FONT_FAMILY_VARIABLE);
    }
  }
}

export interface SystemFontsState {
  readonly status: "idle" | "loading" | "ready" | "error";
  readonly fonts: readonly SystemFontInfo[];
  readonly source: SystemFontsResponse["source"] | undefined;
  readonly error: string | undefined;
}

const INITIAL_SYSTEM_FONTS_STATE: SystemFontsState = Object.freeze({
  status: "idle",
  fonts: Object.freeze([]),
  source: undefined,
  error: undefined,
});

function isValidSystemFontInfo(value: unknown): value is SystemFontInfo {
  if (typeof value !== "object" || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (typeof rec.family !== "string" || rec.family === "") return false;
  if (typeof rec.monospace !== "boolean") return false;
  if (!Array.isArray(rec.aliases) || !rec.aliases.every((a) => typeof a === "string")) return false;
  if (rec.localizedName !== undefined && typeof rec.localizedName !== "string") return false;
  return true;
}

function parseSystemFontsPayload(value: unknown): SystemFontsResponse | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const rec = value as Record<string, unknown>;
  if (!Array.isArray(rec.fonts)) return undefined;
  const source = rec.source;
  if (source !== "fontconfig" && source !== "appkit" && source !== "none") return undefined;
  const fonts = rec.fonts.filter(isValidSystemFontInfo);
  return {
    fonts,
    platform: typeof rec.platform === "string" ? rec.platform : "",
    source,
    cachedAt: typeof rec.cachedAt === "number" ? rec.cachedAt : Date.now(),
  };
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Lazy fetch-once cache for the Host's `GET api/fonts.system` endpoint.
 * Shares in-flight reads, supports manual `?refresh=1`, and aborts on dispose.
 */
export class SystemFontsStore {
  private state: SystemFontsState = INITIAL_SYSTEM_FONTS_STATE;
  private readonly listeners = new Set<() => void>();
  private readonly doFetch: FetchLike;
  private controller: AbortController | undefined;
  private disposed = false;

  constructor(doFetch: FetchLike = (input, init) => globalThis.fetch(input, init)) {
    this.doFetch = doFetch;
  }

  getSnapshot = (): SystemFontsState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  ensureLoaded(): void {
    if (this.disposed) return;
    if (this.state.status === "ready" || this.state.status === "loading") return;
    void this.load(false);
  }

  refresh(): void {
    if (this.disposed) return;
    void this.load(true);
  }

  reset(): void {
    this.controller?.abort();
    this.controller = undefined;
    if (this.state.status !== "idle" || this.state.fonts.length > 0) {
      this.setState(INITIAL_SYSTEM_FONTS_STATE);
    }
  }

  dispose(): void {
    this.disposed = true;
    this.controller?.abort();
    this.controller = undefined;
    this.listeners.clear();
  }

  private async load(forceRefresh: boolean): Promise<void> {
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;

    this.setState({
      ...this.state,
      status: "loading",
      error: undefined,
    });

    const url = forceRefresh ? `${SYSTEM_FONTS_ROUTE}?refresh=1` : SYSTEM_FONTS_ROUTE;
    try {
      const response = await this.doFetch(url, {
        method: "GET",
        headers: { accept: "application/json" },
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const raw = (await response.json()) as unknown;
      const payload = parseSystemFontsPayload(raw);
      if (!payload) {
        throw new Error("Malformed system fonts response");
      }
      if (controller.signal.aborted || this.disposed) return;
      this.setState({
        status: "ready",
        fonts: Object.freeze(payload.fonts),
        source: payload.source,
        error: undefined,
      });
    } catch (error) {
      if (controller.signal.aborted || this.disposed) return;
      const message = error instanceof Error ? error.message : String(error);
      this.setState({
        ...this.state,
        status: "error",
        error: message,
      });
    } finally {
      if (this.controller === controller) this.controller = undefined;
    }
  }

  private setState(next: SystemFontsState): void {
    this.state = Object.freeze(next);
    for (const listener of this.listeners) listener();
  }
}

export interface FontSettingsSnapshot {
  readonly fontSizes: FontSizes;
  readonly fontFamilies: FontFamilies;
  readonly uiFontFamily: string;
  readonly uiFontSaveFailed: boolean;
}

/**
 * Aggregated external store feeding `FontSettingsPanel` from both `ctx.theme`
 * and `UiFontController`.
 */
export class FontSettingsViewStore {
  private snapshot: FontSettingsSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(initialTheme: ThemeSnapshot, initialUiFont: string) {
    this.snapshot = Object.freeze({
      fontSizes: initialTheme.fontSizes,
      fontFamilies: initialTheme.fontFamilies,
      uiFontFamily: initialUiFont,
      uiFontSaveFailed: false,
    });
  }

  getSnapshot = (): FontSettingsSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  syncTheme(theme: ThemeSnapshot): void {
    if (
      this.snapshot.fontSizes === theme.fontSizes &&
      this.snapshot.fontFamilies === theme.fontFamilies
    ) {
      return;
    }
    this.snapshot = Object.freeze({
      ...this.snapshot,
      fontSizes: theme.fontSizes,
      fontFamilies: theme.fontFamilies,
    });
    this.emit();
  }

  syncUiFont(uiFontFamily: string, uiFontSaveFailed: boolean): void {
    if (
      this.snapshot.uiFontFamily === uiFontFamily &&
      this.snapshot.uiFontSaveFailed === uiFontSaveFailed
    ) {
      return;
    }
    this.snapshot = Object.freeze({
      ...this.snapshot,
      uiFontFamily,
      uiFontSaveFailed,
    });
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}
