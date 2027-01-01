/**
 * L2 Sidebar Panel (`sidebar.section.panel`, key `'code-browser'`).
 *
 * Mirrors VS Code's Primary Side Bar:
 * - Custom themed Workspace dropdown (live `useWorkspaces` + `dsh-file-picker` directory browser)
 * - Mode bar: Explorer | Search
 * - Explorer mode: File Tree (gitignored entries muted in gray, with `dsh-file-icons`)
 *   + collapsible Outline accordion showing symbols of the active file
 * - Search mode: workspace full-text ripgrep search grouped by file
 */

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  basenameOfPath,
  type BrowserDocumentSymbol,
  type BrowserTextSearchHit,
  type BrowserTreeEntry,
} from "../shared.ts";
import { fetchTextSearch } from "./api.ts";
import {
  BrowserFileIcon,
  BrowserFolderIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CollapseAllIcon,
  FolderSvgIcon,
  RefreshIcon,
  SearchIcon,
  SymbolKindBadge,
  TargetIcon,
  type FileIconsBridgeLike,
} from "./icons.tsx";
import type { CodeBrowserTranslate } from "./locales.ts";
import type { CodeBrowserStore, DirectoryCacheEntry } from "./state.ts";

export interface WorkspaceOption {
  readonly id: string;
  readonly title: string;
  readonly path: string;
}

export interface ExplorerPaneProps {
  readonly store: CodeBrowserStore;
  readonly workspaces: readonly WorkspaceOption[];
  readonly fileIcons?: FileIconsBridgeLike | undefined;
  readonly onPickDirectory?: ((initialPath?: string) => Promise<string | null>) | undefined;
  readonly t: CodeBrowserTranslate;
}

function compactDisplayPath(rawPath: string): string {
  const match = /^\/(?:home|Users)\/[^/]+(\/.*)?$/.exec(rawPath);
  if (match !== null) {
    return `~${match[1] ?? ""}`;
  }
  return rawPath;
}

interface WorkspaceDropdownProps {
  readonly root: string | null;
  readonly workspaces: readonly WorkspaceOption[];
  readonly t: CodeBrowserTranslate;
  readonly onSelectRoot: (path: string) => void;
  readonly onOpenFolder: () => void;
}

