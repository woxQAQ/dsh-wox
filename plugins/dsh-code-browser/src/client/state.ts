/**
 * Reactive IDE store (`CodeBrowserStore`) driving both the L2 Explorer Pane
 * and the Main VS Code-like Read-Only IDE surface.
 *
 * Single source of truth for:
 * - Active workspace root & directory tree listings
 * - Open tabs (preview vs pinned), active tab, reload state
 * - Back/forward navigation history (`Alt+←` / `Alt+→`)
 * - Active document outline symbols & workspace symbol index
 * - Cursor position, jump-target flash range, LSP document highlights
 * - Collapsible bottom drawer (References / Symbols / LSP server status)
 * - Unified Quick Open palette (`Cmd/Ctrl+P`, `@`, `#`, `:`)
 */

import {
  basenameOfPath,
  dirnameOfPath,
  toRelativePath,
  type BrowserDocumentHighlight,
  type BrowserDocumentSymbol,
  type BrowserFileDocument,
  type BrowserLocation,
  type BrowserTreeEntry,
  type LspPosition,
  type LspRange,
  type LspServerStatusInfo,
} from "../shared.ts";
import { fetchDirectoryTree, fetchFileDocument, postLspAction, type FetchLike } from "./api.ts";

export type SidebarMode = "explorer" | "search";
export type DrawerTab = "references" | "lsp";
export type QuickPickerMode = "files" | "doc-symbols" | "ws-symbols" | "goto-line";
export type MarkdownViewMode = "preview" | "split" | "source";

export interface OpenEditorTab {
  readonly fileRequest: number;
  readonly symbolRequest?: number;
  readonly path: string;
  readonly name: string;
  readonly relativePath: string;
  readonly external: boolean;
  readonly pinned: boolean;
  readonly loading: boolean;
  readonly error?: string | undefined;
  readonly doc?: BrowserFileDocument | undefined;
  readonly symbols: readonly BrowserDocumentSymbol[];
  readonly symbolsSource: "lsp" | "fallback" | null;
  readonly symbolsLoading: boolean;
  readonly scrollTop: number;
  readonly cursor: LspPosition;
}

export interface NavigationEntry {
  readonly path: string;
  readonly line: number;
  readonly character: number;
}

export interface FileNavigation {
  redirect?(path: string, range: LspRange | undefined): boolean;
  scopedShortcuts?(): boolean;
  opened(tab: OpenEditorTab, previousPath?: string): void;
  savedView(path: string): Partial<Pick<OpenEditorTab, "pinned" | "cursor" | "scrollTop">>;
}

export interface DirectoryCacheEntry {
  readonly loading: boolean;
  readonly entries: readonly BrowserTreeEntry[];
  readonly truncated: boolean;
  readonly error?: string | undefined;
}

export interface CodeBrowserSnapshot {
  readonly root: string | null;
  readonly sharedTabs: boolean;
  readonly sidebarMode: SidebarMode;
  readonly treeFilter: string;
  readonly outlineOpen: boolean;
  readonly expandedDirs: ReadonlySet<string>;
  readonly dirCache: ReadonlyMap<string, DirectoryCacheEntry>;
  readonly tabs: readonly OpenEditorTab[];
  readonly activeTabPath: string | null;
  readonly navHistory: readonly NavigationEntry[];
  readonly navIndex: number;
  readonly wordWrap: boolean;
  readonly markdownViewMode: MarkdownViewMode;
  readonly jumpTarget: {
    readonly path: string;
    readonly range: LspRange;
    readonly token: number;
  } | null;
  readonly docHighlights: readonly BrowserDocumentHighlight[];
  readonly drawerOpen: boolean;
  readonly drawerTab: DrawerTab;
  readonly referencesQueryLabel: string;
  readonly references: readonly BrowserLocation[];
  readonly referencesLoading: boolean;
  readonly lspServers: readonly LspServerStatusInfo[];
  readonly lspStatusLoading: boolean;
  readonly pickerMode: QuickPickerMode | null;
  readonly toast: string | null;
}

