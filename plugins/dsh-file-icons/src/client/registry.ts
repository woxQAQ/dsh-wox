/**
 * Reactive file-type and folder-type icon registry backed by `@lobehub/assets-fileicon`.
 *
 * Custom rules registered through `ctx.fileIcons.register(...)` take precedence over
 * the built-in LobeHub mapping table, allowing other Client plugins to override or
 * extend icons with automatic Cordis cleanup.
 */

import type { LinkIconKind } from "@deepseek-ai/dsh-client-ui-primitives/client";
import { DEFAULT_FILE_ICONS_CONFIG } from "../types.ts";
import { resolveLobeAssetUrl, type ColorScheme } from "./catalog.ts";
import {
  basenameOf,
  classifyLobeFileIcon,
  classifyLobeLinkKind,
  extensionOf,
  resolveLobeFolderIcon,
  resolveLobeIconForKind,
} from "./lobe-map.ts";

/** Placeholder replaced with one React-instance id before inline SVG insertion. */
export const ICON_INSTANCE_ID_TOKEN = "__DSH_FILE_ICON_INSTANCE__";

export interface FileIconRule {
  /** Unique file-type identifier returned by `classifyFileType` (e.g. `'typst'`). */
  readonly id: string;
  /** Exact lowercase basenames (e.g. `['flake.lock']`). */
  readonly fileNames?: readonly string[];
  /** Lowercase basename prefixes (e.g. `['dockerfile.']`). */
  readonly prefixes?: readonly string[];
  /** Lowercase basename suffixes (e.g. `['.justfile']`). */
  readonly suffixes?: readonly string[];
  /** Lowercase extensions without leading dot (e.g. `['typ']`). */
  readonly extensions?: readonly string[];
  /** Link category returned by `classifyLinkPath` (defaults to `'code'`). */
  readonly linkKind?: LinkIconKind;
  /** Built-in `@lobehub/assets-fileicon` SVG stem (preferred for visual consistency). */
  readonly iconName?: string;
  /** Custom image/SVG URL rendered via `<img>`. */
  readonly src?: string;
  /** Custom inner SVG markup rendered inside a `20x20` `<svg>` viewport. */
  readonly artwork?: string;
}

export type ResolvedIconVisual =
  | { readonly kind: "asset"; readonly iconName: string; readonly url: string }
  | { readonly kind: "src"; readonly src: string }
  | { readonly kind: "artwork"; readonly artwork: string };

export interface FileIconsService {
  /** Register one custom file-type icon rule; returns a disposer. */
  register(rule: FileIconRule): () => void;
  /** Resolve the registered custom rule matching a file path or basename, if any. */
  matchPath(path: string): FileIconRule | undefined;
  /** Look up a registered custom rule by its resolved kind id. */
  getByKind(kind: string): FileIconRule | undefined;
  /** Snapshot of all currently registered custom rules in registration order. */
  list(): readonly FileIconRule[];
  /** Resolve a file path to its concrete icon visual (custom rule -> LobeHub table -> `file`). */
  resolveFileVisual(path: string): ResolvedIconVisual;
  /** Resolve an explicit `FileTypeIcon` kind to its concrete icon visual. */
  resolveKindVisual(kind: string): ResolvedIconVisual;
  /** Resolve a directory path/name and expansion state to its `@lobehub/assets-fileicon` URL. */
  resolveFolderUrl(pathOrName: string, expanded: boolean): string;
  /** Resolve a `@lobehub/assets-fileicon` stem to its theme-aware SVG URL. */
  resolveAssetUrl(iconName: string): string;
  /** Resolve the link icon category for a file path. */
  classifyLinkPath(path: string): LinkIconKind;
  /** Current active UI color scheme (`'light' | 'dark'`). */
  getColorScheme(): ColorScheme;
  /** Whether theme-aware `*_light.svg` variants are enabled. */
  isThemeAware(): boolean;
  /** Whether workspace file-tree semantic folder icons are enabled. */
  isFolderIconsEnabled(): boolean;
  /** Observe registry, theme, or config mutations. */
  subscribe(listener: () => void): () => void;
  /** Monotonic revision counter advanced on every mutation. */
  getVersion(): number;
}

interface CompiledIndex {
  readonly byId: ReadonlyMap<string, FileIconRule>;
  readonly byFileName: ReadonlyMap<string, FileIconRule>;
  readonly byPrefix: readonly (readonly [string, FileIconRule])[];
  readonly bySuffix: readonly (readonly [string, FileIconRule])[];
  readonly byExtension: ReadonlyMap<string, FileIconRule>;
  readonly rules: readonly FileIconRule[];
}

function normalizeRule(rule: FileIconRule): FileIconRule {
  const id = rule.id.trim().toLowerCase();
  if (id.length === 0) {
    throw new Error("dsh-file-icons: rule id must be non-empty");
  }
  if (
    (rule.iconName === undefined || rule.iconName.trim().length === 0) &&
    (rule.src === undefined || rule.src.trim().length === 0) &&
    (rule.artwork === undefined || rule.artwork.trim().length === 0)
  ) {
    throw new Error(`dsh-file-icons: rule "${id}" must specify one of iconName, src, or artwork`);
  }
  return {
    id,
    ...(rule.fileNames !== undefined
      ? { fileNames: rule.fileNames.map((s) => s.toLowerCase()) }
      : {}),
    ...(rule.prefixes !== undefined ? { prefixes: rule.prefixes.map((s) => s.toLowerCase()) } : {}),
    ...(rule.suffixes !== undefined ? { suffixes: rule.suffixes.map((s) => s.toLowerCase()) } : {}),
    ...(rule.extensions !== undefined
      ? { extensions: rule.extensions.map((s) => s.replace(/^\./, "").toLowerCase()) }
      : {}),
    linkKind: rule.linkKind ?? "code",
    ...(rule.iconName !== undefined ? { iconName: rule.iconName.trim().toLowerCase() } : {}),
    ...(rule.src !== undefined ? { src: rule.src.trim() } : {}),
    ...(rule.artwork !== undefined ? { artwork: rule.artwork } : {}),
  };
}

