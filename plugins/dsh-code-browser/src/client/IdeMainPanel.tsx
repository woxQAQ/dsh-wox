/**
 * Main VS Code-like Read-Only IDE surface mounted in DSH's `main` slot
 * (`key: 'code-browser'`).
 *
 * Layout:
 * - Editor Tab Bar (navigation back/forward, scrollable tabs, preview vs pinned,
 *   Quick Open / Symbols / Wrap / Reload actions, Read-Only badge)
 * - Breadcrumbs Bar (path segments + active enclosing symbol breadcrumb)
 * - Primary Viewport (`CodeViewport` for text, inline preview for raster images,
 *   metadata card for binary/oversized files, Welcome screen with shortcut hints)
 * - Collapsible `BottomDrawer` (References / Workspace Symbols / LSP Servers)
 * - 24px Status Bar (Workspace · Read-Only · LSP Status · Ln/Col · UTF-8 · Language)
 * - Unified `QuickPicker` modal (`Cmd/Ctrl+P`, `@`, `#`, `:`)
 */

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Button } from "@deepseek-ai/dsh-client-ui-primitives/client";
import {
  basenameOfPath,
  extensionOfPath,
  type BrowserDocumentSymbol,
  type LspPosition,
  type LspRange,
} from "../shared.ts";
import { BottomDrawer } from "./BottomDrawer.tsx";
import {
  insertLineComment,
  rangeLabel,
  selectCommentLine,
  type CommentRange,
  type ResolveInput,
} from "./comments.ts";
import { CodeViewport, extractWordAt, type CodeViewportHandle } from "./CodeViewport.tsx";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  BrowserFileIcon,
  ChevronRightIcon,
  CloseIcon,
  LockIcon,
  PreviewIcon,
  RefreshIcon,
  SearchIcon,
  SourceCodeIcon,
  SplitPreviewIcon,
  SymbolIcon,
  SymbolKindBadge,
  WrapIcon,
} from "./icons.tsx";
import { panelShortcutKey } from "./keyboard.ts";
import type { CodeBrowserTranslate } from "./locales.ts";
import { MarkdownPreview } from "./MarkdownPreview.tsx";
import { isMarkdownDocument } from "./markdown-utils.ts";
import { QuickPicker } from "./QuickPicker.tsx";
import type { CodeBrowserStore, OpenEditorTab } from "./state.ts";

export interface IdeMainPanelProps {
  readonly store: CodeBrowserStore;
  readonly workspacePaths: readonly string[];
  readonly resolveInput: ResolveInput;
  readonly getCommentTarget?: () => string | null;
  readonly t: CodeBrowserTranslate;
}

