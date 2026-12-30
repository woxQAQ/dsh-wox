/**
 * Shared virtualized multi-file Forge diff view used by:
 * 1. Session right-sidebar Forge Changes tab (`ForgeChangesTab`, local & PR diffs)
 * 2. Pull Request Review page & right-sidebar PR review tab (`review-bridge`)
 *
 * Uses a single `VirtualDiffView` across all files with a compacted directory
 * `FileTree`, pinned active-file header bar, scope/base/commit/layer controls,
 * gap expansion, local stage/unstage/restore (+ undo), viewed marks, and gutter
 * line-range commenting.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  Button,
  FileTypeIcon,
  IconBranchOutlineRegular,
  IconCheckCircleOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronsUpDownOutlineRegular,
  IconCompareSplitOutlineRegular,
  IconCopyOutlineRegular,
  IconInspectOutlineRegular,
  IconNowrapFillRegular,
  IconPlusOutlineRegular,
  IconRefreshOutlineRegular,
  IconSearchOutlineRegular,
  IconWorkspaceTreeOutlineRegular,
  IconWrapFillRegular,
  Menu,
  Modal,
  Tooltip,
  languageForPath,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { RemoteResult } from "@deepseek-ai/dsh-typert-protocol";
import type { DiffFastConfig } from "../../types.ts";
import {
  buildFlatDiffModel,
  matchesHunks,
  revealGap,
  textLines,
  type DiffFileSectionInput,
  type GapExpansion,
  type GapReveal,
} from "../engine/diff-model.ts";
import { buildFileTree, filesInTreeOrder } from "../engine/file-tree.ts";
import { FileTree } from "../engine/FileTree.tsx";
import {
  VirtualDiffView,
  type DiffTranslate,
  type LineRangeSelection,
  type VirtualDiffHandle,
} from "../engine/VirtualDiffView.tsx";
import type {
  ForgeBaseBranch,
  ForgeBaseBranches,
  ForgeChangeRequestDiff,
  ForgeChangesSource,
  ForgeCommit,
  ForgeCommitList,
  ForgeCommitRange,
  ForgeDiffFile,
  ForgeLayerFilter,
  ForgeLocalCommits,
  ForgeLocalDiff,
  ForgeLocalScope,
  ForgeLocalWrite,
  ForgeLocalWriteResult,
  ForgeScopeKind,
  ForgeViewedFiles,
} from "./protocol.ts";

const GROUPED = new Intl.NumberFormat("en-US");

function readViewedMarks(key: string): Record<string, string> {
  if (key === "") return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

function writeViewedMarks(key: string, marks: Record<string, string>): void {
  if (key === "") return;
  try {
    window.localStorage.setItem(key, JSON.stringify(marks));
  } catch {
    // Ignore private-mode / quota errors.
  }
}

function isRestorable(file: ForgeDiffFile): boolean {
  if (file.submodule) return false;
  if (!file.untracked && file.status === "added") return false;
  return true;
}

function formatRangeLabel(sel: LineRangeSelection): string {
  return sel.startLine === sel.endLine
    ? `${sel.side}${sel.startLine}`
    : `${sel.side}${sel.startLine}-${sel.endLine}`;
}

export interface ForgeQuoteContext {
  readonly file: ForgeDiffFile | undefined;
  readonly selection: LineRangeSelection;
  readonly body: string;
  readonly headSha: string | null;
  readonly commits: ForgeCommitRange | null;
}

/** Transport abstraction separating Session-bound RPC from PR Review detail RPC. */
export interface ForgeChangesTransport {
  readonly localDiff?: (
    scope: ForgeLocalScope,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<ForgeLocalDiff>>;
  readonly localWrite?: (write: ForgeLocalWrite) => Promise<RemoteResult<ForgeLocalWriteResult>>;
  readonly diffBases?: (
    head: string | null,
    query: string,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<ForgeBaseBranches>>;
  readonly localText?: (scope: ForgeLocalScope, path: string) => Promise<RemoteResult<string>>;
  readonly localCommits?: (
    head: string | null,
    base: string | null,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<ForgeLocalCommits>>;
  readonly openLocalFile?: (path: string, worktree: string | null) => void;

  readonly changeRequestDiff: (
    url: string,
    commits: ForgeCommitRange | null,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<ForgeChangeRequestDiff>>;
  readonly changeRequestCommits: (
    url: string,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<ForgeCommitList | null>>;
  readonly changeRequestText: (
    url: string,
    commit: string,
    path: string,
  ) => Promise<RemoteResult<string>>;
  readonly changeRequestViewed: (
    url: string,
    headSha: string,
    fresh: boolean,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<ForgeViewedFiles | null>>;
  readonly setFileViewed: (
    url: string,
    request: { readonly path: string; readonly viewed: boolean; readonly headSha: string },
  ) => Promise<RemoteResult<void>>;
  readonly submitReview: (url: string, request: unknown) => Promise<RemoteResult<unknown>>;

  readonly quoteComment: (ctx: ForgeQuoteContext) => boolean | Promise<boolean>;
  readonly openLink: (url: string) => void;
  readonly copyPath?: ((path: string) => void) | undefined;
}

export interface ForgeChangesViewProps {
  readonly source: ForgeChangesSource;
  readonly transport: ForgeChangesTransport;
  readonly storageKey: string;
  readonly dataVariant: "forge" | "forge-review";
  readonly visible?: boolean;
  readonly toolbarRefresh?: boolean;
  readonly navPath?: string | undefined;
  readonly navRevision?: number | undefined;
  readonly controlledCommits?: ForgeCommitRange | null | undefined;
  readonly onControlledCommitsChange?: ((commits: ForgeCommitRange | null) => void) | undefined;
  readonly bindCommands?: ((commands: { readonly refresh: () => void }) => () => void) | undefined;
  readonly getConfig: () => DiffFastConfig;
  readonly subscribeConfig: (listener: () => void) => () => void;
  readonly translate: DiffTranslate;
}

type LoadedData =
  | {
      readonly kind: "local";
      readonly files: readonly ForgeDiffFile[];
      readonly base: string | null;
      readonly omitted: number;
      readonly scope: ForgeLocalScope;
      readonly worktree: string | null;
    }
  | {
      readonly kind: "change";
      readonly files: readonly ForgeDiffFile[];
      readonly headSha: string;
      readonly localAhead: number | null;
      readonly fileUrls: Readonly<Record<string, string>>;
    };

interface ToastState {
  readonly message: string;
  readonly undo?: (() => void) | undefined;
}

export function ForgeChangesView({
  source,
  transport,
  storageKey,
  dataVariant,
  visible = true,
  toolbarRefresh = true,
  navPath,
  navRevision,
  controlledCommits,
  onControlledCommitsChange,
  bindCommands,
  getConfig,
  subscribeConfig,
  translate: t,
}: ForgeChangesViewProps): ReactNode {
  const diffRef = useRef<VirtualDiffHandle>(null);

  const [config, setConfig] = useState<DiffFastConfig>(() => getConfig());
  useEffect(
    () =>
      subscribeConfig(() => {
        setConfig(getConfig());
      }),
    [getConfig, subscribeConfig],
  );

  // Defer initial fetch while hidden (e.g. PR Review starts on Summary tab).
  const [activated, setActivated] = useState(visible);
  useEffect(() => {
    if (visible) setActivated(true);
  }, [visible]);

  // View controls
  const [scopeKind, setScopeKind] = useState<ForgeScopeKind>("branch");
  const [chosenBase, setChosenBase] = useState<ForgeBaseBranch | null>(null);
  const [internalCommits, setInternalCommits] = useState<ForgeCommitRange | null>(null);
  const chosenCommits = controlledCommits !== undefined ? controlledCommits : internalCommits;
  const setChosenCommits = useCallback(
    (next: ForgeCommitRange | null) => {
      if (onControlledCommitsChange !== undefined) onControlledCommitsChange(next);
      else setInternalCommits(next);
    },
    [onControlledCommitsChange],
  );

  const [layerFilter, setLayerFilter] = useState<ForgeLayerFilter>("all");
  const [hideTests, setHideTests] = useState(false);
  const [split, setSplit] = useState(true);
  const [wrap, setWrap] = useState(true);
  const [treeOpen, setTreeOpen] = useState(true);
  const [treeFilter, setTreeFilter] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);

  // Wire external header refresh (PR Review Detail header) when provided.
  useEffect(() => {
    if (bindCommands === undefined) return;
    return bindCommands({
      refresh: () => {
        setRefreshTick((n) => n + 1);
      },
    });
  }, [bindCommands]);

  // Menus & modals
  const [scopeMenuOpen, setScopeMenuOpen] = useState(false);
  const [baseMenuOpen, setBaseMenuOpen] = useState(false);
  const [commitMenuOpen, setCommitMenuOpen] = useState(false);
  const [restoreTarget, setRestoreTarget] = useState<ForgeDiffFile | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [writing, setWriting] = useState(false);

  // Data state
  const [data, setData] = useState<LoadedData | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [bases, setBases] = useState<ForgeBaseBranches | null>(null);
  const [commitsList, setCommitsList] = useState<readonly ForgeCommit[]>([]);

  // Per-file state (collapse, gap reveals, fetched full file lines, viewed marks)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [openGaps, setOpenGaps] = useState<
    Readonly<Record<string, ReadonlyMap<number, GapReveal>>>
  >({});
  const [fileTexts, setFileTexts] = useState<
    Readonly<Record<string, readonly string[] | "loading">>
  >({});
  const [activeFilePath, setActiveFilePath] = useState<string | undefined>(undefined);

  const [viewedMarks, setViewedMarks] = useState<Record<string, string>>(() =>
    readViewedMarks(storageKey),
  );
  useEffect(() => {
    setViewedMarks(readViewedMarks(storageKey));
  }, [storageKey]);

  // Line-range selection & comment composer
  const [selection, setSelection] = useState<LineRangeSelection | null>(null);
  const [commentBody, setCommentBody] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);

  const showToast = useCallback((message: string, undo?: () => void) => {
    setToast({ message, undo });
  }, []);

  useEffect(() => {
    if (toast === null) return;
    const timer = window.setTimeout(
      () => {
        setToast(null);
      },
      toast.undo ? 6000 : 2600,
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [toast]);

  const localScope: ForgeLocalScope = useMemo(() => {
    if (scopeKind === "branch") {
      return { kind: "branch", base: chosenBase?.ref ?? null, commits: chosenCommits };
    }
    return { kind: scopeKind };
  }, [scopeKind, chosenBase, chosenCommits]);

  const sourceKey = source.kind === "local" ? "local" : `change:${source.url}`;

  // Reset per-source transient UI when switching PR URL or source kind.
  useEffect(() => {
    setData(null);
    setErrorMsg(null);
    setLoading(true);
    setCollapsed(new Set());
    setOpenGaps({});
    setFileTexts({});
    setCommitsList([]);
    setSelection(null);
    setCommentBody("");
  }, [sourceKey]);

  // Fetch diff payload whenever active and source/scope/commits/refreshTick changes.
  useEffect(() => {
    if (!activated) return;
    const controller = new AbortController();
    setLoading(true);
    setErrorMsg(null);

    const run = async (): Promise<void> => {
      if (source.kind === "local") {
        if (transport.localDiff === undefined) {
          setErrorMsg(t("status.error"));
          setLoading(false);
          return;
        }
        const res = await transport.localDiff(localScope, controller.signal);
        if (controller.signal.aborted) return;
        if (!res.ok) {
          const code: string = res.error.code;
          if (code === "forgePanel/no-fork-point") setErrorMsg(t("forge.noForkPoint"));
          else if (code === "forgePanel/base-missing") setErrorMsg(t("forge.baseMissing"));
          else if (code === "forgePanel/diff-too-large") setErrorMsg(t("forge.tooLarge"));
          else setErrorMsg(res.error.message || t("status.error"));
          setLoading(false);
          return;
        }
        setData({
          kind: "local",
          files: res.value.files,
          base: res.value.base,
          omitted: res.value.omitted,
          scope: localScope,
          worktree: res.value.worktree ?? null,
        });
        setOpenGaps({});
        setFileTexts({});
        setLoading(false);
      } else {
        const res = await transport.changeRequestDiff(source.url, chosenCommits, controller.signal);
        if (controller.signal.aborted) return;
        if (!res.ok) {
          setErrorMsg(res.error.message || t("status.error"));
          setLoading(false);
          return;
        }
        setData({
          kind: "change",
          files: res.value.files,
          headSha: res.value.headSha,
          localAhead: res.value.localAhead,
          fileUrls: res.value.fileUrls,
        });
        setOpenGaps({});
        setFileTexts({});
        setLoading(false);

        // Sync host viewed marks in background when provider supports them.
        void transport
          .changeRequestViewed(source.url, res.value.headSha, false, controller.signal)
          .then((viewedRes) => {
            if (controller.signal.aborted || !viewedRes.ok || viewedRes.value === null) return;
            setViewedMarks((prev) => ({ ...prev, ...viewedRes.value!.files }));
          });
      }
    };

    void run();
    return () => {
      controller.abort();
    };
  }, [activated, source, transport, localScope, chosenCommits, refreshTick, t]);

  // Load available base branches when opening the base picker.
  useEffect(() => {
    if (!baseMenuOpen || source.kind !== "local" || transport.diffBases === undefined) return;
    const controller = new AbortController();
    void transport.diffBases(null, "", controller.signal).then((res) => {
      if (!controller.signal.aborted && res.ok) setBases(res.value);
    });
    return () => {
      controller.abort();
    };
  }, [baseMenuOpen, source.kind, transport]);

  // Load commits list when opening the commit picker.
  useEffect(() => {
    if (!commitMenuOpen) return;
    const controller = new AbortController();
    if (source.kind === "local") {
      if (transport.localCommits === undefined) return;
      void transport.localCommits(null, chosenBase?.ref ?? null, controller.signal).then((res) => {
        if (!controller.signal.aborted && res.ok) setCommitsList(res.value.commits);
      });
    } else {
      void transport.changeRequestCommits(source.url, controller.signal).then((res) => {
        if (!controller.signal.aborted && res.ok && res.value !== null)
          setCommitsList(res.value.commits);
      });
    }
    return () => {
      controller.abort();
    };
  }, [commitMenuOpen, source, transport, chosenBase]);

  // Jump to navigated file path if navigation params specify one.
  useEffect(() => {
    if (navPath !== undefined && data !== null) {
      requestAnimationFrame(() => {
        diffRef.current?.scrollToFile(navPath);
      });
    }
  }, [navPath, navRevision, data]);

  const allFiles = data?.files ?? [];

  // Apply layer filter + hideTests.
  const filteredFiles = useMemo(() => {
    return allFiles.filter((file) => {
      if (hideTests && file.layer === "test") return false;
      if (layerFilter !== "all" && file.layer !== layerFilter) return false;
      return true;
    });
  }, [allFiles, hideTests, layerFilter]);

  // Build compacted directory-first tree and align diff order with tree order.
  const fileTree = useMemo(() => buildFileTree(filteredFiles), [filteredFiles]);
  const visibleFiles = useMemo(() => filesInTreeOrder(fileTree), [fileTree]);

  const viewedPaths = useMemo(() => {
    const set = new Set<string>();
    for (const file of visibleFiles) {
      if (viewedMarks[file.path] === file.digest) set.add(file.path);
    }
    return set;
  }, [visibleFiles, viewedMarks]);

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of visibleFiles) {
      additions += file.additions;
      deletions += file.deletions;
    }
    return { additions, deletions, viewedCount: viewedPaths.size };
  }, [visibleFiles, viewedPaths]);

  // Project all visible files (in tree order) into ONE unified FlatDiffModel.
  const model = useMemo(() => {
    const sections: DiffFileSectionInput[] = visibleFiles.map((file) => {
      const isViewed = viewedPaths.has(file.path);
      const isCollapsed = collapsed.has(file.path) || (isViewed && !collapsed.has(`!${file.path}`));
      const textEntry = fileTexts[file.path];
      const notices: { kind: "info" | "warning"; text: string }[] = [];
      if (file.binary) notices.push({ kind: "info", text: t("status.binary") });
      else if (file.oversized) notices.push({ kind: "warning", text: t("status.oversized") });

      return {
        key: `${file.path}:${file.digest}`,
        path: file.path,
        display: file.path,
        previousPath: file.previousPath,
        status: file.status,
        binary: file.binary,
        oversized: file.oversized,
        untracked: file.untracked,
        submodule: file.submodule,
        additions: file.additions,
        deletions: file.deletions,
        hunks: file.hunks,
        language: languageForPath(file.path),
        showHeader: true,
        expanded: !isCollapsed,
        fullLines: Array.isArray(textEntry) ? textEntry : undefined,
        loadingText: textEntry === "loading",
        openGaps: openGaps[file.path],
        showGaps: !file.binary && !file.oversized && file.hunks.length > 0,
        notices,
        meta: file,
      };
    });
    return buildFlatDiffModel(sections, split);
  }, [visibleFiles, viewedPaths, collapsed, fileTexts, openGaps, split, t]);

  const toggleFileExpanded = useCallback(
    (file: ForgeDiffFile) => {
      const isViewed = viewedMarks[file.path] === file.digest;
      setCollapsed((prev) => {
        const next = new Set(prev);
        const currentlyCollapsed = next.has(file.path) || (isViewed && !next.has(`!${file.path}`));
        if (currentlyCollapsed) {
          next.delete(file.path);
          if (isViewed) next.add(`!${file.path}`);
        } else {
          next.add(file.path);
          next.delete(`!${file.path}`);
        }
        return next;
      });
    },
    [viewedMarks],
  );

  const anyExpanded = useMemo(
    () =>
      visibleFiles.some((file) => {
        const isViewed = viewedPaths.has(file.path);
        return !(collapsed.has(file.path) || (isViewed && !collapsed.has(`!${file.path}`)));
      }),
    [visibleFiles, viewedPaths, collapsed],
  );

  const toggleExpandAll = useCallback(() => {
    if (anyExpanded) {
      setCollapsed(new Set(visibleFiles.map((f) => f.path)));
    } else {
      setCollapsed(new Set(visibleFiles.map((f) => `!${f.path}`)));
    }
  }, [anyExpanded, visibleFiles]);

  const toggleViewed = useCallback(
    (file: ForgeDiffFile) => {
      const nextViewed = viewedMarks[file.path] !== file.digest;
      const nextMarks = { ...viewedMarks };
      if (nextViewed) nextMarks[file.path] = file.digest;
      else delete nextMarks[file.path];
      setViewedMarks(nextMarks);
      writeViewedMarks(storageKey, nextMarks);

      // Collapse when marked viewed, expand when cleared.
      setCollapsed((prev) => {
        const next = new Set(prev);
        if (nextViewed) {
          next.delete(`!${file.path}`);
        } else {
          next.delete(file.path);
        }
        return next;
      });

      if (data?.kind === "change" && source.kind === "change") {
        void transport.setFileViewed(source.url, {
          path: file.path,
          viewed: nextViewed,
          headSha: data.headSha,
        });
      }
    },
    [viewedMarks, storageKey, data, source, transport],
  );

  const handleExpandGap = useCallback(
    (filePath: string, gapIndex: number, expansion: GapExpansion) => {
      const file = visibleFiles.find((f) => f.path === filePath);
      if (file === undefined || data === null) return;

      setOpenGaps((prev) => ({
        ...prev,
        [filePath]: revealGap(prev[filePath], gapIndex, expansion),
      }));

      if (fileTexts[filePath] !== undefined) return;
      setFileTexts((prev) => ({ ...prev, [filePath]: "loading" }));

      const readPromise =
        data.kind === "local"
          ? transport.localText?.(data.scope, filePath)
          : source.kind === "change"
            ? transport.changeRequestText(source.url, data.headSha, filePath)
            : undefined;

      if (readPromise === undefined) return;
      void readPromise.then((res) => {
        if (!res.ok) {
          setFileTexts((prev) => {
            const copy = { ...prev };
            delete copy[filePath];
            return copy;
          });
          showToast(t("comment.failed", { message: res.error.message }));
          return;
        }
        const parsedLines = textLines(res.value);
        if (!matchesHunks(parsedLines, file.hunks)) {
          setFileTexts((prev) => {
            const copy = { ...prev };
            delete copy[filePath];
            return copy;
          });
          return;
        }
        setFileTexts((prev) => ({ ...prev, [filePath]: parsedLines }));
      });
    },
    [visibleFiles, data, fileTexts, source, transport, showToast, t],
  );

  const runLocalWrite = useCallback(
    async (kind: "stage" | "unstage" | "restore", filesToWrite: readonly ForgeDiffFile[]) => {
      if (writing || filesToWrite.length === 0 || transport.localWrite === undefined) return;
      setWriting(true);
      try {
        let payload: ForgeLocalWrite;
        if (kind === "stage") {
          payload = {
            kind: "stage",
            files: filesToWrite.map((f) => ({ path: f.path, digest: f.digest })),
          };
        } else if (kind === "unstage") {
          const paths = filesToWrite.flatMap((f) =>
            f.previousPath !== null ? [f.previousPath, f.path] : [f.path],
          );
          payload = { kind: "unstage", paths };
        } else {
          payload = {
            kind: "restore",
            files: filesToWrite.map((f) => ({ path: f.path, digest: f.digest })),
          };
        }

        const res = await transport.localWrite(payload);
        if (!res.ok) {
          showToast(t("comment.failed", { message: res.error.message }));
          return;
        }

        const undoTree = res.value.undo;
        const affectedPaths = filesToWrite.flatMap((f) =>
          f.previousPath !== null ? [f.previousPath, f.path] : [f.path],
        );
        if (undoTree !== null && (kind === "stage" || kind === "unstage")) {
          const writeFn = transport.localWrite;
          showToast(kind === "stage" ? t("file.stage") : t("file.unstage"), () => {
            void writeFn({ kind: "reindex", tree: undoTree, paths: affectedPaths }).then(() => {
              setRefreshTick((n) => n + 1);
            });
          });
        }
        setRefreshTick((n) => n + 1);
      } finally {
        setWriting(false);
      }
    },
    [writing, transport, showToast, t],
  );

  const handleSelectLine = useCallback(
    (filePath: string, side: "L" | "R", lineNo: number, extend: boolean) => {
      if (commentBusy) return;
      setSelection((prev) => {
        if (extend && prev !== null && prev.filePath === filePath && prev.side === side) {
          return {
            filePath,
            side,
            startLine: Math.min(prev.startLine, lineNo),
            endLine: Math.max(prev.endLine, lineNo),
          };
        }
        return { filePath, side, startLine: lineNo, endLine: lineNo };
      });
    },
    [commentBusy],
  );

  const handleQuoteComment = useCallback(async () => {
    if (selection === null || commentBody.trim() === "") return;
    const file = visibleFiles.find((f) => f.path === selection.filePath);
    setCommentBusy(true);
    try {
      const ok = await transport.quoteComment({
        file,
        selection,
        body: commentBody,
        headSha: data?.kind === "change" ? data.headSha : null,
        commits: chosenCommits,
      });
      if (ok) {
        showToast(t("comment.quoted"));
        setSelection(null);
        setCommentBody("");
      } else {
        showToast(t("comment.failed", { message: "Session input unavailable" }));
      }
    } finally {
      setCommentBusy(false);
    }
  }, [selection, commentBody, visibleFiles, transport, data, chosenCommits, showToast, t]);

  const handlePublishComment = useCallback(async () => {
    if (
      selection === null ||
      commentBody.trim() === "" ||
      data?.kind !== "change" ||
      source.kind !== "change"
    )
      return;
    setCommentBusy(true);
    try {
      const res = await transport.submitReview(source.url, {
        kind: "comment",
        headSha: data.headSha,
        comment: {
          path: selection.filePath,
          side: selection.side,
          startLine: selection.startLine,
          endLine: selection.endLine,
          body: commentBody.trim(),
        },
      });
      if (!res.ok) {
        showToast(t("comment.failed", { message: res.error.message }));
        return;
      }
      showToast(t("comment.published"));
      setSelection(null);
      setCommentBody("");
    } finally {
      setCommentBusy(false);
    }
  }, [selection, commentBody, data, source, transport, showToast, t]);

  const handleSelectTreeFile = useCallback((path: string) => {
    diffRef.current?.scrollToFile(path);
  }, []);

  const handleRootKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const targetEl = event.target as HTMLElement | null;
      if (targetEl?.closest('input, textarea, select, [contenteditable="true"]') !== null) return;
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;

      if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (visibleFiles.length === 0) return;
        event.preventDefault();
        const curPath = diffRef.current?.getActiveFilePath();
        const curIdx = Math.max(
          0,
          visibleFiles.findIndex((f) => f.path === curPath),
        );
        const nextIdx = curIdx + (event.key === "ArrowRight" ? 1 : -1);
        const nextFile = visibleFiles[nextIdx];
        if (nextFile !== undefined) diffRef.current?.scrollToFile(nextFile.path);
      } else if (event.key.toLowerCase() === "v") {
        const curPath = diffRef.current?.getActiveFilePath();
        const curFile = visibleFiles.find((f) => f.path === curPath) ?? visibleFiles[0];
        if (curFile !== undefined) {
          event.preventDefault();
          toggleViewed(curFile);
        }
      }
    },
    [visibleFiles, toggleViewed],
  );