export class FileIconRegistry implements FileIconsService {
  private readonly entries: Array<{ readonly token: symbol; readonly rule: FileIconRule }> = [];
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private colorScheme: ColorScheme = "dark";
  private themeAware: boolean = DEFAULT_FILE_ICONS_CONFIG.themeAware;
  private folderIcons: boolean = DEFAULT_FILE_ICONS_CONFIG.folderIcons;
  private index: CompiledIndex = {
    byId: new Map(),
    byFileName: new Map(),
    byPrefix: [],
    bySuffix: [],
    byExtension: new Map(),
    rules: [],
  };

  register(rule: FileIconRule): () => void {
    const normalized = normalizeRule(rule);
    const token = Symbol(normalized.id);
    this.entries.push({ token, rule: normalized });
    this.rebuild();

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      const idx = this.entries.findIndex((entry) => entry.token === token);
      if (idx >= 0) {
        this.entries.splice(idx, 1);
        this.rebuild();
      }
    };
  }

  matchPath(path: string): FileIconRule | undefined {
    const lowerName = basenameOf(path).toLowerCase();
    if (lowerName.length === 0) return undefined;

    const exact = this.index.byFileName.get(lowerName);
    if (exact !== undefined) return exact;

    for (const [prefix, rule] of this.index.byPrefix) {
      if (lowerName.startsWith(prefix)) return rule;
    }
    for (const [suffix, rule] of this.index.bySuffix) {
      if (lowerName.endsWith(suffix)) return rule;
    }

    const ext = extensionOf(lowerName);
    if (ext.length === 0) return undefined;
    return this.index.byExtension.get(ext);
  }

  getByKind(kind: string): FileIconRule | undefined {
    return this.index.byId.get(kind.trim().toLowerCase());
  }

  list(): readonly FileIconRule[] {
    return this.index.rules;
  }

  resolveAssetUrl(iconName: string): string {
    return resolveLobeAssetUrl(iconName, this.colorScheme, this.themeAware);
  }

  resolveRuleVisual(rule: FileIconRule): ResolvedIconVisual {
    if (rule.iconName !== undefined) {
      return { kind: "asset", iconName: rule.iconName, url: this.resolveAssetUrl(rule.iconName) };
    }
    if (rule.src !== undefined) {
      return { kind: "src", src: rule.src };
    }
    return { kind: "artwork", artwork: rule.artwork ?? "" };
  }

  resolveFileVisual(path: string): ResolvedIconVisual {
    const custom = this.matchPath(path);
    if (custom !== undefined) return this.resolveRuleVisual(custom);
    const iconName = classifyLobeFileIcon(path);
    return { kind: "asset", iconName, url: this.resolveAssetUrl(iconName) };
  }

  resolveKindVisual(kind: string): ResolvedIconVisual {
    const custom = this.getByKind(kind);
    if (custom !== undefined) return this.resolveRuleVisual(custom);
    const iconName = resolveLobeIconForKind(kind);
    return { kind: "asset", iconName, url: this.resolveAssetUrl(iconName) };
  }

  resolveFolderUrl(pathOrName: string, expanded: boolean): string {
    const iconName = resolveLobeFolderIcon(pathOrName, expanded);
    return this.resolveAssetUrl(iconName);
  }

  classifyLinkPath(path: string): LinkIconKind {
    const custom = this.matchPath(path);
    if (custom !== undefined) return custom.linkKind ?? "code";
    return classifyLobeLinkKind(path);
  }

  getColorScheme(): ColorScheme {
    return this.colorScheme;
  }

  isThemeAware(): boolean {
    return this.themeAware;
  }

  isFolderIconsEnabled(): boolean {
    return this.folderIcons;
  }

  setColorScheme(next: ColorScheme): void {
    if (this.colorScheme === next) return;
    this.colorScheme = next;
    this.bump();
  }

  setThemeAware(next: boolean): void {
    if (this.themeAware === next) return;
    this.themeAware = next;
    this.bump();
  }

  setFolderIconsEnabled(next: boolean): void {
    if (this.folderIcons === next) return;
    this.folderIcons = next;
    this.bump();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;

  private bump(): void {
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
  }

  private rebuild(): void {
    const byId = new Map<string, FileIconRule>();
    const byFileName = new Map<string, FileIconRule>();
    const byPrefix: Array<readonly [string, FileIconRule]> = [];
    const bySuffix: Array<readonly [string, FileIconRule]> = [];
    const byExtension = new Map<string, FileIconRule>();
    const rules: FileIconRule[] = [];

    // Later registrations win on conflicts, matching Cordis override expectations.
    for (const { rule } of this.entries) {
      rules.push(rule);
      byId.set(rule.id, rule);
      for (const name of rule.fileNames ?? []) byFileName.set(name, rule);
      for (const ext of rule.extensions ?? []) byExtension.set(ext, rule);
    }
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const rule = this.entries[i]!.rule;
      for (const prefix of rule.prefixes ?? []) byPrefix.push([prefix, rule]);
      for (const suffix of rule.suffixes ?? []) bySuffix.push([suffix, rule]);
    }

    this.index = { byId, byFileName, byPrefix, bySuffix, byExtension, rules };
    this.bump();
  }
}
