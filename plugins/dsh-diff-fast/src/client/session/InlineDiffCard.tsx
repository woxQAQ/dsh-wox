/**
 * Reusable virtualized inline diff card for in-session conversation surfaces:
 * - File-mutation tool calls (`edit`, `write`, `apply_patch`, `str_replace_editor`)
 * - Chat Markdown fenced `diff` / `patch` blocks
 *
 * Wraps `VirtualDiffView` inside an auto-sized, bounded viewport so CSS
 * `contain: strict` always has an exact height while keeping 60 FPS windowed
 * rendering for multi-thousand-line edits inside the chat transcript.
 */

import { useCallback, useMemo, useRef, useState, type ReactNode } from "react";
import {
  FileTypeIcon,
  IconCheckOutlineRegular,
  IconChevronDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconCompareSplitOutlineRegular,
  IconCopyOutlineRegular,
  IconNowrapFillRegular,
  IconSearchOutlineRegular,
  IconWrapFillRegular,
  PathLabel,
  Tooltip,
  useClipboardCopy,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { DiffFastConfig } from "../../types.ts";
import { buildFlatDiffModel, type DiffFileSectionInput } from "../engine/diff-model.ts";
import {
  VirtualDiffView,
  type DiffTranslate,
  type VirtualDiffHandle,
} from "../engine/VirtualDiffView.tsx";
import { CODE_LINE_HEIGHT, HeightIndex } from "../engine/virtualizer.ts";
import { formatSectionsForCopy } from "./diff-parser.ts";

const GROUPED = new Intl.NumberFormat("en-US");
const DEFAULT_COMPACT_LINES = 14;
const EXPANDED_MAX_HEIGHT_PX = 560;
const SEARCH_BAR_EXTRA_PX = 34;
const HSCROLL_BAR_EXTRA_PX = 18;
const VIEWPORT_PADDING_PX = 4;

export interface InlineDiffCardProps {
  readonly sections: readonly DiffFileSectionInput[];
  readonly variant: "tool" | "fence";
  readonly config: DiffFastConfig;
  readonly t: DiffTranslate;
  /** Optional raw diff text copied by the copy button (defaults to serialized sections). */
  readonly rawCopyText?: string | undefined;
  /** Maximum lines before the inline viewport caps and offers expand/collapse. */
  readonly compactMaxLines?: number | undefined;
  /** Optional language badge label when sections have no file path (e.g. `diff`/`patch`). */
  readonly langLabel?: string | undefined;
  /** Optional caller positioning class (e.g. ToolRow's diffBody margin class). */
  readonly className?: string | undefined;
}

export function InlineDiffCard({
  sections,
  variant,
  config,
  t,
  rawCopyText,
  compactMaxLines,
  langLabel,
  className,
}: InlineDiffCardProps): ReactNode {
  const [split, setSplit] = useState(false);
  const [wrap, setWrap] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [collapsedFiles, setCollapsedFiles] = useState<ReadonlySet<string>>(() => new Set());
  const diffRef = useRef<VirtualDiffHandle>(null);

  const toggleFile = useCallback((path: string) => {
    setCollapsedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const effectiveSections = useMemo(
    () =>
      collapsedFiles.size === 0
        ? sections
        : sections.map((section) => ({
            ...section,
            expanded: !collapsedFiles.has(section.path),
          })),
    [sections, collapsedFiles],
  );

  const model = useMemo(
    () => buildFlatDiffModel(effectiveSections, split),
    [effectiveSections, split],
  );

  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const section of sections) {
      additions += section.additions;
      deletions += section.deletions;
    }
    return { additions, deletions };
  }, [sections]);

  const copyPayload = useMemo(
    () => rawCopyText ?? formatSectionsForCopy(sections),
    [rawCopyText, sections],
  );
  const { copied, onCopy } = useClipboardCopy(copyPayload);

  // Compute exact content height so `VirtualDiffView`'s strict-contained
  // scroller fits small diffs tightly and virtualizes large diffs within bounds.
  const contentHeight = useMemo(() => {
    const idx = new HeightIndex(model.items, wrap, 72);
    return idx.totalHeight + VIEWPORT_PADDING_PX;
  }, [model.items, wrap]);

  const maxCompactLines = Math.max(compactMaxLines ?? DEFAULT_COMPACT_LINES, 10);
  const compactCapPx = maxCompactLines * CODE_LINE_HEIGHT + 30;
  const isOverflowingCompact = contentHeight > compactCapPx + CODE_LINE_HEIGHT;
  const baseHeightPx = expanded
    ? Math.min(contentHeight, EXPANDED_MAX_HEIGHT_PX)
    : Math.min(contentHeight, compactCapPx);
  const extraChromePx =
    (searchOpen ? SEARCH_BAR_EXTRA_PX : 0) + (split && !wrap ? HSCROLL_BAR_EXTRA_PX : 0);
  const viewportHeightPx = Math.max(
    CODE_LINE_HEIGHT + VIEWPORT_PADDING_PX,
    baseHeightPx + extraChromePx,
  );
  const hiddenLineEstimate = Math.max(
    0,
    Math.ceil((contentHeight - compactCapPx) / CODE_LINE_HEIGHT),
  );

  const singleFile = sections.length === 1 ? sections[0] : undefined;
  const canSplit = totals.additions > 0 && totals.deletions > 0;

  const renderFileHeader = useCallback(
    (file: DiffFileSectionInput) => {
      const isCollapsed = collapsedFiles.has(file.path);
      return (
        <div className="dsh-diff-file-header">
          <button
            type="button"
            className="dsh-diff-file-path-btn"
            aria-expanded={!isCollapsed}
            onClick={() => {
              toggleFile(file.path);
            }}
          >
            <IconChevronDownOutlineRegular
              size={13}
              className={`dsh-diff-chevron${isCollapsed ? " dsh-diff-chevron-collapsed" : ""}`}
            />
            <FileTypeIcon path={file.path} size={14} />
            <span className="dsh-diff-file-path-text" title={file.display}>
              {file.display}
            </span>
          </button>
          <span className="dsh-diff-counts">
            {file.additions > 0 && (
              <span className="dsh-diff-added">+{GROUPED.format(file.additions)}</span>
            )}
            {file.deletions > 0 && (
              <span className="dsh-diff-deleted">−{GROUPED.format(file.deletions)}</span>
            )}
          </span>
        </div>
      );
    },
    [collapsedFiles, toggleFile],
  );

  if (sections.length === 0 || model.items.length === 0) return null;

  return (
    <div
      className={className ? `dsh-diff-inline-card ${className}` : "dsh-diff-inline-card"}
      data-diff-fast={`session-${variant}`}
      data-diff=""
    >
      <div className="dsh-diff-inline-header">
        <span className="dsh-diff-inline-title">
          {singleFile !== undefined && singleFile.path.length > 0 ? (
            <>
              <FileTypeIcon path={singleFile.path} size={14} />
              <PathLabel path={singleFile.display} />
            </>
          ) : sections.length > 1 ? (
            <>
              <FileTypeIcon kind="code" size={14} />
              <span>{t("toolbar.filesCount", { count: String(sections.length) })}</span>
            </>
          ) : (
            <span className="dsh-diff-inline-lang">{langLabel ?? "diff"}</span>
          )}
        </span>

        {(totals.additions > 0 || totals.deletions > 0) && (
          <span className="dsh-diff-counts">
            {totals.additions > 0 && (
              <span className="dsh-diff-added">+{GROUPED.format(totals.additions)}</span>
            )}
            {totals.deletions > 0 && (
              <span className="dsh-diff-deleted">−{GROUPED.format(totals.deletions)}</span>
            )}
          </span>
        )}

        <span className="dsh-diff-spacer" />

        <span className="dsh-diff-tools">
          <Tooltip label={t("toolbar.search")} side="top" delayMs={400}>
            <button
              type="button"
              className="dsh-diff-icon-btn dsh-diff-inline-btn"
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

          {canSplit && (
            <Tooltip
              label={t(split ? "toolbar.unified" : "toolbar.split")}
              side="top"
              delayMs={400}
            >
              <button
                type="button"
                className="dsh-diff-icon-btn dsh-diff-inline-btn"
                aria-pressed={split}
                aria-label={t("toolbar.split")}
                data-inline-tool="split"
                onClick={() => {
                  setSplit((v) => !v);
                }}
              >
                <IconCompareSplitOutlineRegular
                  className={split ? "dsh-diff-compare-rotated" : undefined}
                />
              </button>
            </Tooltip>
          )}

          <Tooltip label={t(wrap ? "toolbar.nowrap" : "toolbar.wrap")} side="top" delayMs={400}>
            <button
              type="button"
              className="dsh-diff-icon-btn dsh-diff-inline-btn"
              aria-pressed={wrap}
              aria-label={t("toolbar.wrap")}
              data-inline-tool="wrap"
              onClick={() => {
                setWrap((v) => !v);
              }}
            >
              {wrap ? <IconNowrapFillRegular /> : <IconWrapFillRegular />}
            </button>
          </Tooltip>

          <Tooltip label={t(copied ? "toolbar.copied" : "toolbar.copy")} side="top" delayMs={400}>
            <button
              type="button"
              className="dsh-diff-icon-btn dsh-diff-inline-btn"
              aria-label={t(copied ? "toolbar.copied" : "toolbar.copy")}
              data-inline-tool="copy"
              onClick={onCopy}
            >
              {copied ? <IconCheckOutlineRegular /> : <IconCopyOutlineRegular />}
            </button>
          </Tooltip>

          {isOverflowingCompact && (
            <Tooltip
              label={t(expanded ? "toolbar.collapseDiff" : "toolbar.expandDiff")}
              side="top"
              delayMs={400}
            >
              <button
                type="button"
                className="dsh-diff-icon-btn dsh-diff-inline-btn"
                aria-expanded={expanded}
                aria-label={t(expanded ? "toolbar.collapseDiff" : "toolbar.expandDiff")}
                data-inline-tool="expand"
                onClick={() => {
                  setExpanded((v) => !v);
                }}
              >
                {expanded ? <IconChevronUpOutlineRegular /> : <IconChevronDownOutlineRegular />}
              </button>
            </Tooltip>
          )}
        </span>
      </div>

      <div className="dsh-diff-inline-viewport" style={{ height: `${viewportHeightPx}px` }}>
        <VirtualDiffView
          ref={diffRef}
          model={model}
          wrap={wrap}
          config={config}
          t={t}
          {...(sections.length > 1 ? { renderFileHeader } : {})}
          searchOpen={searchOpen}
          onSearchOpenChange={setSearchOpen}
        />
      </div>

      {isOverflowingCompact && (
        <button
          type="button"
          className="dsh-diff-inline-footer"
          aria-expanded={expanded}
          onClick={() => {
            setExpanded((v) => !v);
          }}
        >
          {expanded
            ? t("toolbar.collapseDiff")
            : t("inline.moreLines", { count: GROUPED.format(hiddenLineEstimate) })}
        </button>
      )}
    </div>
  );
}