  const writeSide =
    data?.kind === "local" && transport.localWrite !== undefined
      ? data.scope.kind === "unstaged"
        ? "unstaged"
        : data.scope.kind === "staged"
          ? "staged"
          : undefined
      : undefined;

  const renderFileHeader = useCallback(
    (section: DiffFileSectionInput, _pinned: boolean): ReactNode => {
      const file = section.meta as ForgeDiffFile;
      const isViewed = viewedMarks[file.path] === file.digest;
      const badge = file.untracked
        ? t("file.badge.untracked")
        : file.submodule
          ? t("file.badge.submodule")
          : file.status === "added"
            ? t("file.badge.added")
            : file.status === "deleted"
              ? t("file.badge.deleted")
              : file.status === "renamed"
                ? t("file.badge.renamed")
                : "";
      const hostFileUrl = data?.kind === "change" ? data.fileUrls[file.path] : undefined;

      return (
        <div className="dsh-diff-file-header">
          <button
            type="button"
            className="dsh-diff-file-path-btn"
            title={file.previousPath ? `${file.previousPath} → ${file.path}` : file.path}
            aria-expanded={section.expanded}
            onClick={() => {
              toggleFileExpanded(file);
            }}
          >
            <IconChevronDownOutlineRegular
              size={14}
              className={`dsh-diff-chevron${section.expanded ? "" : " dsh-diff-chevron-collapsed"}`}
            />
            <FileTypeIcon path={file.path} size={15} />
            <span className="dsh-diff-file-path-text">{file.path}</span>
          </button>

          {badge !== "" && <span className="dsh-diff-badge">{badge}</span>}

          {!file.binary && (
            <span className="dsh-diff-counts">
              <span className="dsh-diff-added">+{GROUPED.format(file.additions)}</span>
              <span className="dsh-diff-deleted">−{GROUPED.format(file.deletions)}</span>
            </span>
          )}

          {writeSide === "unstaged" && (
            <span className="dsh-diff-tools">
              {isRestorable(file) && (
                <Tooltip label={t("file.restore")} side="bottom" delayMs={400}>
                  <button
                    type="button"
                    className="dsh-diff-select-chip"
                    disabled={writing}
                    onClick={() => {
                      setRestoreTarget(file);
                    }}
                  >
                    {t("file.restore")}
                  </button>
                </Tooltip>
              )}
              <Tooltip label={t("file.stage")} side="bottom" delayMs={400}>
                <button
                  type="button"
                  className="dsh-diff-icon-btn"
                  aria-label={t("file.stage")}
                  disabled={writing}
                  onClick={() => {
                    void runLocalWrite("stage", [file]);
                  }}
                >
                  <IconPlusOutlineRegular />
                </button>
              </Tooltip>
            </span>
          )}

          {writeSide === "staged" && (
            <button
              type="button"
              className="dsh-diff-select-chip"
              disabled={writing}
              onClick={() => {
                void runLocalWrite("unstage", [file]);
              }}
            >
              {t("file.unstage")}
            </button>
          )}

          <button
            type="button"
            className="dsh-diff-viewed-chip"
            data-checked={isViewed ? "" : undefined}
            onClick={() => {
              toggleViewed(file);
            }}
          >
            <IconCheckCircleOutlineRegular size={12} />
            <span>{t("file.viewed")}</span>
          </button>

          <span className="dsh-diff-tools">
            <Tooltip label={t("file.copyPath")} side="bottom" delayMs={400}>
              <button
                type="button"
                className="dsh-diff-icon-btn"
                aria-label={t("file.copyPath")}
                onClick={() => {
                  if (transport.copyPath !== undefined) {
                    transport.copyPath(file.path);
                  } else {
                    void navigator.clipboard?.writeText(file.path);
                    showToast(file.path);
                  }
                }}
              >
                <IconCopyOutlineRegular />
              </button>
            </Tooltip>

            {data?.kind === "local" && transport.openLocalFile !== undefined && (
              <Tooltip label={t("toolbar.openFile")} side="bottom" delayMs={400}>
                <button
                  type="button"
                  className="dsh-diff-icon-btn"
                  aria-label={t("toolbar.openFile")}
                  onClick={() => {
                    transport.openLocalFile?.(file.path, data.worktree);
                  }}
                >
                  <IconInspectOutlineRegular />
                </button>
              </Tooltip>
            )}

            {hostFileUrl !== undefined && (
              <Tooltip label={t("file.openHost")} side="bottom" delayMs={400}>
                <button
                  type="button"
                  className="dsh-diff-icon-btn"
                  aria-label={t("file.openHost")}
                  onClick={() => {
                    transport.openLink(hostFileUrl);
                  }}
                >
                  <IconInspectOutlineRegular />
                </button>
              </Tooltip>
            )}
          </span>
        </div>
      );
    },
    [
      viewedMarks,
      data,
      writeSide,
      writing,
      toggleFileExpanded,
      toggleViewed,
      runLocalWrite,
      transport,
      showToast,
      t,
    ],
  );

