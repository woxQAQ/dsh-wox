/**
 * High-performance drop-in replacement for `@deepseek-ai/dsh-client-ui-deliverables`
 * `changes-review` right-sidebar tab, mounted at `priority: -10`.
 *
 * Reuses the stock Host HTTP endpoints (`api/changes.summary`, `api/changes.diff`,
 * `api/changes.open`) while replacing the unvirtualized 5,000-line DOM tree and
 * synchronous Shiki rendering with `VirtualDiffView`.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Button,
  FileTypeIcon,
  IconChevronDownOutlineRegular,
  IconChevronLeftOutlineRegular,
  IconChevronRightOutlineRegular,
  IconCompareSplitOutlineRegular,
  IconInspectOutlineRegular,
  IconNowrapFillRegular,
  IconSearchOutlineRegular,
  IconWrapFillRegular,
  Menu,
  PathLabel,
  Tooltip,
  languageForPath,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { WorkspaceChangedFile } from "@deepseek-ai/dsh-workspace-changes/types";
import type { DiffFastConfig } from "../../types.ts";
import { buildFlatDiffModel, type DiffFileSectionInput } from "../engine/diff-model.ts";
import {
  VirtualDiffView,
  type DiffTranslate,
  type VirtualDiffHandle,
} from "../engine/VirtualDiffView.tsx";
import { fileAddressFor, resolveWorkspacePath, selectSessionDirectory } from "../paths.ts";
import {
  DELIVERABLES_TAB_KEY,
  DeliverablesDataCache,
  parseChangesReviewAddress,
  type ReviewCoordinates,
} from "./data.ts";

export {
  DELIVERABLES_TAB_KEY,
  DeliverablesDataCache,
  parseChangesReviewAddress,
  type ReviewCoordinates,
};

const GROUPED = new Intl.NumberFormat("en-US");

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export interface DeliverablesReviewTabDeps {
  readonly cache: DeliverablesDataCache;
  readonly getConfig: () => DiffFastConfig;
  readonly subscribeConfig: (listener: () => void) => () => void;
  readonly translate: DiffTranslate;
}

function FileCounts({
  file,
  t,
}: {
  readonly file: WorkspaceChangedFile;
  readonly t: DiffTranslate;
}): ReactNode {
  if (file.binary === true) return <span className="dsh-diff-muted">binary</span>;
  if (file.oversized === true)
    return <span className="dsh-diff-muted">{t("status.oversized")}</span>;
  return (
    <span className="dsh-diff-counts">
      <span className="dsh-diff-added">+{GROUPED.format(file.added)}</span>
      <span className="dsh-diff-deleted">−{GROUPED.format(file.deleted)}</span>
    </span>
  );
}

function navigatedIndexOf(params: unknown): number | undefined {
  if (!isRecord(params)) return undefined;
  const idx = params.index;
  return typeof idx === "number" && Number.isSafeInteger(idx) && idx >= 0 ? idx : undefined;
}

export function createDeliverablesReviewTab(deps: DeliverablesReviewTabDeps) {
  return function DeliverablesReviewTab({
    useTabInfo,
    sessionId,
    useSessions,
  }: PropsRuntime<"sidebar.right.pane.tab">): ReactNode {
    const { tab } = useTabInfo();
    const { navigation } = tab;
    const coordinates = useMemo(() => parseChangesReviewAddress(tab.contentId), [tab.contentId]);
    const cwd = useSessions((sessions) => selectSessionDirectory(sessions, sessionId));
    const t = deps.translate;

    const [, setCacheTick] = useState(0);
    useEffect(
      () =>
        deps.cache.subscribe(() => {
          setCacheTick((n) => n + 1);
        }),
      [],
    );

    const [config, setConfig] = useState<DiffFastConfig>(() => deps.getConfig());
    useEffect(
      () =>
        deps.subscribeConfig(() => {
          setConfig(deps.getConfig());
        }),
      [],
    );

    const [selectedIndex, setSelectedIndex] = useState<number>(
      () => navigatedIndexOf(navigation.params) ?? 0,
    );
    const [lastRevision, setLastRevision] = useState<number>(navigation.revision);
    const [split, setSplit] = useState(true);
    const [wrap, setWrap] = useState(false);
    const [menuOpen, setMenuOpen] = useState(false);
    const [searchOpen, setSearchOpen] = useState(false);
    const diffRef = useRef<VirtualDiffHandle>(null);

    if (navigation.revision !== lastRevision) {
      setLastRevision(navigation.revision);
      const navIdx = navigatedIndexOf(navigation.params);
      if (navIdx !== undefined) setSelectedIndex(navIdx);
    }

    const seq = coordinates?.seq;
    const summary = seq === undefined ? undefined : deps.cache.getSummary(sessionId, seq);

    useEffect(() => {
      if (seq !== undefined && summary === undefined) {
        void deps.cache.loadSummary(sessionId, seq);
      }
    }, [sessionId, seq, summary]);

    const files = typeof summary === "object" ? summary.files : [];
    const turnCwd = typeof summary === "object" ? summary.cwd : undefined;
    const safeIndex = files[selectedIndex] !== undefined ? selectedIndex : 0;
    const activeFile = files[safeIndex];

    const diffState =
      seq !== undefined && activeFile !== undefined
        ? deps.cache.getDiff(sessionId, seq, safeIndex)
        : undefined;

    useEffect(() => {
      if (seq !== undefined && activeFile !== undefined && diffState === undefined) {
        void deps.cache.loadDiff(sessionId, seq, safeIndex);
      }
    }, [sessionId, seq, activeFile, safeIndex, diffState]);

    const model = useMemo(() => {
      if (diffState === undefined || typeof diffState !== "object" || diffState.kind !== "text") {
        return buildFlatDiffModel([], split);
      }
      const notices: { kind: "info" | "warning"; text: string }[] = [];
      if (!diffState.before) notices.push({ kind: "info", text: t("status.created") });
      else if (!diffState.after) notices.push({ kind: "info", text: t("status.deleted") });
      else if (diffState.hunks.length === 0)
        notices.push({ kind: "info", text: t("status.unchanged") });
      if (diffState.coarse) notices.push({ kind: "warning", text: t("status.coarse") });

      let additions = 0;
      let deletions = 0;
      for (const hunk of diffState.hunks) {
        for (const line of hunk.lines) {
          if (line.startsWith("+")) additions += 1;
          else if (line.startsWith("-")) deletions += 1;
        }
      }

      const section: DiffFileSectionInput = {
        key: `deliv:${sessionId}:${seq ?? 0}:${safeIndex}:${diffState.path}`,
        path: diffState.path,
        display: diffState.display,
        additions,
        deletions,
        hunks: diffState.hunks,
        language: languageForPath(diffState.path),
        showHeader: false,
        expanded: true,
        showGaps: false,
        notices,
      };
      return buildFlatDiffModel([section], split);
    }, [diffState, split, sessionId, seq, safeIndex, t]);

    const closeMenu = useCallback(() => {
      setMenuOpen(false);
    }, []);
    const selectFile = useCallback((id: string) => {
      const next = Number(id);
      if (Number.isSafeInteger(next)) setSelectedIndex(next);
      setMenuOpen(false);
    }, []);

    const stepFile = useCallback(
      (delta: number) => {
        if (files.length <= 1) return;
        setSelectedIndex((prev) => (prev + delta + files.length) % files.length);
      },
      [files.length],
    );

    const retry = useCallback(() => {
      if (seq === undefined) return;
      if (summary === "error") void deps.cache.loadSummary(sessionId, seq, true);
      else if (activeFile !== undefined) void deps.cache.loadDiff(sessionId, seq, safeIndex, true);
    }, [sessionId, seq, summary, activeFile, safeIndex]);

    if (coordinates === undefined) {
      return (
        <div className="dsh-diff-root">
          <div className="dsh-diff-status">{t("status.missing")}</div>
        </div>
      );
    }

    let body: ReactNode;
    if (summary === undefined || summary === "loading") {
      body = (
        <div className="dsh-diff-status" role="status">
          {t("status.loading")}
        </div>
      );
    } else if (summary === "missing") {
      body = <div className="dsh-diff-status">{t("status.missing")}</div>;
    } else if (summary === "error") {
      body = (
        <div className="dsh-diff-status">
          <span>{t("status.error")}</span>
          <Button size="sm" variant="outline" onClick={retry}>
            {t("status.retry")}
          </Button>
        </div>
      );
    } else if (activeFile === undefined) {
      body = <div className="dsh-diff-status">{t("status.empty")}</div>;
    } else if (diffState === undefined || diffState === "loading") {
      body = (
        <div className="dsh-diff-status" role="status">
          {t("status.loading")}
        </div>
      );
    } else if (diffState === "missing") {
      body = <div className="dsh-diff-status">{t("status.missing")}</div>;
    } else if (diffState === "error") {
      body = (
        <div className="dsh-diff-status">
          <span>{t("status.error")}</span>
          <Button size="sm" variant="outline" onClick={retry}>
            {t("status.retry")}
          </Button>
        </div>
      );
    } else if (diffState.kind === "binary") {
      body = <div className="dsh-diff-status">{t("status.binary")}</div>;
    } else if (diffState.kind === "oversized") {
      body = <div className="dsh-diff-status">{t("status.oversized")}</div>;
    } else {
      body = (
        <VirtualDiffView
          ref={diffRef}
          model={model}
          wrap={wrap}
          config={config}
          t={t}
          searchOpen={searchOpen}
          onSearchOpenChange={setSearchOpen}
        />
      );
    }

    return (
      <div className="dsh-diff-root" data-diff-fast="deliverables" data-changes-review="">
        <div className="dsh-diff-header">
          {activeFile === undefined ? (
            <span className="dsh-diff-muted">
              {t("review.title", { turn: String(coordinates.turn) })}
            </span>
          ) : (
            <Menu
              open={menuOpen}
              autoFocus
              portal
              align="start"
              dense
              onClose={closeMenu}
              anchor={
                <button
                  type="button"
                  className="dsh-diff-selector-btn"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  aria-label={t("toolbar.selectFile")}
                  title={activeFile.display}
                  data-review-file={activeFile.path}
                  onClick={() => {
                    setMenuOpen((v) => !v);
                  }}
                >
                  <FileTypeIcon path={activeFile.path} size={15} />
                  <PathLabel path={activeFile.display} />
                  <IconChevronDownOutlineRegular size={12} />
                </button>
              }
              items={files.map((entry, idx) => ({
                id: String(idx),
                label: (
                  <span className="dsh-diff-menu-item">
                    <span className="dsh-diff-menu-path">
                      <FileTypeIcon path={entry.path} size={14} />
                      <span>{entry.display}</span>
                    </span>
                    <FileCounts file={entry} t={t} />
                  </span>
                ),
              }))}
              selectedId={String(safeIndex)}
              onSelect={selectFile}
            />
          )}

          {files.length > 1 && (
            <span className="dsh-diff-tools">
              <Tooltip label={t("toolbar.prevFile")} side="bottom" delayMs={400}>
                <button
                  type="button"
                  className="dsh-diff-icon-btn"
                  aria-label={t("toolbar.prevFile")}
                  onClick={() => {
                    stepFile(-1);
                  }}
                >
                  <IconChevronLeftOutlineRegular />
                </button>
              </Tooltip>
              <span className="dsh-diff-muted">{`${safeIndex + 1}/${files.length}`}</span>
              <Tooltip label={t("toolbar.nextFile")} side="bottom" delayMs={400}>
                <button
                  type="button"
                  className="dsh-diff-icon-btn"
                  aria-label={t("toolbar.nextFile")}
                  onClick={() => {
                    stepFile(1);
                  }}
                >
                  <IconChevronRightOutlineRegular />
                </button>
              </Tooltip>
            </span>
          )}

          {activeFile !== undefined && <FileCounts file={activeFile} t={t} />}
          <span className="dsh-diff-spacer" />

          <span className="dsh-diff-tools">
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
              label={t(split ? "toolbar.unified" : "toolbar.split")}
              side="bottom"
              delayMs={400}
            >
              <button
                type="button"
                className="dsh-diff-icon-btn"
                aria-pressed={split}
                aria-label={t("toolbar.split")}
                data-review-tool="split"
                onClick={() => {
                  setSplit((v) => !v);
                }}
              >
                <IconCompareSplitOutlineRegular
                  className={split ? "dsh-diff-compare-rotated" : undefined}
                />
              </button>
            </Tooltip>

            <Tooltip
              label={t(wrap ? "toolbar.nowrap" : "toolbar.wrap")}
              side="bottom"
              delayMs={400}
            >
              <button
                type="button"
                className="dsh-diff-icon-btn"
                aria-pressed={wrap}
                aria-label={t("toolbar.wrap")}
                data-review-tool="wrap"
                onClick={() => {
                  setWrap((v) => !v);
                }}
              >
                {wrap ? <IconNowrapFillRegular /> : <IconWrapFillRegular />}
              </button>
            </Tooltip>

            {activeFile !== undefined && (
              <Tooltip label={t("toolbar.openFile")} side="bottom" delayMs={400}>
                <button
                  type="button"
                  className="dsh-diff-icon-btn"
                  aria-label={t("toolbar.openFile")}
                  data-review-tool="open-file"
                  onClick={() => {
                    tab.actions.openResource(
                      fileAddressFor(
                        sessionId,
                        cwd,
                        resolveWorkspacePath(turnCwd, activeFile.path),
                      ),
                    );
                  }}
                >
                  <IconInspectOutlineRegular />
                </button>
              </Tooltip>
            )}
          </span>
        </div>
        {body}
      </div>
    );
  };
}