const STORAGE_ROOT_KEY = "dsh-code-browser:last-root";
const STORAGE_WRAP_KEY = "dsh-code-browser:word-wrap";
const STORAGE_MD_VIEW_KEY = "dsh-code-browser:md-view-mode";

function readMarkdownViewMode(): MarkdownViewMode {
  const raw = readStorage(STORAGE_MD_VIEW_KEY);
  if (raw === "preview" || raw === "split" || raw === "source") return raw;
  return "preview";
}

function readStorage(key: string): string | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") localStorage.setItem(key, value);
  } catch {
    // Ignore restricted storage contexts.
  }
}

export class CodeBrowserStore {
  private readonly listeners = new Set<() => void>();
  private navigation: FileNavigation | undefined;
  private readonly doFetch: FetchLike | undefined;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private jumpToken = 1;
  private lastSourceJumpToken = 0;
  private highlightReqSeq = 0;
  private tabRequestSeq = 0;
  private locationReqSeq = 0;
  private rootGeneration = 0;
  private lspStatusTimer: ReturnType<typeof setTimeout> | null = null;

  private state: CodeBrowserSnapshot = {
    root: readStorage(STORAGE_ROOT_KEY),
    sharedTabs: false,
    sidebarMode: "explorer",
    treeFilter: "",
    outlineOpen: true,
    expandedDirs: new Set<string>(),
    dirCache: new Map<string, DirectoryCacheEntry>(),
    tabs: [],
    activeTabPath: null,
    navHistory: [],
    navIndex: -1,
    wordWrap: readStorage(STORAGE_WRAP_KEY) === "true",
    markdownViewMode: readMarkdownViewMode(),
    jumpTarget: null,
    docHighlights: [],
    drawerOpen: false,
    drawerTab: "references",
    referencesQueryLabel: "",
    references: [],
    referencesLoading: false,
    lspServers: [],
    lspStatusLoading: false,
    pickerMode: null,
    toast: null,
  };