  const commentDisabled = commentBody.trim() === "" || commentBusy;
  const cancelComment = () => {
    setSelection(null);
    setCommentBody("");
  };
  const inlineComment =
    selection !== null ? (
      <div className="dsh-diff-composer" data-diff-comment-composer="">
        <div className="dsh-diff-composer-head" title={selection.filePath}>
          {t("comment.addTitle", { range: formatRangeLabel(selection) })}
        </div>
        <textarea
          className="dsh-diff-composer-textarea"
          value={commentBody}
          placeholder={t("comment.placeholder")}
          aria-label={t("comment.addTitle", { range: formatRangeLabel(selection) })}
          disabled={commentBusy}
          onChange={(e) => setCommentBody(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Escape") cancelComment();
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !commentDisabled) {
              e.preventDefault();
              void handleQuoteComment();
            }
          }}
        />
        <div className="dsh-diff-composer-actions">
          <Button
            size="sm"
            className="dsh-diff-comment-cancel"
            disabled={commentBusy}
            onClick={cancelComment}
          >
            {t("file.cancel")}
          </Button>
          {data?.kind === "change" && (
            <Button
              size="sm"
              variant="outline"
              className="dsh-diff-comment-publish"
              disabled={commentDisabled}
              onClick={() => {
                void handlePublishComment();
              }}
            >
              {t("comment.publish")}
            </Button>
          )}
          <Button
            size="sm"
            variant="primary"
            className="dsh-diff-comment-add"
            disabled={commentDisabled}
            onClick={() => {
              void handleQuoteComment();
            }}
          >
            {t("comment.addToInput")}
          </Button>
        </div>
      </div>
    ) : null;

  const scopeLabel = t(`scope.${scopeKind}`);
  const baseLabel =
    chosenBase !== null
      ? chosenBase.name
      : data?.kind === "local" && data.base !== null
        ? t("scope.baseAuto", { name: data.base })
        : t("scope.baseDefault");

  return (
    <div
      className="dsh-diff-root"
      data-diff-fast={dataVariant}
      data-forge-changes={source.kind}
      onKeyDown={handleRootKeyDown}
    >
      <div className="dsh-diff-header">
        {source.kind === "local" ? (
          <>
            <Menu
              open={scopeMenuOpen}
              onClose={() => {
                setScopeMenuOpen(false);
              }}
              portal
              dense
              selectedId={scopeKind}
              items={(["branch", "uncommitted", "unstaged", "staged"] as const).map((k) => ({
                id: k,
                label: t(`scope.${k}`),
              }))}
              onSelect={(id) => {
                setScopeKind(id as ForgeScopeKind);
                setChosenCommits(null);
                setScopeMenuOpen(false);
              }}
              anchor={
                <button
                  type="button"
                  className="dsh-diff-select-chip"
                  aria-haspopup="menu"
                  aria-expanded={scopeMenuOpen}
                  onClick={() => {
                    setScopeMenuOpen((v) => !v);
                  }}
                >
                  <span>{scopeLabel}</span>
                  <IconChevronDownOutlineRegular size={12} />
                </button>
              }
            />

            {scopeKind === "branch" && (
              <Menu
                open={baseMenuOpen}
                onClose={() => {
                  setBaseMenuOpen(false);
                }}
                portal
                dense
                selectedId={chosenBase?.ref ?? "__auto__"}
                items={[
                  {
                    id: "__auto__",
                    label: bases?.automatic
                      ? t("scope.baseAuto", { name: bases.automatic.name })
                      : t("scope.baseDefault"),
                  },
                  ...(bases?.remote ?? []).map((b) => ({ id: b.ref, label: b.name })),
                  ...(bases?.local ?? []).map((b) => ({ id: b.ref, label: b.name })),
                ]}
                onSelect={(id) => {
                  if (id === "__auto__") {
                    setChosenBase(null);
                  } else {
                    const found = [...(bases?.remote ?? []), ...(bases?.local ?? [])].find(
                      (b) => b.ref === id,
                    );
                    if (found !== undefined) setChosenBase(found);
                  }
                  setChosenCommits(null);
                  setBaseMenuOpen(false);
                }}
                anchor={
                  <button
                    type="button"
                    className="dsh-diff-select-chip"
                    aria-haspopup="menu"
                    aria-expanded={baseMenuOpen}
                    onClick={() => {
                      setBaseMenuOpen((v) => !v);
                    }}
                  >
                    <IconBranchOutlineRegular size={12} />
                    <span>{baseLabel}</span>
                    <IconChevronDownOutlineRegular size={12} />
                  </button>
                }
              />
            )}
          </>
        ) : (
          <span className="dsh-diff-selector-btn">{t("forge.changeTitle")}</span>
        )}

        {(source.kind === "change" || scopeKind === "branch") && (
          <Menu
            open={commitMenuOpen}
            onClose={() => {
              setCommitMenuOpen(false);
            }}
            portal
            dense
            selectedId={chosenCommits === null ? "__all__" : chosenCommits.to}
            items={[
              { id: "__all__", label: t("scope.allCommits") },
              ...commitsList.map((c) => ({
                id: c.sha,
                label: `${c.sha.slice(0, 7)} ${c.title}`,
              })),
            ]}
            onSelect={(id) => {
              if (id === "__all__") setChosenCommits(null);
              else setChosenCommits({ from: id, to: id });
              setCommitMenuOpen(false);
            }}
            anchor={
              <button
                type="button"
                className="dsh-diff-select-chip"
                aria-haspopup="menu"
                aria-expanded={commitMenuOpen}
                onClick={() => {
                  setCommitMenuOpen((v) => !v);
                }}
              >
                <span>
                  {chosenCommits === null ? t("scope.allCommits") : chosenCommits.to.slice(0, 7)}
                </span>
                <IconChevronDownOutlineRegular size={12} />
              </button>
            }
          />
        )}

        {writeSide === "unstaged" && visibleFiles.length > 0 && (
          <button
            type="button"
            className="dsh-diff-select-chip"
            disabled={writing}
            onClick={() => {
              void runLocalWrite("stage", visibleFiles);
            }}
          >
            {t("file.stageAll")}
          </button>
        )}
        {writeSide === "staged" && visibleFiles.length > 0 && (
          <button
            type="button"
            className="dsh-diff-select-chip"
            disabled={writing}
            onClick={() => {
              void runLocalWrite("unstage", visibleFiles);
            }}
          >
            {t("file.unstageAll")}
          </button>
        )}

        <span className="dsh-diff-spacer" />

        {visibleFiles.length > 0 && (
          <span className="dsh-diff-counts">
            <span className="dsh-diff-muted">{`${totals.viewedCount}/${visibleFiles.length}`}</span>
            <span className="dsh-diff-added">+{GROUPED.format(totals.additions)}</span>
            <span className="dsh-diff-deleted">−{GROUPED.format(totals.deletions)}</span>
          </span>
        )}

        <span className="dsh-diff-tools">
          {toolbarRefresh && (
            <Tooltip label={t("toolbar.refresh")} side="bottom" delayMs={400}>
              <button
                type="button"
                className="dsh-diff-icon-btn"
                aria-label={t("toolbar.refresh")}
                onClick={() => {
                  setRefreshTick((n) => n + 1);
                }}
              >
                <IconRefreshOutlineRegular />
              </button>
            </Tooltip>
          )}

          <Tooltip label={t("toolbar.search")} side="bottom" delayMs={400}>
            <button
              type="button"
              className="dsh-diff-icon-btn"
              aria-pressed={searchOpen}
              aria-label={t("toolbar.search")}
              onClick={() => {
                if (searchOpen) setSearchOpen(false);
                else diffRef.current?.openSearch();
              }}
            >
              <IconSearchOutlineRegular />
            </button>
          </Tooltip>

          <Tooltip
            label={t(anyExpanded ? "toolbar.collapseAll" : "toolbar.expandAll")}
            side="bottom"
            delayMs={400}
          >
            <button
              type="button"
              className="dsh-diff-icon-btn"
              aria-label={t(anyExpanded ? "toolbar.collapseAll" : "toolbar.expandAll")}
              disabled={visibleFiles.length === 0}
              onClick={toggleExpandAll}
            >
              <IconChevronsUpDownOutlineRegular />
            </button>
          </Tooltip>

          <Tooltip
            label={t(split ? "toolbar.unified" : "toolbar.split")}
            side="bottom"
            delayMs={400}
          >
            <button
              type="button"
              className="dsh-diff-icon-btn"
              aria-pressed={split}
              aria-label={t("toolbar.split")}
              onClick={() => {
                setSplit((v) => !v);
              }}
            >
              <IconCompareSplitOutlineRegular
                className={split ? "dsh-diff-compare-rotated" : undefined}
              />
            </button>
          </Tooltip>

          <Tooltip label={t(wrap ? "toolbar.nowrap" : "toolbar.wrap")} side="bottom" delayMs={400}>
            <button
              type="button"
              className="dsh-diff-icon-btn"
              aria-pressed={wrap}
              aria-label={t("toolbar.wrap")}
              onClick={() => {
                setWrap((v) => !v);
              }}
            >
              {wrap ? <IconNowrapFillRegular /> : <IconWrapFillRegular />}
            </button>
          </Tooltip>

          <Tooltip label={t("toolbar.toggleTree")} side="bottom" delayMs={400}>
            <button
              type="button"
              className="dsh-diff-icon-btn"
              aria-pressed={treeOpen}
              aria-label={t("toolbar.toggleTree")}
              disabled={allFiles.length === 0}
              onClick={() => {
                setTreeOpen((v) => !v);
              }}
            >
              <IconWorkspaceTreeOutlineRegular />
            </button>
          </Tooltip>
        </span>
      </div>

      {allFiles.length > 0 && (
        <div className="dsh-diff-subbar">
          {(["all", "interface", "implementation", "test"] as const).map((layer) => (
            <button
              key={layer}
              type="button"
              className="dsh-diff-select-chip"
              data-active={layerFilter === layer ? "" : undefined}
              onClick={() => {
                setLayerFilter(layer);
              }}
            >
              {t(`layer.${layer}`)}
            </button>
          ))}
          <button
            type="button"
            className="dsh-diff-select-chip"
            data-active={hideTests ? "" : undefined}
            onClick={() => {
              setHideTests((v) => {
                const next = !v;
                if (next && layerFilter === "test") setLayerFilter("all");
                return next;
              });
            }}
          >
            {t("layer.hideTests")}
          </button>
          <span className="dsh-diff-spacer" />
          <span className="dsh-diff-muted">
            {t("toolbar.filesCount", { count: String(visibleFiles.length) })}
          </span>
        </div>
      )}

      {toast !== null && (
        <div className="dsh-diff-banner dsh-diff-banner-toast" role="status">
          <span>{toast.message}</span>
          {toast.undo !== undefined && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                const fn = toast.undo;
                setToast(null);
                fn?.();
              }}
            >
              {t("file.undo")}
            </Button>
          )}
        </div>
      )}

      {data?.kind === "local" && data.omitted > 0 && (
        <div className="dsh-diff-banner">
          {t("status.omitted", { count: String(data.omitted) })}
        </div>
      )}
      {data?.kind === "change" && data.localAhead !== null && data.localAhead > 0 && (
        <div className="dsh-diff-banner">
          {t("status.stale", { count: String(data.localAhead) })}
        </div>
      )}

      <div className="dsh-diff-body">
        {treeOpen && allFiles.length > 0 && (
          <FileTree
            tree={fileTree}
            activeFilePath={activeFilePath}
            viewedPaths={viewedPaths}
            query={treeFilter}
            onQueryChange={setTreeFilter}
            onSelectFile={handleSelectTreeFile}
            t={t}
          />
        )}

        {!activated || (loading && data === null) ? (
          <div className="dsh-diff-status" role="status">
            {t("status.loading")}
          </div>
        ) : errorMsg !== null && data === null ? (
          <div className="dsh-diff-status" role="status">
            <span>{errorMsg}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setRefreshTick((n) => n + 1);
              }}
            >
              {t("status.retry")}
            </Button>
          </div>
        ) : visibleFiles.length === 0 ? (
          <div className="dsh-diff-status">{t("status.empty")}</div>
        ) : (
          <VirtualDiffView
            ref={diffRef}
            model={model}
            wrap={wrap}
            config={config}
            t={t}
            fileCards
            renderFileHeader={renderFileHeader}
            onExpandGap={handleExpandGap}
            selection={selection}
            onSelectLine={handleSelectLine}
            onActiveFileChange={setActiveFilePath}
            searchOpen={searchOpen}
            onSearchOpenChange={setSearchOpen}
            inlineComment={inlineComment}
          />
        )}
      </div>

      {restoreTarget !== null && (
        <Modal
          open
          tone="warning"
          title={t("file.restoreTitle")}
          closeLabel={t("file.cancel")}
          onClose={() => {
            setRestoreTarget(null);
          }}
          footer={
            <>
              <Button
                variant="outline"
                onClick={() => {
                  setRestoreTarget(null);
                }}
              >
                {t("file.cancel")}
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const targetFile = restoreTarget;
                  setRestoreTarget(null);
                  void runLocalWrite("restore", [targetFile]);
                }}
              >
                {t("file.confirmRestore")}
              </Button>
            </>
          }
        >
          <p>
            {t(restoreTarget.untracked ? "file.restoreUntrackedBody" : "file.restoreBody", {
              path: restoreTarget.path,
            })}
          </p>
        </Modal>
      )}
    </div>
  );
}