const WorkspaceDropdown = memo(function WorkspaceDropdown({
  root,
  workspaces,
  t,
  onSelectRoot,
  onOpenFolder,
}: WorkspaceDropdownProps): ReactNode {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [menuStyle, setMenuStyle] = useState<{
    left: number;
    top: number;
    minWidth: number;
  } | null>(null);

  const items = useMemo<readonly WorkspaceOption[]>(() => {
    const out: WorkspaceOption[] = [...workspaces];
    if (root !== null && !workspaces.some((ws) => ws.path === root)) {
      out.unshift({
        id: "__custom_active__",
        title: basenameOfPath(root),
        path: root,
      });
    }
    return out;
  }, [workspaces, root]);

  const activeItem = useMemo(
    () => (root === null ? null : (items.find((item) => item.path === root) ?? null)),
    [items, root],
  );

  useLayoutEffect(() => {
    if (!open || triggerRef.current === null) {
      setMenuStyle(null);
      return;
    }
    const rect = triggerRef.current.getBoundingClientRect();
    const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    const minWidth = Math.max(rect.width, 210);
    const estHeight = Math.min(320, (items.length + 1) * 40 + 24);
    const left = Math.max(8, Math.min(rect.left, vw - minWidth - 8));
    const belowTop = rect.bottom + 4;
    const top = belowTop + estHeight <= vh - 8 ? belowTop : Math.max(8, rect.top - estHeight - 4);
    setMenuStyle({ left: Math.round(left), top: Math.round(top), minWidth: Math.round(minWidth) });
  }, [open, items.length]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target === null) return;
      if (triggerRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onResize = () => {
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  const label =
    activeItem !== null
      ? activeItem.title || basenameOfPath(activeItem.path)
      : root !== null
        ? basenameOfPath(root)
        : t("workspace.none");

  const menuNode =
    open && menuStyle !== null ? (
      <div
        ref={menuRef}
        role="listbox"
        aria-label={t("workspace.select")}
        className="dcb-ws-menu"
        style={{ left: menuStyle.left, top: menuStyle.top, minWidth: menuStyle.minWidth }}
        onMouseDown={(e) => {
          e.stopPropagation();
        }}
      >
        <div className="dcb-ws-menu-list">
          {items.map((ws) => {
            const selected = ws.path === root;
            return (
              <button
                key={ws.id}
                type="button"
                role="option"
                aria-selected={selected}
                className={`dcb-ws-option${selected ? " selected" : ""}`}
                title={ws.path}
                onClick={() => {
                  setOpen(false);
                  onSelectRoot(ws.path);
                }}
              >
                <span className="dcb-ws-option-main">
                  <span className="dcb-ws-option-title">{ws.title || basenameOfPath(ws.path)}</span>
                  <span className="dcb-ws-option-path">{compactDisplayPath(ws.path)}</span>
                </span>
                <span className="dcb-ws-option-check" aria-hidden="true">
                  {selected ? <CheckIcon size={13} /> : null}
                </span>
              </button>
            );
          })}
        </div>
        <div className="dcb-ws-menu-sep" role="separator" />
        <button
          type="button"
          className="dcb-ws-option dcb-ws-option-action"
          onClick={() => {
            setOpen(false);
            onOpenFolder();
          }}
        >
          <FolderSvgIcon expanded size={14} className="dcb-ws-action-icon" />
          <span className="dcb-ws-option-title">{t("workspace.custom")}</span>
        </button>
      </div>
    ) : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`dcb-ws-trigger${open ? " open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={t("workspace.select")}
        title={root ?? t("workspace.none")}
        onClick={() => {
          setOpen((v) => !v);
        }}
      >
        <FolderSvgIcon expanded={open} size={14} className="dcb-ws-trigger-icon" />
        <span className="dcb-ws-trigger-label">{label}</span>
        <ChevronDownIcon size={13} className="dcb-ws-trigger-chevron" />
      </button>
      {menuNode !== null && typeof document !== "undefined" && document.body !== null
        ? createPortal(menuNode, document.body)
        : menuNode}
    </>
  );
});

interface TreeLevelProps {
  readonly dirPath: string;
  readonly depth: number;
  readonly ancestorIgnored: boolean;
  readonly filterLower: string;
  readonly expandedDirs: ReadonlySet<string>;
  readonly dirCache: ReadonlyMap<string, DirectoryCacheEntry>;
  readonly activeTabPath: string | null;
  readonly fileIcons?: FileIconsBridgeLike | undefined;
  readonly t: CodeBrowserTranslate;
  readonly onToggleDir: (path: string) => void;
  readonly onOpenFile: (path: string, pinned: boolean) => void;
}

const TreeLevel = memo(function TreeLevel({
  dirPath,
  depth,
  ancestorIgnored,
  filterLower,
  expandedDirs,
  dirCache,
  activeTabPath,
  fileIcons,
  t,
  onToggleDir,
  onOpenFile,
}: TreeLevelProps): ReactNode {
  const entry = dirCache.get(dirPath);
  if (entry === undefined || (entry.loading && entry.entries.length === 0)) {
    return (
      <div className="dcb-tree-note" style={{ paddingLeft: depth * 14 + 22 }}>
        {t("tree.loading")}
      </div>
    );
  }
  if (entry.error !== undefined) {
    return (
      <div className="dcb-tree-note dcb-tree-error" style={{ paddingLeft: depth * 14 + 22 }}>
        {entry.error}
      </div>
    );
  }

  const visibleEntries =
    filterLower.length === 0
      ? entry.entries
      : entry.entries.filter(
          (item) =>
            item.kind === "directory" ||
            item.name.toLowerCase().includes(filterLower) ||
            item.relativePath.toLowerCase().includes(filterLower),
        );

  if (visibleEntries.length === 0) {
    return (
      <div className="dcb-tree-note" style={{ paddingLeft: depth * 14 + 22 }}>
        {t("tree.empty")}
      </div>
    );
  }

  return (
    <>
      {visibleEntries.map((item: BrowserTreeEntry) => {
        const isDir = item.kind === "directory";
        const isExpanded = isDir && expandedDirs.has(item.path);
        const isActive = !isDir && item.path === activeTabPath;
        const isIgnored = ancestorIgnored || item.ignored;

        return (
          <div key={item.path} className="dcb-tree-node">
            <button
              type="button"
              className={`dcb-tree-row${isActive ? " active" : ""}${isIgnored ? " dcb-tree-ignored" : ""}`}
              style={{ paddingLeft: depth * 14 + 8 }}
              title={item.relativePath}
              data-tree-path={item.path}
              aria-expanded={isDir ? isExpanded : undefined}
              onClick={() => {
                if (isDir) onToggleDir(item.path);
                else onOpenFile(item.path, false);
              }}
              onDoubleClick={() => {
                if (!isDir) onOpenFile(item.path, true);
              }}
            >
              <span className="dcb-tree-chevron" aria-hidden="true">
                {isDir ? (
                  isExpanded ? (
                    <ChevronDownIcon size={12} />
                  ) : (
                    <ChevronRightIcon size={12} />
                  )
                ) : null}
              </span>
              <span className="dcb-tree-icon" aria-hidden="true">
                {isDir ? (
                  <BrowserFolderIcon
                    name={item.name}
                    expanded={isExpanded}
                    size={15}
                    fileIcons={fileIcons}
                  />
                ) : (
                  <BrowserFileIcon path={item.path} size={15} />
                )}
              </span>
              <span className="dcb-tree-label">{item.name}</span>
            </button>
            {isDir && isExpanded && (
              <TreeLevel
                dirPath={item.path}
                depth={depth + 1}
                ancestorIgnored={isIgnored}
                filterLower={filterLower}
                expandedDirs={expandedDirs}
                dirCache={dirCache}
                activeTabPath={activeTabPath}
                fileIcons={fileIcons}
                t={t}
                onToggleDir={onToggleDir}
                onOpenFile={onOpenFile}
              />
            )}
          </div>
        );
      })}
      {entry.truncated && (
        <div className="dcb-tree-note" style={{ paddingLeft: depth * 14 + 22 }}>
          {t("tree.truncated")}
        </div>
      )}
    </>
  );
});

interface OutlineNodeProps {
  readonly symbols: readonly BrowserDocumentSymbol[];
  readonly depth: number;
  readonly cursorLine: number;
  readonly onSelect: (sym: BrowserDocumentSymbol) => void;
}

const OutlineNodes = memo(function OutlineNodes({
  symbols,
  depth,
  cursorLine,
  onSelect,
}: OutlineNodeProps): ReactNode {
  return (
    <>
      {symbols.map((sym, idx) => {
        const isEnclosing = cursorLine >= sym.range.start.line && cursorLine <= sym.range.end.line;
        return (
          <div key={`${sym.name}:${sym.selectionRange.start.line}:${idx}`}>
            <button
              type="button"
              className={`dcb-outline-row${isEnclosing ? " active" : ""}`}
              style={{ paddingLeft: depth * 12 + 10 }}
              title={sym.detail ? `${sym.name} — ${sym.detail}` : sym.name}
              onClick={() => {
                onSelect(sym);
              }}
            >
              <SymbolKindBadge kind={sym.kind} />
              <span className="dcb-outline-name">{sym.name}</span>
              <span className="dcb-outline-line">{sym.selectionRange.start.line + 1}</span>
            </button>
            {sym.children.length > 0 && (
              <OutlineNodes
                symbols={sym.children}
                depth={depth + 1}
                cursorLine={cursorLine}
                onSelect={onSelect}
              />
            )}
          </div>
        );
      })}
    </>
  );
});

export const ExplorerPane = memo(function ExplorerPane({
  store,
  workspaces,
  fileIcons,
  onPickDirectory,
  t,
}: ExplorerPaneProps): ReactNode {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const [customOpen, setCustomOpen] = useState(false);
  const [customPath, setCustomPath] = useState("");

  // Search tab state
  const [searchQuery, setSearchQuery] = useState("");
  const [searchCase, setSearchCase] = useState(false);
  const [searchRegex, setSearchRegex] = useState(false);
  const [searchHits, setSearchHits] = useState<{
    root: string;
    hits: readonly BrowserTextSearchHit[];
  } | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);

  // Seed default workspace root automatically when workspaces arrive.
  useEffect(() => {
    if (workspaces.length > 0) {
      store.ensureDefaultRoot(workspaces.map((w) => w.path));
    }
  }, [store, workspaces, snap.root]);

  // Debounced full-text workspace search.
  useEffect(() => {
    if (snap.sidebarMode !== "search" || snap.root === null) return;
    const trimmed = searchQuery.trim();
    if (trimmed.length === 0) {
      setSearchHits(null);
      setSearchLoading(false);
      return;
    }
    const controller = new AbortController();
    setSearchLoading(true);
    const timer = setTimeout(() => {
      void fetchTextSearch(snap.root!, trimmed, {
        caseSensitive: searchCase,
        regex: searchRegex,
        signal: controller.signal,
      })
        .then((res) => {
          if (controller.signal.aborted) return;
          setSearchHits({ root: snap.root!, hits: res.hits });
          setSearchLoading(false);
        })
        .catch(() => {
          if (!controller.signal.aborted) setSearchLoading(false);
        });
    }, 200);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [snap.sidebarMode, snap.root, searchQuery, searchCase, searchRegex]);

  const activeTab = useMemo(
    () => snap.tabs.find((tab) => tab.path === snap.activeTabPath) ?? null,
    [snap.tabs, snap.activeTabPath],
  );

  const groupedSearchHits = useMemo(() => {
    const map = new Map<
      string,
      { path: string; relativePath: string; hits: BrowserTextSearchHit[] }
    >();
    if (!searchHits || searchHits.root !== snap.root) return [];
    for (const hit of searchHits.hits) {
      let group = map.get(hit.path);
      if (group === undefined) {
        group = { path: hit.path, relativePath: hit.relativePath, hits: [] };
        map.set(hit.path, group);
      }
      group.hits.push(hit);
    }
    return [...map.values()];
  }, [searchHits, snap.root]);

  const handleToggleDir = useCallback(
    (dirPath: string) => {
      void store.toggleDirectory(dirPath);
    },
    [store],
  );

  const handleOpenFile = useCallback(
    (filePath: string, pinned: boolean) => {
      void store.openFile(filePath, { pinned });
    },
    [store],
  );

  const handleSelectOutline = useCallback(
    (sym: BrowserDocumentSymbol) => {
      if (activeTab === null) return;
      store.jumpToRange(activeTab.path, sym.selectionRange);
    },
    [store, activeTab],
  );

  const handleOpenFolder = useCallback(() => {
    if (onPickDirectory !== undefined) {
      void onPickDirectory(snap.root ?? undefined).then((picked) => {
        if (typeof picked === "string" && picked.trim().length > 0) {
          setCustomOpen(false);
          void store.setRoot(picked);
        }
      });
      return;
    }
    setCustomPath(snap.root ?? "");
    setCustomOpen(true);
  }, [onPickDirectory, snap.root, store]);

  const filterLower = snap.treeFilter.trim().toLowerCase();

  return (
    <div className="dcb-sidebar" data-code-browser-sidebar="">
      {/* Workspace dropdown row */}
      <div className="dcb-ws-picker">
        {snap.sharedTabs && snap.root ? (
          <span className="dcb-ws-trigger-label" title={snap.root}>
            {compactDisplayPath(snap.root)}
          </span>
        ) : (
          <WorkspaceDropdown
            root={snap.root}
            workspaces={workspaces}
            t={t}
            onSelectRoot={(nextPath) => {
              setCustomOpen(false);
              void store.setRoot(nextPath);
            }}
            onOpenFolder={handleOpenFolder}
          />
        )}

        {!snap.sharedTabs && customOpen && (
          <form
            className="dcb-ws-custom-form"
            onSubmit={(e) => {
              e.preventDefault();
              const next = customPath.trim();
              if (next.length > 0) {
                setCustomOpen(false);
                void store.setRoot(next);
              }
            }}
          >
            <input
              type="text"
              className="dcb-input"
              value={customPath}
              placeholder={t("workspace.customPlaceholder")}
              autoFocus
              onChange={(e) => {
                setCustomPath(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") setCustomOpen(false);
              }}
            />
          </form>
        )}
      </div>

      {/* Mode switcher: Explorer | Search */}
      <div className="dcb-mode-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={snap.sidebarMode === "explorer"}
          className={`dcb-mode-tab${snap.sidebarMode === "explorer" ? " active" : ""}`}
          onClick={() => {
            store.setSidebarMode("explorer");
          }}
        >
          {t("mode.explorer")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={snap.sidebarMode === "search"}
          className={`dcb-mode-tab${snap.sidebarMode === "search" ? " active" : ""}`}
          onClick={() => {
            store.setSidebarMode("search");
          }}
        >
          <SearchIcon size={12} />
          <span>{t("mode.search")}</span>
        </button>
      </div>

      {/* Mode 1: Explorer (File Tree + Collapsible Outline) */}
      {snap.sidebarMode === "explorer" && (
        <div className="dcb-explorer-split">
          <div className="dcb-tree-toolbar">
            <input
              type="text"
              className="dcb-input dcb-filter-input"
              value={snap.treeFilter}
              placeholder={t("tree.filterPlaceholder")}
              onChange={(e) => {
                store.setTreeFilter(e.target.value);
              }}
            />
            <button
              type="button"
              className="dcb-mini-btn"
              title={t("tree.revealActive")}
              disabled={activeTab === null || activeTab.external}
              onClick={() => {
                if (activeTab !== null) void store.revealFileInTree(activeTab.path);
              }}
            >
              <TargetIcon size={13} />
            </button>
            <button
              type="button"
              className="dcb-mini-btn"
              title={t("tree.collapseAll")}
              onClick={() => {
                store.collapseAllDirs();
              }}
            >
              <CollapseAllIcon size={13} />
            </button>
            <button
              type="button"
              className="dcb-mini-btn"
              title={t("tree.refresh")}
              onClick={() => {
                void store.refreshTree();
              }}
            >
              <RefreshIcon size={13} />
            </button>
          </div>

          <div className="dcb-tree-scroll">
            {snap.root === null ? (
              <div className="dcb-sidebar-empty">{t("workspace.emptyHint")}</div>
            ) : (
              <TreeLevel
                dirPath={snap.root}
                depth={0}
                ancestorIgnored={false}
                filterLower={filterLower}
                expandedDirs={snap.expandedDirs}
                dirCache={snap.dirCache}
                activeTabPath={snap.activeTabPath}
                fileIcons={fileIcons}
                t={t}
                onToggleDir={handleToggleDir}
                onOpenFile={handleOpenFile}
              />
            )}
          </div>

          {/* Collapsible VS Code Outline section */}
          <div className={`dcb-outline-section${snap.outlineOpen ? " open" : ""}`}>
            <button
              type="button"
              className="dcb-section-bar"
              aria-expanded={snap.outlineOpen}
              onClick={() => {
                store.setOutlineOpen(!snap.outlineOpen);
              }}
            >
              <span className="dcb-section-bar-left">
                {snap.outlineOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                <span>{t("outline.title")}</span>
              </span>
            </button>

            {snap.outlineOpen && (
              <div className="dcb-outline-body">
                {activeTab === null ? (
                  <div className="dcb-tree-note">{t("outline.empty")}</div>
                ) : activeTab.symbolsLoading && activeTab.symbols.length === 0 ? (
                  <div className="dcb-tree-note">{t("outline.loading")}</div>
                ) : activeTab.symbols.length === 0 ? (
                  <div className="dcb-tree-note">{t("outline.empty")}</div>
                ) : (
                  <OutlineNodes
                    symbols={activeTab.symbols}
                    depth={0}
                    cursorLine={activeTab.cursor.line}
                    onSelect={handleSelectOutline}
                  />
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Mode 2: Workspace Full-Text Search */}
      {snap.sidebarMode === "search" && (
        <div className="dcb-search-pane">
          <div className="dcb-search-controls">
            <input
              type="text"
              className="dcb-input"
              value={searchQuery}
              placeholder={t("search.placeholder")}
              onChange={(e) => {
                setSearchQuery(e.target.value);
              }}
            />
            <button
              type="button"
              className={`dcb-find-toggle${searchCase ? " active" : ""}`}
              title={t("search.caseSensitive")}
              onClick={() => {
                setSearchCase((v) => !v);
              }}
            >
              Aa
            </button>
            <button
              type="button"
              className={`dcb-find-toggle${searchRegex ? " active" : ""}`}
              title={t("search.regex")}
              onClick={() => {
                setSearchRegex((v) => !v);
              }}
            >
              .*
            </button>
          </div>
          <div className="dcb-search-results">
            {searchQuery.trim().length === 0 ? (
              <div className="dcb-sidebar-empty">{t("search.empty")}</div>
            ) : searchLoading ? (
              <div className="dcb-sidebar-empty">{t("search.searching")}</div>
            ) : groupedSearchHits.length === 0 ? (
              <div className="dcb-sidebar-empty">{t("search.noResults")}</div>
            ) : (
              groupedSearchHits.map((group) => (
                <div key={group.path} className="dcb-search-group">
                  <div className="dcb-search-file-row" title={group.relativePath}>
                    <BrowserFileIcon path={group.path} size={14} />
                    <span className="dcb-search-file-name">{basenameOfPath(group.path)}</span>
                    <span className="dcb-badge-count">{group.hits.length}</span>
                  </div>
                  {group.hits.map((hit, idx) => (
                    <button
                      key={`${hit.line}:${hit.character}:${idx}`}
                      type="button"
                      className="dcb-search-hit-row"
                      onClick={() => {
                        store.jumpToRange(hit.path, {
                          start: { line: hit.line, character: hit.character },
                          end: { line: hit.line, character: hit.endCharacter },
                        });
                      }}
                    >
                      <span className="dcb-search-lineno">{hit.line + 1}</span>
                      <span className="dcb-search-preview">{hit.lineText.trim()}</span>
                    </button>
                  ))}
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
});
