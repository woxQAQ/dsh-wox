/**
 * In-app Miller-column file picker modal for the DSH composer.
 *
 * Mirrors DSH's native `DirectoryBrowser` geometry, tokens, breadcrumb path
 * editing, and two-pane Miller navigation while adding:
 * - Both directories and files (with `FileTypeIcon` and `fileSizeText`)
 * - Multi-select files across directories + optional folder selection (`@folder/`)
 * - `Shift+Click` range selection and double-click fast confirm for files
 * - Workspace / Home quick-jump buttons and real-time directory filter
 * - `imagesOnly` mode for continuable subagent composers
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { MouseEvent } from "react";
import type {} from "@deepseek-ai/dsh-client-ui-conversation/client";
import type {} from "@deepseek-ai/dsh-client-ui-layout/client";
import type { InjectFace, PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import {
  Button,
  FileTypeIcon,
  fileSizeText,
  IconCheckOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCloseOutlineRegular,
  IconEditOutlineRegular,
  IconFolderCloseRegular,
  IconFolderOpenRegular,
  IconSearchOutlineRegular,
  Modal,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { FilePickerCrumb, FilePickerEntry, FilePickerListing } from "../shared.ts";
import type {
  CommitResult,
  FilePickerActiveRequest,
  FilePickerController,
  FilePickerDirectoryRequest,
  FilePickerSessionRequest,
} from "./controller.ts";
import { formatMessage, type FilePickerLocaleKey } from "./locales.ts";

const SLOW_SCAN_DELAY_MS = 300;
const PARENT_LEG_WAIT_MS = 200;
const DRAFT_PREVIEW_DEBOUNCE_MS = 250;

export interface FilePickerDialogProps {
  readonly request: FilePickerActiveRequest | null;
  readonly listDirectory: (path?: string, signal?: AbortSignal) => Promise<FilePickerListing>;
  readonly onCommit: (
    request: FilePickerSessionRequest,
    entries: readonly FilePickerEntry[],
    signal?: AbortSignal,
  ) => Promise<CommitResult>;
  readonly onCommitDirectory?: (
    request: FilePickerDirectoryRequest,
    directoryPath: string,
  ) => CommitResult;
  readonly onClose: () => void;
  readonly t: (key: FilePickerLocaleKey, params?: Record<string, string | number>) => string;
}

interface ScannedDirectory {
  readonly directory: string;
  readonly landed: string;
}

function displayCrumbs(listing: FilePickerListing, homeLabel: string): readonly FilePickerCrumb[] {
  const { home, crumbs } = listing;
  const homeIndex = crumbs.findIndex((crumb) => crumb.path === home);
  if (homeIndex === -1) return crumbs;
  return [{ name: homeLabel, path: home }, ...crumbs.slice(homeIndex + 1)];
}

function levelDirectory(listing: FilePickerListing): string {
  const sep = listing.separator;
  return listing.path.endsWith(sep) ? listing.path : `${listing.path}${sep}`;
}

function draftDirectory(listing: FilePickerListing, draft: string): string | null {
  const cut =
    listing.separator === "\\"
      ? Math.max(draft.lastIndexOf("\\"), draft.lastIndexOf("/"))
      : draft.lastIndexOf("/");
  return cut === -1 ? null : draft.slice(0, cut + 1);
}

function readDraft(
  listing: FilePickerListing,
  draft: string,
  scanned: ScannedDirectory | null,
): { directory: string | null; tail: string | null } {
  const directory = draftDirectory(listing, draft);
  if (directory === null) return { directory: null, tail: null };
  const answers =
    directory === levelDirectory(listing) ||
    (scanned !== null && scanned.directory === directory && scanned.landed === listing.path);
  return { directory, tail: answers ? draft.slice(directory.length) : null };
}

function isSelectableEntry(
  entry: FilePickerEntry,
  imagesOnly: boolean,
  directoryOnly: boolean,
): boolean {
  if (directoryOnly) return entry.kind === "directory";
  if (entry.kind === "directory") return !imagesOnly;
  return !imagesOnly || entry.mediaType !== undefined;
}

function filterVisibleEntries(
  entries: readonly FilePickerEntry[],
  activeFolderPath: string | null,
  showHidden: boolean,
  pathPrefix: string | null,
  filterQuery: string,
): readonly FilePickerEntry[] {
  const prefixNeedle = pathPrefix === null ? "" : pathPrefix.toLowerCase();
  const searchNeedle = filterQuery.trim().toLowerCase();

  const revealsHidden = showHidden || prefixNeedle.startsWith(".") || searchNeedle.startsWith(".");
  const displayable = (entry: FilePickerEntry): boolean => revealsHidden || !entry.hidden;

  const matchesPrefix = (entry: FilePickerEntry): boolean =>
    displayable(entry) && entry.name.toLowerCase().startsWith(prefixNeedle);
  const narrowingByPrefix = prefixNeedle !== "" && entries.some(matchesPrefix);

  return entries.filter((entry) => {
    if (entry.path === activeFolderPath && searchNeedle === "") return true;
    if (searchNeedle !== "") {
      return displayable(entry) && entry.name.toLowerCase().includes(searchNeedle);
    }
    if (narrowingByPrefix) return matchesPrefix(entry);
    return showHidden || !entry.hidden;
  });
}

interface ColumnProps {
  readonly columnId: "left" | "right";
  readonly entries: readonly FilePickerEntry[];
  readonly activeFolderPath: string | null;
  readonly selectedPaths: ReadonlySet<string>;
  readonly imagesOnly: boolean;
  readonly directoryOnly: boolean;
  readonly busy: boolean;
  readonly showHidden: boolean;
  readonly pathPrefix: string | null;
  readonly filterQuery: string;
  readonly pathEditing: boolean;
  readonly onBrowseFolder: (entry: FilePickerEntry) => void;
  readonly onToggleEntry: (
    entry: FilePickerEntry,
    visible: readonly FilePickerEntry[],
    shiftKey: boolean,
  ) => void;
  readonly onQuickConfirmFile: (entry: FilePickerEntry) => void;
  readonly t: FilePickerDialogProps["t"];
}

function MillerColumn({
  entries,
  activeFolderPath,
  selectedPaths,
  imagesOnly,
  directoryOnly,
  busy,
  showHidden,
  pathPrefix,
  filterQuery,
  pathEditing,
  onBrowseFolder,
  onToggleEntry,
  onQuickConfirmFile,
  t,
}: ColumnProps) {
  const visible = useMemo(
    () => filterVisibleEntries(entries, activeFolderPath, showHidden, pathPrefix, filterQuery),
    [entries, activeFolderPath, showHidden, pathPrefix, filterQuery],
  );

  if (visible.length === 0) {
    const emptyText =
      entries.length === 0 ||
      (!showHidden && filterQuery.trim() === "" && (pathPrefix ?? "") === "")
        ? t("emptyDir")
        : t("noMatches");
    return (
      <div className="dsh-fp-column" role="list">
        <div className="dsh-fp-empty">{emptyText}</div>
      </div>
    );
  }

  return (
    <div className="dsh-fp-column" role="list">
      {visible.map((entry) => {
        const isDir = entry.kind === "directory";
        const isActiveDir = isDir && entry.path === activeFolderPath;
        const isSelected = selectedPaths.has(entry.path);
        const selectable = isSelectableEntry(entry, imagesOnly, directoryOnly);
        const rowDisabled = busy || (!isDir && !selectable);

        return (
          <div
            key={entry.path}
            role="listitem"
            className="dsh-fp-row-seat"
            data-active={isActiveDir ? "true" : undefined}
            data-selected={isSelected ? "true" : undefined}
            data-disabled={rowDisabled ? "true" : undefined}
          >
            <button
              type="button"
              className="dsh-fp-row"
              aria-current={isActiveDir ? "true" : undefined}
              aria-pressed={!isDir ? isSelected : undefined}
              disabled={rowDisabled}
              title={entry.path}
              onMouseDown={
                pathEditing
                  ? (event) => {
                      event.preventDefault();
                    }
                  : undefined
              }
              onClick={(event: MouseEvent<HTMLButtonElement>) => {
                if (isDir) {
                  if (!imagesOnly && (event.metaKey || event.ctrlKey)) {
                    onToggleEntry(entry, visible, false);
                    return;
                  }
                  onBrowseFolder(entry);
                  return;
                }
                onToggleEntry(entry, visible, event.shiftKey);
              }}
              onDoubleClick={() => {
                if (!isDir && selectable && !busy) {
                  onQuickConfirmFile(entry);
                }
              }}
            >
              {isDir ? (
                isActiveDir ? (
                  <IconFolderOpenRegular size={16} className="dsh-fp-row-icon-active" />
                ) : (
                  <IconFolderCloseRegular size={16} className="dsh-fp-row-icon" />
                )
              ) : (
                <FileTypeIcon path={entry.name} size={16} className="dsh-fp-row-icon" />
              )}
              <span className="dsh-fp-row-name">{entry.name}</span>
              {!isDir && entry.size !== undefined && (
                <span className="dsh-fp-row-meta">{fileSizeText(entry.size)}</span>
              )}
              {!isDir && isSelected && (
                <IconCheckOutlineRegular size={14} className="dsh-fp-row-check" />
              )}
              {isDir && <IconChevronRightOutlineRegular size={12} className="dsh-fp-row-chevron" />}
            </button>
            {isDir && !imagesOnly && (
              <button
                type="button"
                className="dsh-fp-folder-pick"
                aria-pressed={isSelected}
                aria-label={formatMessage(t(isSelected ? "deselectFolder" : "selectFolder"), {
                  name: entry.name,
                })}
                title={formatMessage(t(isSelected ? "deselectFolder" : "selectFolder"), {
                  name: entry.name,
                })}
                disabled={busy}
                onMouseDown={
                  pathEditing
                    ? (event) => {
                        event.preventDefault();
                      }
                    : undefined
                }
                onClick={() => {
                  onToggleEntry(entry, visible, false);
                }}
              >
                <IconCheckOutlineRegular size={12} />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function FilePickerDialog({
  request,
  listDirectory,
  onCommit,
  onCommitDirectory,
  onClose,
  t,
}: FilePickerDialogProps) {
  const open = request !== null;
  const directoryOnly = request?.kind === "directory";
  const imagesOnly = request?.kind === "composer" ? request.imagesOnly : false;
  const workspacePath =
    request === null
      ? undefined
      : request.kind === "directory"
        ? request.initialPath
        : request.workspacePath;

  const [parent, setParent] = useState<FilePickerListing | null>(null);
  const [activeFolder, setActiveFolder] = useState<FilePickerEntry | null>(null);
  const [child, setChild] = useState<FilePickerListing | null>(null);
  const [loading, setLoading] = useState(false);
  const [slowScan, setSlowScan] = useState(false);
  const [scanWindow, setScanWindow] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const [pathDraft, setPathDraft] = useState<string | null>(null);
  const [filterQuery, setFilterQuery] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [selectedMap, setSelectedMap] = useState<ReadonlyMap<string, FilePickerEntry>>(
    () => new Map(),
  );
  const [committing, setCommitting] = useState(false);

  const requestSeq = useRef(0);
  const scanController = useRef<AbortController | null>(null);
  const commitController = useRef<AbortController | null>(null);
  const previewSuspended = useRef(false);
  const scanned = useRef<ScannedDirectory | null>(null);
  const viewRef = useRef<{ parent: FilePickerListing | null; child: FilePickerListing | null }>({
    parent: null,
    child: null,
  });
  const lastClickedPath = useRef<string | null>(null);
  const composingRef = useRef(false);
  const crumbTrailRef = useRef<HTMLSpanElement | null>(null);
  const millerRowRef = useRef<HTMLDivElement | null>(null);
  const pathInputRef = useRef<HTMLInputElement | null>(null);
  const editZoneRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    viewRef.current = { parent, child };
  }, [parent, child]);

  useEffect(
    () => () => {
      requestSeq.current += 1;
      scanController.current?.abort();
      commitController.current?.abort();
    },
    [],
  );

  const supersede = useCallback((): number => {
    scanController.current?.abort();
    scanController.current = null;
    return ++requestSeq.current;
  }, []);

  const restartSlowScanWindow = useCallback((): void => {
    setSlowScan(false);
    setScanWindow((value) => value + 1);
  }, []);

  const launchListing = useCallback(
    (path: string | undefined): { seq: number; scan: Promise<FilePickerListing> } => {
      const seq = supersede();
      const controller = new AbortController();
      scanController.current = controller;
      restartSlowScanWindow();
      return { seq, scan: listDirectory(path, controller.signal) };
    },
    [supersede, restartSlowScanWindow, listDirectory],
  );

  const continueScan = useCallback(
    (path: string): Promise<FilePickerListing> => {
      const controller = new AbortController();
      scanController.current = controller;
      restartSlowScanWindow();
      return listDirectory(path, controller.signal);
    },
    [restartSlowScanWindow, listDirectory],
  );

  const land = useCallback(
    (
      path: string | undefined,
      options: { closeEditor: boolean; announce: boolean; fallbackToDefault?: boolean },
    ) => {
      const { seq, scan } = launchListing(path);
      setLoading(true);
      if (options.announce) setError(null);
      const settle = (): void => {
        setLoading(false);
        if (options.closeEditor) {
          setPathDraft(null);
          return;
        }
        setError(null);
      };

      scan.then(
        (target) => {
          if (seq !== requestSeq.current) return;
          if (!options.closeEditor && path !== undefined) {
            scanned.current = { directory: path, landed: target.path };
          }
          let landed = false;
          const landSingle = (): void => {
            if (landed || seq !== requestSeq.current) return;
            landed = true;
            setParent(target);
            setActiveFolder(null);
            setChild(null);
            settle();
          };
          if (displayCrumbs(target, "").length < 2) {
            landSingle();
            return;
          }
          const parentCrumb = target.crumbs.at(-2);
          if (parentCrumb === undefined) {
            landSingle();
            return;
          }
          continueScan(parentCrumb.path).then(
            (parentLevel) => {
              if (seq !== requestSeq.current) return;
              const fold = (value: string): string =>
                parentLevel.separator === "\\" ? value.toLowerCase() : value;
              const match = parentLevel.entries.find(
                (entry) => entry.kind === "directory" && fold(entry.path) === fold(target.path),
              );
              if (match === undefined) {
                landSingle();
                return;
              }
              landed = true;
              setParent(parentLevel);
              setActiveFolder(match);
              setChild(target);
              settle();
            },
            () => {
              landSingle();
            },
          );
          if (options.closeEditor) window.setTimeout(landSingle, PARENT_LEG_WAIT_MS);
        },
        (reason: unknown) => {
          if (seq !== requestSeq.current) return;
          if (options.fallbackToDefault && path !== undefined) {
            land(undefined, {
              closeEditor: options.closeEditor,
              announce: options.announce,
              fallbackToDefault: false,
            });
            return;
          }
          setLoading(false);
          if (options.announce) {
            setError(reason instanceof Error ? reason.message : String(reason));
          }
        },
      );
    },
    [launchListing, continueScan],
  );

  const navigate = useCallback(
    (path?: string, fallbackToDefault = false) => {
      setFilterQuery("");
      lastClickedPath.current = null;
      land(path, { closeEditor: true, announce: true, fallbackToDefault });
    },
    [land],
  );

  const browseLeftFolder = useCallback(
    (entry: FilePickerEntry) => {
      const { seq, scan } = launchListing(entry.path);
      setPathDraft(null);
      setFilterQuery("");
      lastClickedPath.current = null;
      setActiveFolder(entry);
      setChild(null);
      setLoading(true);
      setError(null);
      scan.then(
        (next) => {
          if (seq !== requestSeq.current) return;
          setChild(next);
          setLoading(false);
        },
        (reason: unknown) => {
          if (seq !== requestSeq.current) return;
          setLoading(false);
          setError(reason instanceof Error ? reason.message : String(reason));
          setActiveFolder(null);
        },
      );
    },
    [launchListing],
  );

  const advanceRightFolder = useCallback(
    (entry: FilePickerEntry) => {
      if (child === null) return;
      setParent(child);
      browseLeftFolder(entry);
    },
    [child, browseLeftFolder],
  );

  const cancelPathEdit = useCallback(() => {
    supersede();
    setLoading(false);
    setPathDraft(null);
    setError(null);
    if (child === null) setActiveFolder(null);
    if (parent === null) navigate(workspacePath, true);
  }, [supersede, child, parent, navigate, workspacePath]);

  // Reset picker state on open/close edge.
  useEffect(() => {
    commitController.current?.abort();
    commitController.current = null;
    setCommitting(false);
    if (request !== null) {
      setParent(null);
      setActiveFolder(null);
      setChild(null);
      setError(null);
      setPathDraft(null);
      setFilterQuery("");
      setShowHidden(false);
      setSelectedMap(new Map());
      lastClickedPath.current = null;
      scanned.current = null;
      previewSuspended.current = false;
      navigate(request.kind === "directory" ? request.initialPath : request.workspacePath, true);
      return;
    }
    supersede();
    setLoading(false);
    setError(null);
    setPathDraft(null);
    setFilterQuery("");
    setSelectedMap(new Map());
  }, [request, navigate, supersede]);

  useEffect(() => {
    if (!loading) {
      setSlowScan(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setSlowScan(true);
    }, SLOW_SCAN_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [loading, scanWindow]);

  // Debounced draft-following preview when typing a path into the path editor.
  useEffect(() => {
    if (pathDraft === null) return;
    const timer = window.setTimeout(() => {
      if (previewSuspended.current) return;
      const current = viewRef.current.child ?? viewRef.current.parent;
      if (current === null) return;
      const { directory, tail } = readDraft(current, pathDraft, scanned.current);
      if (directory === null || tail !== null) return;
      land(directory, { closeEditor: false, announce: false });
    }, DRAFT_PREVIEW_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [pathDraft, land]);

  const currentListing = child ?? parent;
  const typedPrefix =
    currentListing === null || pathDraft === null
      ? null
      : readDraft(currentListing, pathDraft, scanned.current).tail;
  const crumbs = useMemo(
    () => (currentListing === null ? [] : displayCrumbs(currentListing, t("home"))),
    [currentListing, t],
  );
  const crumbTail = crumbs.at(-1)?.path;

  useEffect(() => {
    const trail = crumbTrailRef.current;
    if (trail !== null) trail.scrollLeft = trail.scrollWidth;
  }, [crumbTail]);

  const childPath = child?.path;
  useEffect(() => {
    const row = millerRowRef.current;
    if (row !== null && childPath !== undefined) row.scrollLeft = row.scrollWidth;
  }, [childPath]);

  const selectedEntries = useMemo(() => [...selectedMap.values()], [selectedMap]);
  const selectedPaths = useMemo(() => new Set(selectedMap.keys()), [selectedMap]);

  const toggleEntry = useCallback(
    (entry: FilePickerEntry, visible: readonly FilePickerEntry[], shiftKey: boolean) => {
      if (!isSelectableEntry(entry, imagesOnly, directoryOnly)) return;
      setError(null);
      if (directoryOnly) {
        setSelectedMap((prev) => {
          if (prev.has(entry.path)) return new Map();
          return new Map([[entry.path, entry]]);
        });
        return;
      }
      if (entry.kind === "file" && shiftKey && lastClickedPath.current !== null) {
        const startIndex = visible.findIndex((item) => item.path === lastClickedPath.current);
        const endIndex = visible.findIndex((item) => item.path === entry.path);
        if (startIndex !== -1 && endIndex !== -1) {
          const [lo, hi] = startIndex < endIndex ? [startIndex, endIndex] : [endIndex, startIndex];
          setSelectedMap((prev) => {
            const next = new Map(prev);
            for (let i = lo; i <= hi; i += 1) {
              const candidate = visible[i];
              if (
                candidate !== undefined &&
                candidate.kind === "file" &&
                isSelectableEntry(candidate, imagesOnly, false)
              ) {
                next.set(candidate.path, candidate);
              }
            }
            return next;
          });
          lastClickedPath.current = entry.path;
          return;
        }
      }
      setSelectedMap((prev) => {
        const next = new Map(prev);
        if (next.has(entry.path)) {
          next.delete(entry.path);
        } else {
          next.set(entry.path, entry);
        }
        return next;
      });
      if (entry.kind === "file") {
        lastClickedPath.current = entry.path;
      }
    },
    [imagesOnly, directoryOnly],
  );

  const removeSelected = useCallback((path: string) => {
    setSelectedMap((prev) => {
      if (!prev.has(path)) return prev;
      const next = new Map(prev);
      next.delete(path);
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedMap(new Map());
    lastClickedPath.current = null;
  }, []);

  const runCommit = useCallback(
    (entries: readonly FilePickerEntry[]) => {
      if (request === null || request.kind !== "composer" || entries.length === 0 || committing)
        return;
      commitController.current?.abort();
      const controller = new AbortController();
      commitController.current = controller;
      setCommitting(true);
      setError(null);
      void onCommit(request, entries, controller.signal).then(
        (result) => {
          if (commitController.current !== controller) return;
          commitController.current = null;
          setCommitting(false);
          if (!result.ok && result.error !== undefined) {
            setError(result.error);
          }
        },
        (reason: unknown) => {
          if (commitController.current !== controller) return;
          commitController.current = null;
          setCommitting(false);
          setError(reason instanceof Error ? reason.message : String(reason));
        },
      );
    },
    [request, committing, onCommit],
  );

  const targetDirectoryPath = directoryOnly
    ? (selectedEntries[0]?.path ?? currentListing?.path ?? null)
    : null;

  const handleConfirm = useCallback(() => {
    if (request !== null && request.kind === "directory") {
      if (targetDirectoryPath !== null) {
        onCommitDirectory?.(request, targetDirectoryPath);
      }
      return;
    }
    runCommit(selectedEntries);
  }, [request, targetDirectoryPath, onCommitDirectory, runCommit, selectedEntries]);

  const handleQuickConfirmFile = useCallback(
    (entry: FilePickerEntry) => {
      runCommit([entry]);
    },
    [runCommit],
  );

  const dismiss = useCallback(() => {
    if (committing) return;
    onClose();
  }, [committing, onClose]);

  if (!open || request === null) return null;

  const title =
    request.kind === "directory"
      ? (request.title ?? t("titleDirectory"))
      : imagesOnly
        ? t("titleImages")
        : t("title");
  const twoPane = activeFolder !== null;
  const draftPending = pathDraft !== null;
  const homePath = currentListing?.home;
  const currentPath = currentListing?.path;
  const showWorkspaceBtn = workspacePath !== undefined && workspacePath !== "";
  const showHomeBtn = homePath !== undefined && homePath !== "" && homePath !== workspacePath;
  const canConfirm = directoryOnly
    ? targetDirectoryPath !== null && !committing
    : selectedEntries.length > 0 && !committing;
  const confirmLabel = directoryOnly
    ? t("confirmDirectory")
    : committing
      ? t("confirming")
      : selectedEntries.length > 0
        ? formatMessage(t("confirmCount"), { count: selectedEntries.length })
        : t("confirm");

  return (
    <Modal open={open} onClose={dismiss} title={title} className="dsh-fp-dialog" headless>
      <div
        className="dsh-fp-scope"
        onKeyDown={(event) => {
          if (event.key === "Escape" && pathDraft !== null) {
            event.stopPropagation();
            cancelPathEdit();
            window.setTimeout(() => {
              editZoneRef.current?.focus();
            }, 0);
            return;
          }
          if (
            event.key === "Enter" &&
            !composingRef.current &&
            pathDraft === null &&
            !(event.target instanceof HTMLInputElement) &&
            !(event.target instanceof HTMLButtonElement) &&
            canConfirm
          ) {
            event.preventDefault();
            handleConfirm();
          }
        }}
        onBlur={(event) => {
          if (pathDraft === null || !document.hasFocus()) return;
          const card = event.currentTarget.closest('[role="dialog"]');
          if (
            card === null ||
            (event.relatedTarget instanceof Node && card.contains(event.relatedTarget))
          )
            return;
          cancelPathEdit();
        }}
      >
        <div className="dsh-fp-header">
          <div className="dsh-fp-title-row">
            <h2 className="dsh-fp-title">{title}</h2>
            {(showWorkspaceBtn || showHomeBtn) && (
              <div className="dsh-fp-shortcuts">
                {showWorkspaceBtn && (
                  <button
                    type="button"
                    className="dsh-fp-shortcut-btn"
                    data-active={currentPath === workspacePath ? "true" : undefined}
                    disabled={committing}
                    onClick={() => {
                      navigate(workspacePath);
                    }}
                  >
                    {t("workspace")}
                  </button>
                )}
                {showHomeBtn && (
                  <button
                    type="button"
                    className="dsh-fp-shortcut-btn"
                    data-active={currentPath === homePath ? "true" : undefined}
                    disabled={committing}
                    onClick={() => {
                      navigate(homePath);
                    }}
                  >
                    {t("home")}
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="dsh-fp-nav-row">
            <div className="dsh-fp-crumb-bar">
              {pathDraft === null ? (
                <>
                  <span className="dsh-fp-crumb-trail" role="navigation" ref={crumbTrailRef}>
                    {crumbs.map((crumb, index) => (
                      <span key={crumb.path} className="dsh-fp-crumb-seat">
                        {index > 0 && (
                          <IconChevronRightOutlineRegular
                            size={12}
                            className="dsh-fp-crumb-chevron"
                          />
                        )}
                        <button
                          type="button"
                          className="dsh-fp-crumb"
                          disabled={committing}
                          onClick={() => {
                            navigate(crumb.path);
                          }}
                        >
                          {crumb.name}
                        </button>
                      </span>
                    ))}
                  </span>
                  <button
                    type="button"
                    className="dsh-fp-edit-zone"
                    aria-label={t("editPath")}
                    title={t("editPath")}
                    disabled={committing}
                    ref={editZoneRef}
                    onClick={() => {
                      supersede();
                      setLoading(false);
                      previewSuspended.current = false;
                      if (currentListing === null) {
                        setPathDraft("");
                        return;
                      }
                      setPathDraft(levelDirectory(currentListing));
                    }}
                  >
                    <IconEditOutlineRegular size={14} className="dsh-fp-edit-glyph" />
                  </button>
                </>
              ) : (
                <input
                  className="dsh-fp-path-input"
                  value={pathDraft}
                  aria-label={t("editPath")}
                  autoFocus
                  ref={pathInputRef}
                  disabled={committing}
                  onChange={(event) => {
                    supersede();
                    setLoading(false);
                    previewSuspended.current = false;
                    setPathDraft(event.target.value);
                  }}
                  onCompositionStart={() => {
                    composingRef.current = true;
                  }}
                  onCompositionEnd={() => {
                    composingRef.current = false;
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !composingRef.current) {
                      event.preventDefault();
                      if (pathDraft.trim() !== "") {
                        previewSuspended.current = true;
                        navigate(pathDraft);
                      }
                    }
                  }}
                />
              )}
            </div>

            <div className="dsh-fp-filter-box">
              <IconSearchOutlineRegular size={13} />
              <input
                type="text"
                className="dsh-fp-filter-input"
                value={filterQuery}
                placeholder={t("filterPlaceholder")}
                aria-label={t("filterPlaceholder")}
                disabled={committing}
                onChange={(event) => {
                  setFilterQuery(event.target.value);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Escape" && filterQuery !== "") {
                    event.stopPropagation();
                    setFilterQuery("");
                  }
                }}
              />
              {filterQuery !== "" && (
                <button
                  type="button"
                  className="dsh-fp-filter-clear"
                  aria-label={t("clearFilter")}
                  onClick={() => {
                    setFilterQuery("");
                  }}
                >
                  <IconCloseOutlineRegular size={11} />
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="dsh-fp-content">
          <div className="dsh-fp-miller-row" ref={millerRowRef}>
            {parent !== null && (
              <MillerColumn
                columnId="left"
                entries={parent.entries}
                activeFolderPath={activeFolder?.path ?? null}
                selectedPaths={selectedPaths}
                imagesOnly={imagesOnly}
                directoryOnly={directoryOnly}
                busy={committing}
                showHidden={showHidden}
                pathPrefix={child === null ? typedPrefix : null}
                filterQuery={child === null ? filterQuery : ""}
                pathEditing={draftPending}
                onBrowseFolder={browseLeftFolder}
                onToggleEntry={toggleEntry}
                onQuickConfirmFile={handleQuickConfirmFile}
                t={t}
              />
            )}
            {twoPane && <span className="dsh-fp-divider" />}
            {twoPane && child !== null && (
              <MillerColumn
                columnId="right"
                entries={child.entries}
                activeFolderPath={null}
                selectedPaths={selectedPaths}
                imagesOnly={imagesOnly}
                directoryOnly={directoryOnly}
                busy={committing}
                showHidden={showHidden}
                pathPrefix={typedPrefix}
                filterQuery={filterQuery}
                pathEditing={draftPending}
                onBrowseFolder={advanceRightFolder}
                onToggleEntry={toggleEntry}
                onQuickConfirmFile={handleQuickConfirmFile}
                t={t}
              />
            )}
          </div>
          {loading && slowScan && (
            <div className="dsh-fp-status dsh-fp-loading-float" role="status">
              {t("loading")}
            </div>
          )}
          {(parent?.truncated === true || child?.truncated === true) && (
            <div className="dsh-fp-status" role="status">
              {t("truncated")}
            </div>
          )}
          {error !== null && (
            <div className="dsh-fp-error" role="alert">
              {error}
            </div>
          )}
        </div>

        {selectedEntries.length > 0 && (
          <div
            className="dsh-fp-tray"
            aria-label={formatMessage(t("selectedCount"), { count: selectedEntries.length })}
          >
            <div className="dsh-fp-tray-chips">
              {selectedEntries.map((entry) => (
                <span key={entry.path} className="dsh-fp-chip" title={entry.path}>
                  {entry.kind === "directory" ? (
                    <IconFolderCloseRegular size={13} className="dsh-fp-row-icon" />
                  ) : (
                    <FileTypeIcon path={entry.name} size={13} className="dsh-fp-row-icon" />
                  )}
                  <span className="dsh-fp-chip-name">
                    {entry.kind === "directory" ? `${entry.name}/` : entry.name}
                  </span>
                  <button
                    type="button"
                    className="dsh-fp-chip-remove"
                    aria-label={formatMessage(t("removeSelection"), { name: entry.name })}
                    disabled={committing}
                    onClick={() => {
                      removeSelected(entry.path);
                    }}
                  >
                    <IconCloseOutlineRegular size={11} />
                  </button>
                </span>
              ))}
            </div>
            {selectedEntries.length > 1 && (
              <button
                type="button"
                className="dsh-fp-tray-clear"
                disabled={committing}
                onClick={clearSelection}
              >
                {t("clearSelection")}
              </button>
            )}
          </div>
        )}

        <div className="dsh-fp-footer">
          <button
            type="button"
            className="dsh-fp-show-hidden"
            aria-pressed={showHidden}
            disabled={committing}
            onMouseDown={
              draftPending
                ? (event) => {
                    event.preventDefault();
                  }
                : undefined
            }
            onClick={() => {
              setShowHidden((prev) => !prev);
            }}
          >
            {t("showHidden")}
            {showHidden && <IconCheckOutlineRegular size={14} />}
          </button>
          {imagesOnly && <span className="dsh-fp-hint">{t("imagesOnlyHint")}</span>}
          <span className="dsh-fp-footer-gap" />
          <Button
            variant="outline"
            className="dsh-fp-footer-action"
            disabled={committing}
            onClick={dismiss}
          >
            {t("cancel")}
          </Button>
          <Button
            variant="primary"
            className="dsh-fp-footer-action"
            disabled={!canConfirm}
            onClick={handleConfirm}
          >
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

export interface ComposerProbeInjected {
  readonly attachComposerCard: (card: Element, sessionId: SessionId) => () => void;
}

export type ComposerProbeProps = PropsRuntime<"conversation.input.overlay"> &
  InjectFace<ComposerProbeInjected>;

/** Renderless per-composer anchor that intercepts `<input type="file">` clicks inside its card. */
export function ComposerFilePickerProbe({ sessionId, attachComposerCard }: ComposerProbeProps) {
  const probeRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const card = probeRef.current?.closest("[data-composer-card]");
    if (card === null || card === undefined) return;
    return attachComposerCard(card, sessionId);
  }, [attachComposerCard, sessionId]);
  return <span ref={probeRef} hidden />;
}

export interface FilePickerOverlayInjected {
  readonly controller: FilePickerController;
  readonly translate: (
    key: FilePickerLocaleKey,
    params?: Record<string, string | number>,
  ) => string;
}

export type FilePickerOverlayProps = PropsRuntime<"shell.overlay"> &
  InjectFace<FilePickerOverlayInjected>;

/** Root overlay host subscribing to `FilePickerController` and rendering `FilePickerDialog`. */
export function FilePickerOverlay({ controller, translate }: FilePickerOverlayProps) {
  const request = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  return (
    <FilePickerDialog
      request={request}
      listDirectory={controller.listDirectory}
      onCommit={(req, entries, signal) => controller.commit(req, entries, signal)}
      onCommitDirectory={(req, dirPath) => controller.commitDirectory(req, dirPath)}
      onClose={() => {
        controller.close();
      }}
      t={translate}
    />
  );
}