  constructor(options?: { readonly doFetch?: FetchLike; readonly initialRoot?: string | null }) {
    this.doFetch = options?.doFetch;
    if (options?.initialRoot !== undefined) {
      this.state = { ...this.state, root: options.initialRoot };
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): CodeBrowserSnapshot => this.state;

  createPane(root: string): CodeBrowserStore {
    return new CodeBrowserStore({
      initialRoot: root,
      ...(this.doFetch && { doFetch: this.doFetch }),
    });
  }

  scopedShortcuts(): boolean {
    return this.navigation?.scopedShortcuts?.() ?? false;
  }

  cancelLocationNavigation(): void {
    this.locationReqSeq++;
    if (this.state.referencesLoading) this.setState((s) => ({ ...s, referencesLoading: false }));
  }

  setFileNavigation(navigation: FileNavigation | undefined): void {
    this.navigation = navigation;
    this.setState((s) => ({ ...s, sharedTabs: navigation !== undefined }));
  }

  private setState(updater: (prev: CodeBrowserSnapshot) => CodeBrowserSnapshot): void {
    const next = updater(this.state);
    if (next === this.state) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  showToast(message: string, durationMs: number = 2200): void {
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    this.setState((s) => ({ ...s, toast: message }));
    this.toastTimer = setTimeout(() => {
      this.toastTimer = null;
      this.setState((s) => (s.toast === message ? { ...s, toast: null } : s));
    }, durationMs);
  }

  setSidebarMode(mode: SidebarMode): void {
    this.setState((s) => (s.sidebarMode === mode ? s : { ...s, sidebarMode: mode }));
  }

  setTreeFilter(filter: string): void {
    this.setState((s) => (s.treeFilter === filter ? s : { ...s, treeFilter: filter }));
  }

  setOutlineOpen(open: boolean): void {
    this.setState((s) => (s.outlineOpen === open ? s : { ...s, outlineOpen: open }));
  }

  toggleWordWrap(): void {
    this.setState((s) => {
      const next = !s.wordWrap;
      writeStorage(STORAGE_WRAP_KEY, String(next));
      return { ...s, wordWrap: next };
    });
  }

  setMarkdownViewMode(mode: MarkdownViewMode): void {
    this.setState((s) => {
      if (s.markdownViewMode === mode) return s;
      writeStorage(STORAGE_MD_VIEW_KEY, mode);
      return { ...s, markdownViewMode: mode };
    });
  }

  toggleMarkdownPreview(): void {
    const next: MarkdownViewMode = this.state.markdownViewMode === "preview" ? "source" : "preview";
    this.setMarkdownViewMode(next);
  }

  openPicker(mode: QuickPickerMode): void {
    this.setState((s) => ({ ...s, pickerMode: mode }));
  }

  closePicker(): void {
    this.setState((s) => (s.pickerMode === null ? s : { ...s, pickerMode: null }));
  }

  openDrawer(tab: DrawerTab): void {
    this.setState((s) => ({ ...s, drawerOpen: true, drawerTab: tab }));
    if (tab === "lsp") {
      void this.refreshLspStatus();
    }
  }

  closeDrawer(): void {
    this.setState((s) => (s.drawerOpen ? { ...s, drawerOpen: false } : s));
  }

  toggleDrawer(tab: DrawerTab): void {
    this.setState((s) => {
      if (s.drawerOpen && s.drawerTab === tab) {
        return { ...s, drawerOpen: false };
      }
      return { ...s, drawerOpen: true, drawerTab: tab };
    });
    if (tab === "lsp") {
      void this.refreshLspStatus();
    }
  }

  /** Select a workspace root, resetting tree cache and loading its top-level entries & LSP status. */
  async setRoot(nextRoot: string, load = true): Promise<void> {
    const trimmed = nextRoot.trim().replace(/\/+$/, "") || "/";
    const changed = this.state.root !== trimmed;
    writeStorage(STORAGE_ROOT_KEY, trimmed);

    if (changed) {
      this.rootGeneration += 1;
      this.locationReqSeq += 1;
      this.highlightReqSeq += 1;
      this.setState((s) => ({
        ...s,
        root: trimmed,
        expandedDirs: new Set<string>([trimmed]),
        dirCache: new Map<string, DirectoryCacheEntry>(),
        tabs: [],
        activeTabPath: null,
        pickerMode: null,
        navHistory: [],
        navIndex: -1,
        jumpTarget: null,
        docHighlights: [],
        references: [],
        referencesQueryLabel: "",
        referencesLoading: false,
        lspServers: [],
      }));
    } else if (this.state.dirCache.has(trimmed)) {
      return;
    }

    if (load) await Promise.all([this.loadDirectory(trimmed), this.refreshLspStatus()]);
  }

  /** Seed the workspace root automatically if none is selected yet. */
  ensureDefaultRoot(candidateRoots: readonly string[]): void {
    const current = this.state.root;
    if (current !== null && current.length > 0) {
      if (!this.state.dirCache.has(current)) {
        void this.loadDirectory(current);
        void this.refreshLspStatus();
      }
      return;
    }
    const first = candidateRoots[0];
    if (first !== undefined && first.length > 0) {
      void this.setRoot(first);
    }
  }

  async refreshTree(): Promise<void> {
    const root = this.state.root;
    if (root === null) return;
    const expanded = new Set<string>([root, ...this.state.expandedDirs]);
    await Promise.all([...expanded].map((dir) => this.loadDirectory(dir, true)));
  }

  collapseAllDirs(): void {
    const root = this.state.root;
    this.setState((s) => ({
      ...s,
      expandedDirs: root !== null ? new Set<string>([root]) : new Set<string>(),
    }));
  }

  async toggleDirectory(dirPath: string): Promise<void> {
    const wasExpanded = this.state.expandedDirs.has(dirPath);
    this.setState((s) => {
      const next = new Set(s.expandedDirs);
      if (wasExpanded) next.delete(dirPath);
      else next.add(dirPath);
      return { ...s, expandedDirs: next };
    });
    if (!wasExpanded && !this.state.dirCache.has(dirPath)) {
      await this.loadDirectory(dirPath);
    }
  }

  async revealFileInTree(filePath: string): Promise<void> {
    const root = this.state.root;
    if (root === null) return;
    const rel = toRelativePath(root, filePath);
    if (rel.external || rel.relativePath.length === 0) return;

    const parts = rel.relativePath.split("/");
    parts.pop();
    const dirsToExpand: string[] = [root];
    let cursor = root;
    for (const part of parts) {
      cursor = cursor === "/" ? `/${part}` : `${cursor}/${part}`;
      dirsToExpand.push(cursor);
    }

    this.setState((s) => {
      const next = new Set(s.expandedDirs);
      for (const dir of dirsToExpand) next.add(dir);
      return { ...s, sidebarMode: "explorer", expandedDirs: next };
    });

    await Promise.all(
      dirsToExpand
        .filter((dir) => !this.state.dirCache.has(dir))
        .map((dir) => this.loadDirectory(dir)),
    );
  }

  async loadDirectory(dirPath: string, force: boolean = false): Promise<void> {
    const root = this.state.root;
    if (root === null) return;
    const existing = this.state.dirCache.get(dirPath);
    if (!force && existing !== undefined && (existing.loading || existing.error === undefined)) {
      return;
    }

    this.setState((s) => {
      const nextCache = new Map(s.dirCache);
      nextCache.set(dirPath, {
        loading: true,
        entries: existing?.entries ?? [],
        truncated: existing?.truncated ?? false,
      });
      return { ...s, dirCache: nextCache };
    });

    const gen = this.rootGeneration;
    try {
      const listing = await fetchDirectoryTree(root, dirPath, { showHidden: true }, this.doFetch);
      if (this.rootGeneration !== gen) return;
      const canonicalizedRoot = dirPath === root && listing.root !== root;
      if (canonicalizedRoot) {
        writeStorage(STORAGE_ROOT_KEY, listing.root);
      }
      this.setState((s) => {
        const nextCache = new Map(s.dirCache);
        if (canonicalizedRoot) {
          nextCache.delete(root);
        }
        nextCache.set(canonicalizedRoot ? listing.root : dirPath, {
          loading: false,
          entries: listing.entries,
          truncated: listing.truncated,
        });
        if (!canonicalizedRoot) {
          return { ...s, dirCache: nextCache };
        }
        const nextExpanded = new Set<string>();
        for (const dir of s.expandedDirs) {
          nextExpanded.add(dir === root ? listing.root : dir);
        }
        return {
          ...s,
          root: listing.root,
          expandedDirs: nextExpanded,
          dirCache: nextCache,
        };
      });
    } catch (error) {
      if (this.rootGeneration !== gen) return;
      const msg = error instanceof Error ? error.message : String(error);
      this.setState((s) => {
        const nextCache = new Map(s.dirCache);
        nextCache.set(dirPath, {
          loading: false,
          entries: existing?.entries ?? [],
          truncated: false,
          error: msg,
        });
        return { ...s, dirCache: nextCache };
      });
    }
  }

  /**
   * Open a file in the IDE tab bar, optionally pinning it and jumping to a
   * specific line/range (recording navigation history for Back/Forward).
   */
  async openFile(
    filePath: string,
    options?: {
      readonly pinned?: boolean;
      readonly line?: number;
      readonly character?: number;
      readonly range?: LspRange;
      readonly recordHistory?: boolean;
      readonly forceReload?: boolean;
      readonly fromWorkbench?: boolean;
    },
  ): Promise<void> {
    const root = this.state.root ?? dirnameOfPath(filePath);
    if (this.state.root === null && root.length > 0) {
      this.setState((s) => ({ ...s, root }));
    }

    const recordHistory = options?.recordHistory ?? true;
    const targetRange: LspRange | undefined =
      options?.range ??
      (options?.line !== undefined
        ? {
            start: {
              line: Math.max(0, options.line),
              character: Math.max(0, options.character ?? 0),
            },
            end: {
              line: Math.max(0, options.line),
              character: Math.max(0, (options.character ?? 0) + 1),
            },
          }
        : undefined);

    if (!options?.fromWorkbench && this.navigation?.redirect?.(filePath, targetRange)) return;
    const existing = this.state.tabs.find((tab) => tab.path === filePath);
    const restored = existing ? undefined : this.navigation?.savedView(filePath);
    const rel = toRelativePath(root, filePath);

    if (recordHistory) {
      this.pushHistoryEntry({
        path: filePath,
        line: targetRange?.start.line ?? existing?.cursor.line ?? 0,
        character: targetRange?.start.character ?? existing?.cursor.character ?? 0,
      });
    }

    const shouldLoad =
      options?.forceReload ||
      existing === undefined ||
      (existing.doc === undefined && !existing.loading);
    const nextToken = targetRange !== undefined ? this.jumpToken++ : null;
    // A closed, replaced or reloaded tab must never accept its predecessor’s response.
    const fileRequest = shouldLoad ? ++this.tabRequestSeq : existing.fileRequest;

    this.setState((s) => {
      let nextTabs: OpenEditorTab[];
      if (existing !== undefined) {
        nextTabs = s.tabs.map((tab) =>
          tab.path !== filePath
            ? tab
            : {
                ...tab,
                fileRequest,
                pinned: tab.pinned || (options?.pinned ?? false),
                loading: shouldLoad ? true : tab.loading,
                error: shouldLoad ? undefined : tab.error,
                cursor: targetRange !== undefined ? targetRange.start : tab.cursor,
              },
        );
      } else {
        const newTab: OpenEditorTab = {
          fileRequest,
          path: filePath,
          name: basenameOfPath(filePath),
          relativePath: rel.relativePath,
          external: rel.external,
          pinned: options?.pinned || restored?.pinned || false,
          loading: true,
          symbols: [],
          symbolsSource: null,
          symbolsLoading: true,
          scrollTop: restored?.scrollTop ?? 0,
          cursor: targetRange?.start ?? restored?.cursor ?? { line: 0, character: 0 },
        };
        // Replace an existing unpinned preview tab when opening another preview tab (VS Code behavior).
        const previewIdx = !newTab.pinned ? s.tabs.findIndex((t) => !t.pinned) : -1;
        if (previewIdx >= 0) {
          nextTabs = [...s.tabs];
          nextTabs[previewIdx] = newTab;
        } else {
          nextTabs = [...s.tabs, newTab];
        }
      }

      return {
        ...s,
        tabs: nextTabs,
        activeTabPath: filePath,
        docHighlights: [],
        jumpTarget:
          targetRange !== undefined && nextToken !== null
            ? { path: filePath, range: targetRange, token: nextToken }
            : s.jumpTarget,
      };
    });

    if (this.navigation && !options?.fromWorkbench) {
      const opened = this.state.tabs.find((tab) => tab.path === filePath);
      if (opened) this.navigation.opened(opened);
    }

    if (shouldLoad) {
      const isCurrent = () => this.state.tabs.some((tab) => tab.fileRequest === fileRequest);
      try {
        const doc = await fetchFileDocument(root, filePath, undefined, this.doFetch);
        if (!isCurrent()) return;
        this.setState((s) => {
          const canonical = doc.path !== filePath && s.tabs.some((t) => t.path === doc.path);
          const tabs = canonical ? s.tabs.filter((t) => t.path !== filePath) : s.tabs;
          const nextTabs = tabs.map((tab) => {
            if (tab.path !== (canonical ? doc.path : filePath)) return tab;
            const pinned = tab.pinned || (options?.pinned ?? false);
            if (tab.fileRequest > fileRequest) return { ...tab, pinned };
            return {
              ...tab,
              fileRequest,
              pinned,
              path: doc.path,
              name: doc.name,
              relativePath: doc.relativePath,
              external: doc.external,
              loading: false,
              error: undefined,
              doc,
            };
          });
          return {
            ...s,
            tabs: nextTabs,
            activeTabPath: s.activeTabPath === filePath ? doc.path : s.activeTabPath,
            navHistory:
              doc.path === filePath
                ? s.navHistory
                : s.navHistory.map((entry) =>
                    entry.path === filePath ? { ...entry, path: doc.path } : entry,
                  ),
            jumpTarget:
              s.jumpTarget?.path === filePath ? { ...s.jumpTarget, path: doc.path } : s.jumpTarget,
          };
        });
        if (doc.path !== filePath) {
          const resolved = this.state.tabs.find((tab) => tab.path === doc.path);
          if (resolved) this.navigation?.opened(resolved, filePath);
        }
        if (!isCurrent()) return;
        if (doc.kind === "text") {
          void this.loadDocumentSymbols(doc.path);
        } else {
          this.setState((s) => ({
            ...s,
            tabs: s.tabs.map((tab) =>
              tab.path !== doc.path ? tab : { ...tab, symbolsLoading: false, symbols: [] },
            ),
          }));
        }
      } catch (error) {
        if (!isCurrent()) return;
        const msg = error instanceof Error ? error.message : String(error);
        this.setState((s) => ({
          ...s,
          tabs: s.tabs.map((tab) =>
            tab.path !== filePath
              ? tab
              : {
                  ...tab,
                  loading: false,
                  symbolsLoading: false,
                  error: msg,
                },
          ),
        }));
      }
    } else if (
      existing !== undefined &&
      existing.symbols.length === 0 &&
      !existing.symbolsLoading &&
      existing.doc?.kind === "text"
    ) {
      void this.loadDocumentSymbols(existing.path);
    }
  }

  pinTab(filePath: string): void {
    this.setState((s) => ({
      ...s,
      tabs: s.tabs.map((tab) => (tab.path === filePath ? { ...tab, pinned: true } : tab)),
    }));
  }

  selectTab(filePath: string): void {
    if (this.state.activeTabPath === filePath) return;
    const target = this.state.tabs.find((t) => t.path === filePath);
    if (target === undefined) return;
    this.setState((s) => ({
      ...s,
      activeTabPath: filePath,
      docHighlights: [],
    }));
  }

  closeTab(filePath: string): void {
    this.setState((s) => {
      const idx = s.tabs.findIndex((t) => t.path === filePath);
      if (idx < 0) return s;
      const nextTabs = s.tabs.filter((t) => t.path !== filePath);
      let nextActive = s.activeTabPath;
      if (s.activeTabPath === filePath) {
        nextActive = nextTabs[Math.min(idx, nextTabs.length - 1)]?.path ?? null;
      }
      return {
        ...s,
        tabs: nextTabs,
        activeTabPath: nextActive,
        docHighlights: s.activeTabPath === filePath ? [] : s.docHighlights,
      };
    });
  }

  closeOtherTabs(keepPath: string): void {
    this.setState((s) => ({
      ...s,
      tabs: s.tabs.filter((t) => t.path === keepPath),
      activeTabPath: keepPath,
    }));
  }

  closeAllTabs(): void {
    this.setState((s) => ({
      ...s,
      tabs: [],
      activeTabPath: null,
      docHighlights: [],
      jumpTarget: null,
    }));
  }

  updateTabScroll(filePath: string, scrollTop: number): void {
    const tab = this.state.tabs.find((t) => t.path === filePath);
    if (tab === undefined || Math.abs(tab.scrollTop - scrollTop) < 1) return;
    this.setState((s) => ({
      ...s,
      tabs: s.tabs.map((t) => (t.path === filePath ? { ...t, scrollTop } : t)),
    }));
  }

  setCursor(filePath: string, position: LspPosition, requestHighlights: boolean = false): void {
    this.setState((s) => ({
      ...s,
      tabs: s.tabs.map((t) => (t.path === filePath ? { ...t, cursor: position } : t)),
    }));
    if (requestHighlights) {
      void this.refreshDocumentHighlights(filePath, position);
    }
  }

  // The Markdown preview may still need this target when its headings finish loading.
  // Consume it only for the source viewport, including across tab remounts.
  takeSourceJump(filePath: string): number | null {
    const { activeTabPath, jumpTarget } = this.state;
    if (
      activeTabPath !== filePath ||
      jumpTarget?.path !== filePath ||
      jumpTarget.token === this.lastSourceJumpToken
    )
      return null;
    this.lastSourceJumpToken = jumpTarget.token;
    return jumpTarget.range.start.line;
  }

  jumpToRange(filePath: string, range: LspRange): void {
    this.recordCurrentPositionInHistory();
    void this.openFile(filePath, { pinned: true, range, recordHistory: true });
  }

  canGoBack(): boolean {
    return this.state.navIndex > 0;
  }

  canGoForward(): boolean {
    return this.state.navIndex >= 0 && this.state.navIndex < this.state.navHistory.length - 1;
  }

  navigateBack(): void {
    if (!this.canGoBack()) return;
    const nextIdx = this.state.navIndex - 1;
    const entry = this.state.navHistory[nextIdx]!;
    this.setState((s) => ({ ...s, navIndex: nextIdx }));
    void this.openFile(entry.path, {
      line: entry.line,
      character: entry.character,
      recordHistory: false,
    });
  }

  navigateForward(): void {
    if (!this.canGoForward()) return;
    const nextIdx = this.state.navIndex + 1;
    const entry = this.state.navHistory[nextIdx]!;
    this.setState((s) => ({ ...s, navIndex: nextIdx }));
    void this.openFile(entry.path, {
      line: entry.line,
      character: entry.character,
      recordHistory: false,
    });
  }

  async loadDocumentSymbols(filePath: string): Promise<void> {
    const root = this.state.root;
    const tab = this.state.tabs.find((t) => t.path === filePath);
    if (root === null || !tab || tab.loading) return;
    const symbolRequest = ++this.tabRequestSeq;
    const isCurrent = () =>
      this.state.tabs.some(
        (t) => t.fileRequest === tab.fileRequest && t.symbolRequest === symbolRequest,
      );
    this.setState((s) => ({
      ...s,
      tabs: s.tabs.map((t) => (t === tab ? { ...t, symbolRequest, symbolsLoading: true } : t)),
    }));
    try {
      const res = await postLspAction(
        { action: "documentSymbols", root, path: filePath },
        undefined,
        this.doFetch,
      );
      if (!isCurrent() || res.action !== "documentSymbols") return;
      this.setState((s) => ({
        ...s,
        tabs: s.tabs.map((t) =>
          t.path === filePath
            ? {
                ...t,
                symbols: res.symbols,
                symbolsSource: res.source,
                symbolsLoading: false,
              }
            : t,
        ),
      }));
      this.scheduleLspStatusRefresh();
    } catch {
      if (!isCurrent()) return;
      this.setState((s) => ({
        ...s,
        tabs: s.tabs.map((t) => (t.path === filePath ? { ...t, symbolsLoading: false } : t)),
      }));
    }
  }

  async refreshDocumentHighlights(filePath: string, position: LspPosition): Promise<void> {
    const root = this.state.root;
    if (root === null) return;
    const seq = ++this.highlightReqSeq;
    try {
      const res = await postLspAction(
        {
          action: "documentHighlight",
          root,
          path: filePath,
          line: position.line,
          character: position.character,
        },
        undefined,
        this.doFetch,
      );
      if (seq !== this.highlightReqSeq || this.state.activeTabPath !== filePath) return;
      if (res.action === "documentHighlight") {
        this.setState((s) => ({ ...s, docHighlights: res.highlights }));
      }
    } catch {
      // Highlights are opportunistic; ignore failures silently.
    }
  }

  async runLocationNavigation(
    kind: "definition" | "typeDefinition" | "implementation" | "declaration" | "references",
    filePath: string,
    position: LspPosition,
    symbolLabel: string,
    notFoundMessage: string,
  ): Promise<void> {
    const root = this.state.root;
    if (root === null) return;

    const seq = ++this.locationReqSeq;
    if (kind === "references") {
      this.setState((s) => ({
        ...s,
        drawerOpen: true,
        drawerTab: "references",
        referencesQueryLabel: symbolLabel,
        references: [],
        referencesLoading: true,
      }));
    } else if (this.state.referencesLoading) {
      this.setState((s) => ({ ...s, referencesLoading: false }));
    }

    try {
      const res = await postLspAction(
        { action: kind, root, path: filePath, line: position.line, character: position.character },
        undefined,
        this.doFetch,
      );
      if (seq !== this.locationReqSeq || res.action !== kind) return;
      this.scheduleLspStatusRefresh();

      if (kind === "references") {
        this.setState((s) => ({
          ...s,
          references: res.locations,
          referencesLoading: false,
        }));
        if (res.locations.length === 0) {
          this.showToast(notFoundMessage);
        }
        return;
      }

      if (res.locations.length === 0) {
        this.showToast(notFoundMessage);
        return;
      }
      // Record jump origin so Back (Alt+← / Mouse Back) returns to the exact call-site line.
      this.pushHistoryEntry({ path: filePath, line: position.line, character: position.character });
      if (res.locations.length === 1) {
        const only = res.locations[0]!;
        await this.openFile(only.path, { pinned: true, range: only.range, recordHistory: true });
        return;
      }

      // Multiple definitions/implementations: jump to first and open the drawer with all targets.
      const first = res.locations[0]!;
      this.setState((s) => ({
        ...s,
        drawerOpen: true,
        drawerTab: "references",
        referencesQueryLabel: `${symbolLabel} (${kind})`,
        references: res.locations,
        referencesLoading: false,
      }));
      await this.openFile(first.path, { pinned: true, range: first.range, recordHistory: true });
    } catch {
      if (seq !== this.locationReqSeq) return;
      if (kind === "references") {
        this.setState((s) => ({ ...s, referencesLoading: false }));
      }
      this.showToast(notFoundMessage);
    }
  }

  async refreshLspStatus(): Promise<void> {
    const root = this.state.root;
    if (root === null) return;
    const gen = this.rootGeneration;
    this.setState((s) => ({ ...s, lspStatusLoading: true }));
    try {
      const res = await postLspAction({ action: "status", root }, undefined, this.doFetch);
      if (res.action === "status" && this.rootGeneration === gen) {
        this.setState((s) => ({ ...s, lspServers: res.servers, lspStatusLoading: false }));
      }
    } catch {
      if (this.rootGeneration === gen) {
        this.setState((s) => ({ ...s, lspStatusLoading: false }));
      }
    }
  }

  async restartLsp(serverId?: string, toastMessage?: string): Promise<void> {
    const root = this.state.root;
    if (root === null) return;
    const gen = this.rootGeneration;
    await postLspAction(
      { action: "restart", root, ...(serverId !== undefined ? { serverId } : {}) },
      undefined,
      this.doFetch,
    );
    if (gen !== this.rootGeneration) return;
    if (toastMessage !== undefined) this.showToast(toastMessage);
    await this.refreshLspStatus();
    if (gen !== this.rootGeneration) return;
    const active = this.state.activeTabPath;
    if (active !== null) {
      void this.loadDocumentSymbols(active);
    }
  }

  dispose(): void {
    this.rootGeneration++;
    this.locationReqSeq++;
    this.highlightReqSeq++;
    this.navigation = undefined;
    if (this.toastTimer !== null) clearTimeout(this.toastTimer);
    if (this.lspStatusTimer !== null) clearTimeout(this.lspStatusTimer);
    this.listeners.clear();
    this.closeAllTabs();
  }

  private scheduleLspStatusRefresh(): void {
    if (this.lspStatusTimer !== null) clearTimeout(this.lspStatusTimer);
    this.lspStatusTimer = setTimeout(() => {
      this.lspStatusTimer = null;
      void this.refreshLspStatus();
    }, 450);
  }

  private recordCurrentPositionInHistory(): void {
    const activePath = this.state.activeTabPath;
    if (activePath === null) return;
    const activeTab = this.state.tabs.find((t) => t.path === activePath);
    if (activeTab === undefined) return;
    this.pushHistoryEntry({
      path: activeTab.path,
      line: activeTab.cursor.line,
      character: activeTab.cursor.character,
    });
  }

  private pushHistoryEntry(entry: NavigationEntry): void {
    this.setState((s) => {
      const current = s.navHistory[s.navIndex];
      if (current !== undefined && current.path === entry.path && current.line === entry.line) {
        return s;
      }
      const trimmed = s.navHistory.slice(0, s.navIndex + 1);
      trimmed.push(entry);
      const capped = trimmed.length > 80 ? trimmed.slice(trimmed.length - 80) : trimmed;
      return {
        ...s,
        navHistory: capped,
        navIndex: capped.length - 1,
      };
    });
  }
}