/** Find the enclosing symbol chain for `line` to populate VS Code-style breadcrumbs. */
function findEnclosingSymbolChain(
  symbols: readonly BrowserDocumentSymbol[],
  line: number,
): BrowserDocumentSymbol[] {
  for (const sym of symbols) {
    if (line >= sym.range.start.line && line <= sym.range.end.line) {
      return [sym, ...findEnclosingSymbolChain(sym.children, line)];
    }
  }
  return [];
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export const IdeMainPanel = memo(function IdeMainPanel({
  store,
  workspacePaths,
  resolveInput,
  getCommentTarget,
  t,
}: IdeMainPanelProps): ReactNode {
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const viewportRef = useRef<CodeViewportHandle | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [commentMode, setCommentMode] = useState(false);
  const [selection, setSelection] = useState<{
    path: string;
    target: string | null | undefined;
    range: CommentRange;
    body: string;
  } | null>(null);
  const commentRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (workspacePaths.length > 0) {
      store.ensureDefaultRoot(workspacePaths);
    }
  }, [store, workspacePaths, snap.root]);

  const activeTab: OpenEditorTab | null = useMemo(
    () => snap.tabs.find((tab) => tab.path === snap.activeTabPath) ?? null,
    [snap.tabs, snap.activeTabPath],
  );

  const isMarkdownTab =
    activeTab !== null &&
    activeTab.doc?.kind === "text" &&
    isMarkdownDocument(activeTab.doc.languageId, activeTab.path);

  // Wait for the source viewport to mount before claiming a navigation request.
  const loadedPath = activeTab?.loading ? null : (activeTab?.path ?? null);
  useEffect(() => {
    const viewport = viewportRef.current;
    if (viewport === null || loadedPath === null) return;
    const line = store.takeSourceJump(loadedPath);
    if (line !== null) viewport.scrollToLine(line);
  }, [store, loadedPath, snap.jumpTarget, snap.markdownViewMode]);

  const source =
    activeTab?.doc?.kind === "text" &&
    !activeTab.loading &&
    !activeTab.error &&
    (!isMarkdownTab || snap.markdownViewMode !== "preview")
      ? activeTab
      : null;
  const range = selection && selection.path === source?.path ? selection.range : null;
  const comment =
    commentMode && source
      ? {
          range,
          select(line: number, extend: boolean) {
            setSelection({
              path: source.path,
              target:
                selection?.path === source.path && selection.body
                  ? selection.target
                  : getCommentTarget?.(),
              range: selectCommentLine(range, line, extend),
              body: selection?.path === source.path ? selection.body : "",
            });
          },
          editor: range && (
            <form
              key={source.path}
              onSubmit={(event) => {
                event.preventDefault();
                const body = commentRef.current?.value.trim() ?? "";
                if (!body) return;
                if (
                  selection?.target !== getCommentTarget?.() ||
                  !insertLineComment(resolveInput, source.path, range, source.doc?.text ?? "", body)
                ) {
                  store.showToast(t("comment.failed"));
                  return;
                }
                setSelection(null);
                store.showToast(t("comment.added"));
              }}
            >
              <span className="dcb-comment-title" title={t("comment.hint")}>
                {t("comment.title")} {rangeLabel(range)}
              </span>
              <textarea
                ref={commentRef}
                required
                value={selection?.body ?? ""}
                onChange={(event) => {
                  if (selection) setSelection({ ...selection, body: event.currentTarget.value });
                }}
                placeholder={t("comment.body")}
                aria-label={t("comment.body")}
                onKeyDown={(event) => {
                  event.stopPropagation();
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Escape") setSelection(null);
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <div className="dcb-comment-actions">
                <Button size="sm" type="button" onClick={() => setSelection(null)}>
                  {t("comment.cancel")}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  type="submit"
                  disabled={!selection?.body.trim()}
                >
                  {t("comment.add")}
                </Button>
              </div>
            </form>
          ),
        }
      : undefined;

  const symbolChain = useMemo(() => {
    if (activeTab === null || activeTab.symbols.length === 0) return [];
    return findEnclosingSymbolChain(activeTab.symbols, activeTab.cursor.line);
  }, [activeTab]);

  const breadcrumbSegments = useMemo(() => {
    if (activeTab === null) return [];
    return activeTab.relativePath.split("/").filter(Boolean);
  }, [activeTab]);

  const activeServerForFile = useMemo(() => {
    if (activeTab === null) return null;
    const ext = extensionOfPath(activeTab.path);
    if (ext.length === 0) return null;
    return snap.lspServers.find((s) => s.extensions.includes(ext)) ?? null;
  }, [activeTab, snap.lspServers]);

  const copyToClipboard = useCallback(
    (value: string) => {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText !== undefined) {
        void navigator.clipboard.writeText(value).then(() => {
          store.showToast(t("toast.copied"));
        });
      }
    },
    [store, t],
  );

  const handleLspNavigate = useCallback(
    (
      kind: "definition" | "typeDefinition" | "implementation" | "declaration" | "references",
      position: LspPosition,
      symbolLabel: string,
    ) => {
      if (activeTab === null) return;
      const notFoundKey =
        kind === "definition"
          ? "toast.noDefinition"
          : kind === "typeDefinition"
            ? "toast.noTypeDefinition"
            : kind === "implementation"
              ? "toast.noImplementation"
              : kind === "declaration"
                ? "toast.noDeclaration"
                : "toast.noReferences";
      void store.runLocationNavigation(kind, activeTab.path, position, symbolLabel, t(notFoundKey));
    },
    [store, activeTab, t],
  );

  // Keep standalone shortcuts global, but only handle events from this editor in a split.
  const ownsEvent = useCallback(
    (event: Event) =>
      !store.scopedShortcuts() ||
      (event.target instanceof Node && rootRef.current?.contains(event.target)),
    [store],
  );
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!ownsEvent(e)) return;
      const key = panelShortcutKey(e);
      if (key === null) return;
      const mod = e.metaKey || e.ctrlKey;

      // Alt+Left / Alt+Right: Navigate Back / Forward
      if (e.altKey && !mod && !e.shiftKey && key === "arrowleft") {
        e.preventDefault();
        store.navigateBack();
        return;
      }
      if (e.altKey && !mod && !e.shiftKey && key === "arrowright") {
        e.preventDefault();
        store.navigateForward();
        return;
      }

      // Cmd/Ctrl+P: Quick Open
      if (mod && !e.shiftKey && key === "p") {
        e.preventDefault();
        store.openPicker("files");
        return;
      }

      // Cmd/Ctrl+Shift+O: Document Symbols
      if (mod && e.shiftKey && key === "o") {
        e.preventDefault();
        store.openPicker("doc-symbols");
        return;
      }

      // Cmd/Ctrl+T: Workspace Symbols
      if (mod && !e.shiftKey && key === "t") {
        e.preventDefault();
        store.openPicker("ws-symbols");
        return;
      }

      // Cmd/Ctrl+G: Go to Line
      if (mod && !e.shiftKey && key === "g") {
        e.preventDefault();
        store.openPicker("goto-line");
        return;
      }

      // Cmd/Ctrl+Shift+V: Toggle Markdown Preview / Source (VS Code shortcut)
      if (mod && e.shiftKey && key === "v" && isMarkdownTab) {
        e.preventDefault();
        store.toggleMarkdownPreview();
        return;
      }

      // Cmd/Ctrl+F: Find in File (source/split code view; let browser find work in pure Markdown preview)
      if (
        mod &&
        !e.shiftKey &&
        key === "f" &&
        activeTab?.doc?.kind === "text" &&
        (!isMarkdownTab || snap.markdownViewMode !== "preview")
      ) {
        e.preventDefault();
        viewportRef.current?.openFind();
        return;
      }

      // F12 / Shift+F12 / Cmd+F12 on active cursor word
      if (e.key === "F12" && activeTab?.doc?.kind === "text" && activeTab.doc.text !== undefined) {
        e.preventDefault();
        const lineText = activeTab.doc.text.split(/\r?\n/)[activeTab.cursor.line] ?? "";
        const token = extractWordAt(lineText, activeTab.cursor.line, activeTab.cursor.character);
        const pos =
          token !== null ? { line: token.line, character: token.start } : activeTab.cursor;
        const label = token?.word ?? `${activeTab.name}:${activeTab.cursor.line + 1}`;
        if (e.shiftKey) {
          handleLspNavigate("references", pos, label);
        } else if (mod) {
          handleLspNavigate("implementation", pos, label);
        } else {
          handleLspNavigate("definition", pos, label);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [store, activeTab, isMarkdownTab, snap.markdownViewMode, handleLspNavigate, ownsEvent]);

  // Mouse Back/Forward side buttons (button 3 / button 4) navigate code history instead of browser history.
  useEffect(() => {
    const suppressSideButton = (e: MouseEvent) => {
      if (!ownsEvent(e)) return;
      if (e.button === 3 || e.button === 4) {
        e.preventDefault();
      }
    };
    const onMouseUp = (e: MouseEvent) => {
      if (!ownsEvent(e)) return;
      if (e.button === 3) {
        e.preventDefault();
        store.navigateBack();
      } else if (e.button === 4) {
        e.preventDefault();
        store.navigateForward();
      }
    };
    window.addEventListener("mousedown", suppressSideButton, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("auxclick", suppressSideButton, true);
    return () => {
      window.removeEventListener("mousedown", suppressSideButton, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      window.removeEventListener("auxclick", suppressSideButton, true);
    };
  }, [store, ownsEvent]);

  const handleJumpLocation = useCallback(
    (path: string, range: LspRange) => {
      store.jumpToRange(path, range);
    },
    [store],
  );

  const handlePreviewOpenFile = useCallback(
    (targetPath: string, line?: number) => {
      void store.openFile(targetPath, {
        pinned: true,
        ...(line !== undefined ? { line } : {}),
      });
    },
    [store],
  );

  const lspStatusText = useMemo(() => {
    if (activeServerForFile !== null) {
      if (activeServerForFile.state === "ready") return `${activeServerForFile.command}`;
      if (activeServerForFile.state === "starting")
        return `${activeServerForFile.command} · ${t("status.lspStarting")}`;
      if (activeServerForFile.state === "error")
        return `${activeServerForFile.command} · ${t("status.lspError")}`;
      if (activeServerForFile.state === "available")
        return `${activeServerForFile.command} · ${t("status.lspAvailable")}`;
      return t("status.lspNone");
    }
    const readyCount = snap.lspServers.filter((s) => s.state === "ready").length;
    const availCount = snap.lspServers.filter((s) => s.available).length;
    if (readyCount > 0) return `${t("status.lspReady")} (${readyCount})`;
    if (availCount > 0) return `${t("status.lspAvailable")} (${availCount})`;
    return t("status.lspNone");
  }, [activeServerForFile, snap.lspServers, t]);

  const lspDotState =
    activeServerForFile?.state ??
    (snap.lspServers.some((s) => s.state === "ready")
      ? "ready"
      : snap.lspServers.some((s) => s.available)
        ? "available"
        : "unavailable");

  return (
    <div ref={rootRef} className="dcb-ide" data-code-browser-main="" tabIndex={-1}>
      {/* Editor Tab Bar */}
      <header className="dcb-tabbar" data-window-drag>
        <div className="dcb-tabbar-nav">
          <button
            type="button"
            className="dcb-icon-btn"
            title={t("tabs.back")}
            aria-label={t("tabs.back")}
            disabled={!store.canGoBack()}
            onClick={() => {
              store.navigateBack();
            }}
          >
            <ArrowLeftIcon size={14} />
          </button>
          <button
            type="button"
            className="dcb-icon-btn"
            title={t("tabs.forward")}
            aria-label={t("tabs.forward")}
            disabled={!store.canGoForward()}
            onClick={() => {
              store.navigateForward();
            }}
          >
            <ArrowRightIcon size={14} />
          </button>
        </div>

        <div className="dcb-tabs-strip" role={snap.sharedTabs ? undefined : "tablist"}>
          {!snap.sharedTabs &&
            snap.tabs.map((tab) => {
              const isActive = tab.path === snap.activeTabPath;
              return (
                <div
                  key={tab.path}
                  role="tab"
                  aria-selected={isActive}
                  className={`dcb-tab${isActive ? " active" : ""}${!tab.pinned ? " preview" : ""}`}
                  title={tab.path}
                  onClick={() => {
                    store.selectTab(tab.path);
                  }}
                  onDoubleClick={() => {
                    store.pinTab(tab.path);
                  }}
                  onMouseDown={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      store.closeTab(tab.path);
                    }
                  }}
                >
                  <BrowserFileIcon path={tab.path} size={14} />
                  <span className="dcb-tab-label">{tab.name}</span>
                  {tab.external && <span className="dcb-pill-ext">{t("tabs.external")}</span>}
                  <button
                    type="button"
                    className="dcb-tab-close"
                    title={t("tabs.close")}
                    aria-label={t("tabs.close")}
                    onClick={(e) => {
                      e.stopPropagation();
                      store.closeTab(tab.path);
                    }}
                  >
                    <CloseIcon size={11} />
                  </button>
                </div>
              );
            })}
        </div>

        <div className="dcb-tabbar-actions">
          {source && (
            <button
              type="button"
              className={`dcb-icon-btn${commentMode ? " active" : ""}`}
              title={t("comment.mode")}
              aria-label={t("comment.mode")}
              aria-pressed={commentMode}
              onClick={() => setCommentMode(!commentMode)}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M2 2.5h12v9H7l-4 3v-3H2zM5 6h6M5 8.5h4" />
              </svg>
            </button>
          )}
          {isMarkdownTab && (
            <div className="dcb-md-mode-group" role="group" aria-label={t("md.preview")}>
              <button
                type="button"
                className={`dcb-md-mode-btn${snap.markdownViewMode === "preview" ? " active" : ""}`}
                title={t("md.preview")}
                aria-label={t("md.preview")}
                aria-pressed={snap.markdownViewMode === "preview"}
                onClick={() => {
                  store.setMarkdownViewMode("preview");
                }}
              >
                <PreviewIcon size={13} />
              </button>
              <button
                type="button"
                className={`dcb-md-mode-btn${snap.markdownViewMode === "split" ? " active" : ""}`}
                title={t("md.split")}
                aria-label={t("md.split")}
                aria-pressed={snap.markdownViewMode === "split"}
                onClick={() => {
                  store.setMarkdownViewMode("split");
                }}
              >
                <SplitPreviewIcon size={13} />
              </button>
              <button
                type="button"
                className={`dcb-md-mode-btn${snap.markdownViewMode === "source" ? " active" : ""}`}
                title={t("md.source")}
                aria-label={t("md.source")}
                aria-pressed={snap.markdownViewMode === "source"}
                onClick={() => {
                  store.setMarkdownViewMode("source");
                }}
              >
                <SourceCodeIcon size={13} />
              </button>
            </div>
          )}
          <span className="dcb-readonly-pill" title={t("tabs.readOnly")}>
            <LockIcon size={11} />
            <span>{t("tabs.readOnly")}</span>
          </span>
          <button
            type="button"
            className="dcb-icon-btn"
            title={t("tabs.quickOpen")}
            onClick={() => {
              store.openPicker("files");
            }}
          >
            <SearchIcon size={14} />
          </button>
          <button
            type="button"
            className="dcb-icon-btn"
            title={t("tabs.wsSymbols")}
            onClick={() => {
              store.openPicker("ws-symbols");
            }}
          >
            <SymbolIcon size={14} />
          </button>
          {(!isMarkdownTab || snap.markdownViewMode !== "preview") && (
            <button
              type="button"
              className={`dcb-icon-btn${snap.wordWrap ? " active" : ""}`}
              title={snap.wordWrap ? t("tabs.wrapOn") : t("tabs.wrapOff")}
              aria-pressed={snap.wordWrap}
              onClick={() => {
                store.toggleWordWrap();
              }}
            >
              <WrapIcon size={14} />
            </button>
          )}
          {activeTab !== null && (
            <button
              type="button"
              className="dcb-icon-btn"
              title={t("tabs.reload")}
              onClick={() => {
                void store.openFile(activeTab.path, { forceReload: true, recordHistory: false });
              }}
            >
              <RefreshIcon size={13} />
            </button>
          )}
        </div>
      </header>

      {/* Breadcrumbs Bar */}
      {activeTab !== null && (
        <nav className="dcb-breadcrumbs" aria-label="Breadcrumbs">
          {breadcrumbSegments.map((seg, idx) => (
            <span key={`${seg}:${idx}`} className="dcb-crumb">
              {idx > 0 && <ChevronRightIcon size={11} className="dcb-crumb-sep" />}
              <span
                className={
                  idx === breadcrumbSegments.length - 1 ? "dcb-crumb-file" : "dcb-crumb-dir"
                }
              >
                {seg}
              </span>
            </span>
          ))}
          {symbolChain.map((sym, idx) => (
            <span key={`sym:${sym.name}:${idx}`} className="dcb-crumb">
              <ChevronRightIcon size={11} className="dcb-crumb-sep" />
              <button
                type="button"
                className="dcb-crumb-sym-btn"
                onClick={() => {
                  store.openPicker("doc-symbols");
                }}
              >
                <SymbolKindBadge kind={sym.kind} />
                <span>{sym.name}</span>
              </button>
            </span>
          ))}
        </nav>
      )}

      {/* Primary Editor Surface */}
      <main className="dcb-editor-stage">
        {activeTab === null ? (
          <div className="dcb-welcome">
            <h2 className="dcb-welcome-title">{t("welcome.title")}</h2>
            <p className="dcb-welcome-sub">{t("welcome.subtitle")}</p>
            <div className="dcb-welcome-actions">
              <button
                type="button"
                className="dcb-primary-btn"
                disabled={snap.root === null}
                onClick={() => {
                  store.openPicker("files");
                }}
              >
                <SearchIcon size={14} />
                <span>{t("welcome.quickOpen")}</span>
                <kbd className="dcb-kbd">⌘P</kbd>
              </button>
              <button
                type="button"
                className="dcb-secondary-btn"
                disabled={snap.root === null}
                onClick={() => {
                  store.openPicker("ws-symbols");
                }}
              >
                <SymbolIcon size={14} />
                <span>{t("welcome.workspaceSymbols")}</span>
                <kbd className="dcb-kbd">⌘T</kbd>
              </button>
            </div>
            <div className="dcb-welcome-shortcuts">
              <div className="dcb-shortcut-row">
                <span>{t("welcome.shortcutDef")}</span>
                <kbd className="dcb-kbd">⌘Click / F12</kbd>
              </div>
              <div className="dcb-shortcut-row">
                <span>{t("welcome.shortcutRefs")}</span>
                <kbd className="dcb-kbd">⇧F12</kbd>
              </div>
              <div className="dcb-shortcut-row">
                <span>{t("welcome.shortcutOutline")}</span>
                <kbd className="dcb-kbd">⌘⇧O</kbd>
              </div>
              <div className="dcb-shortcut-row">
                <span>{t("welcome.shortcutSearch")}</span>
                <kbd className="dcb-kbd">⌘F</kbd>
              </div>
            </div>
          </div>
        ) : activeTab.loading ? (
          <div className="dcb-stage-message">{t("editor.loading")}</div>
        ) : activeTab.error !== undefined ? (
          <div className="dcb-stage-message dcb-stage-error">{activeTab.error}</div>
        ) : activeTab.doc === undefined ? (
          <div className="dcb-stage-message">{t("editor.loading")}</div>
        ) : activeTab.doc.kind === "image" && activeTab.doc.rawUrl !== undefined ? (
          <div className="dcb-image-preview">
            <img src={activeTab.doc.rawUrl} alt={activeTab.name} className="dcb-image-el" />
            <div className="dcb-image-meta">
              <span>{activeTab.name}</span>
              <span>{activeTab.doc.mediaType}</span>
              <span>{formatBytes(activeTab.doc.size)}</span>
            </div>
          </div>
        ) : activeTab.doc.kind === "binary" ? (
          <div className="dcb-stage-message">
            <div>{t("editor.binary")}</div>
            <div className="dcb-stage-meta">
              {activeTab.name} · {formatBytes(activeTab.doc.size)}
            </div>
          </div>
        ) : activeTab.doc.kind === "too-large" ? (
          <div className="dcb-stage-message">
            <div>{t("editor.tooLarge")}</div>
            <div className="dcb-stage-meta">
              {activeTab.name} · {formatBytes(activeTab.doc.size)}
            </div>
          </div>
        ) : isMarkdownTab && snap.markdownViewMode === "preview" ? (
          <MarkdownPreview
            root={snap.root}
            filePath={activeTab.path}
            text={activeTab.doc.text ?? ""}
            symbols={activeTab.symbols}
            jumpTarget={snap.jumpTarget}
            t={t}
            onOpenFile={handlePreviewOpenFile}
          />
        ) : isMarkdownTab && snap.markdownViewMode === "split" ? (
          <div className="dcb-md-split">
            <div className="dcb-md-split-pane dcb-md-split-source">
              <CodeViewport
                ref={viewportRef}
                root={snap.root ?? ""}
                filePath={activeTab.path}
                relativePath={activeTab.relativePath}
                text={activeTab.doc.text ?? ""}
                initialScrollTop={activeTab.scrollTop}
                cursor={activeTab.cursor}
                wordWrap={snap.wordWrap}
                hoverDisabled={snap.pickerMode !== null}
                comment={comment}
                docHighlights={snap.docHighlights}
                t={t}
                onScrollTopChange={(top) => {
                  store.updateTabScroll(activeTab.path, top);
                }}
                onCursorChange={(pos, reqHl) => {
                  store.setCursor(activeTab.path, pos, reqHl);
                }}
                onLspNavigate={handleLspNavigate}
                onJumpToLocation={handleJumpLocation}
                onCopyText={copyToClipboard}
              />
            </div>
            <div className="dcb-md-split-pane dcb-md-split-preview">
              <MarkdownPreview
                root={snap.root}
                filePath={activeTab.path}
                text={activeTab.doc.text ?? ""}
                symbols={activeTab.symbols}
                jumpTarget={snap.jumpTarget}
                compactPadding
                t={t}
                onOpenFile={handlePreviewOpenFile}
              />
            </div>
          </div>
        ) : (
          <CodeViewport
            ref={viewportRef}
            root={snap.root ?? ""}
            filePath={activeTab.path}
            relativePath={activeTab.relativePath}
            text={activeTab.doc.text ?? ""}
            initialScrollTop={activeTab.scrollTop}
            cursor={activeTab.cursor}
            wordWrap={snap.wordWrap}
            hoverDisabled={snap.pickerMode !== null}
            comment={comment}
            docHighlights={snap.docHighlights}
            t={t}
            onScrollTopChange={(top) => {
              store.updateTabScroll(activeTab.path, top);
            }}
            onCursorChange={(pos, reqHl) => {
              store.setCursor(activeTab.path, pos, reqHl);
            }}
            onLspNavigate={handleLspNavigate}
            onJumpToLocation={handleJumpLocation}
            onCopyText={copyToClipboard}
          />
        )}
      </main>

      {comment && !range && <div className="dcb-comment-hint">{t("comment.hint")}</div>}

      {/* Collapsible Bottom Drawer */}
      <BottomDrawer
        open={snap.drawerOpen}
        activeTab={snap.drawerTab}
        referencesQueryLabel={snap.referencesQueryLabel}
        references={snap.references}
        referencesLoading={snap.referencesLoading}
        lspServers={snap.lspServers}
        lspStatusLoading={snap.lspStatusLoading}
        t={t}
        onSelectTab={(tab) => {
          store.openDrawer(tab);
        }}
        onClose={() => {
          store.closeDrawer();
        }}
        onJumpToLocation={handleJumpLocation}
        onRefreshLsp={() => {
          void store.refreshLspStatus();
        }}
        onRestartLsp={(serverId) => {
          void store.restartLsp(serverId, t("toast.lspRestarted"));
        }}
      />

      {/* VS Code-style 24px Status Bar */}
      <footer className="dcb-statusbar">
        <div className="dcb-status-left">
          <span className="dcb-status-item dcb-status-ws" title={snap.root ?? ""}>
            {snap.root !== null ? basenameOfPath(snap.root) : t("workspace.none")}
          </span>
          <button
            type="button"
            className="dcb-status-btn"
            onClick={() => {
              store.toggleDrawer("lsp");
            }}
          >
            <span className={`dcb-lsp-dot dcb-lsp-dot-${lspDotState}`} />
            <span>{lspStatusText}</span>
          </button>
          {snap.references.length > 0 && (
            <button
              type="button"
              className="dcb-status-btn"
              onClick={() => {
                store.toggleDrawer("references");
              }}
            >
              <span>
                {t("drawer.references")}: {snap.references.length}
              </span>
            </button>
          )}
        </div>

        <div className="dcb-status-right">
          {activeTab !== null && activeTab.doc?.kind === "text" && (
            <>
              <button
                type="button"
                className="dcb-status-btn"
                title={t("status.goToLine")}
                onClick={() => {
                  store.openPicker("goto-line");
                }}
              >
                Ln {activeTab.cursor.line + 1}, Col {activeTab.cursor.character + 1}
              </button>
              <span className="dcb-status-item">UTF-8</span>
              <span className="dcb-status-item dcb-status-lang">{activeTab.doc.languageId}</span>
            </>
          )}
          <span className="dcb-status-item">
            <LockIcon size={10} />
            <span>{t("tabs.readOnly")}</span>
          </span>
        </div>
      </footer>

      {/* Unified Quick Open & Symbol Picker */}
      <QuickPicker
        key={snap.root}
        mode={snap.pickerMode}
        root={snap.root}
        activeFilePath={activeTab?.path ?? null}
        activeLineCount={activeTab?.doc?.lineCount ?? 1}
        documentSymbols={activeTab?.symbols ?? []}
        t={t}
        onClose={() => {
          store.closePicker();
        }}
        onOpenFile={(path) => {
          void store.openFile(path, { pinned: true });
        }}
        onJumpToLocation={handleJumpLocation}
        onGoToLine={(line) => {
          if (activeTab === null) return;
          if (isMarkdownTab && snap.markdownViewMode === "preview") {
            store.jumpToRange(activeTab.path, {
              start: { line, character: 0 },
              end: { line, character: 1 },
            });
            return;
          }
          store.setCursor(activeTab.path, { line, character: 0 }, false);
          viewportRef.current?.scrollToLine(line);
        }}
      />

      {/* Non-blocking status toast */}
      {snap.toast !== null && (
        <div className="dcb-toast" role="status">
          {snap.toast}
        </div>
      )}
    </div>
  );
});
