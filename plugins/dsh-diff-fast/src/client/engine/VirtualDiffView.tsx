/**
 * Shared virtualized diff viewport for both Deliverables (`changes-review`)
 * and Forge (`forge-changes`).
 *
 * Key performance properties:
 * - Only visible rows (+ overscan) exist in the DOM regardless of file count
 *   or total line count (handles 50,000+ lines at 60 FPS).
 * - Flat Flexbox rows (`display: flex`) with precomputed `min-width` in nowrap
 *   mode — zero nested CSS Grid and zero `minmax(max-content, 100%)` reflows.
 * - Non-blocking visible-first Shiki highlighting via `AsyncHighlightController`.
 * - Single shared `ResizeObserver` in wrap mode with scroll-anchor compensation.
 * - Built-in find-in-diff bar searching the full flat model (including off-screen rows).
 */

import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type UIEvent,
  type WheelEvent,
} from "react";
import {
  IconChevronDownOutlineRegular,
  IconChevronsUpDownOutlineRegular,
  IconChevronUpOutlineRegular,
  IconCloseOutlineRegular,
  IconSearchOutlineRegular,
  useCodeHighlighter,
  type CodeHighlighter,
  type HighlightSpan,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { DiffFastConfig } from "../../types.ts";
import {
  EXPAND_STEP,
  commentAnchor,
  findFileAnchorAtItem,
  searchFlatDiffModel,
  type DiffFileSectionInput,
  type FlatDiffModel,
  type GapExpansion,
  type GapItem,
  type LineRangeSelection,
  type SplitCell,
  type SplitLineItem,
  type UnifiedLineItem,
} from "./diff-model.ts";
import { AsyncHighlightController } from "./highlighter.ts";
import {
  CODE_LINE_HEIGHT,
  FILE_CARD_GAP,
  FILE_HEADER_HEIGHT,
  HeightIndex,
  MeasuredHeightCache,
} from "./virtualizer.ts";
import type { DiffFastLocaleKey } from "../locales.ts";

export type DiffTranslate = (key: DiffFastLocaleKey, params?: Record<string, unknown>) => string;

export type { LineRangeSelection } from "./diff-model.ts";

export interface VirtualDiffHandle {
  scrollToFile: (path: string) => void;
  scrollToItem: (index: number) => void;
  openSearch: () => void;
  getActiveFilePath: () => string | undefined;
}

export interface VirtualDiffViewProps {
  readonly model: FlatDiffModel;
  readonly fileCards?: boolean;
  readonly wrap: boolean;
  readonly config: DiffFastConfig;
  readonly t: DiffTranslate;
  /** Optional custom renderer for file headers (multi-file Forge mode). */
  readonly renderFileHeader?: (file: DiffFileSectionInput, pinned: boolean) => ReactNode;
  /** Optional gap expansion handler (Forge mode). */
  readonly onExpandGap?: (filePath: string, gapIndex: number, expansion: GapExpansion) => void;
  /** Optional line-number selection handler (Forge comment/quote flow). */
  readonly selection?: LineRangeSelection | null | undefined;
  readonly onSelectLine?: (
    filePath: string,
    side: "L" | "R",
    lineNo: number,
    extend: boolean,
  ) => void;
  /** Optional active file path notification on scroll. */
  readonly onActiveFileChange?: (path: string | undefined) => void;
  /** Optional external search trigger toggle. */
  readonly searchOpen?: boolean | undefined;
  readonly onSearchOpenChange?: (open: boolean) => void;
  /** Rendered immediately after the selected row, spanning both columns. */
  readonly inlineComment?: ReactNode;
}

/** Subscribe one Shiki language lazily and report its latest `CodeHighlighter` up. */
const LangSubscriber = memo(function LangSubscriber({
  language,
  onHighlighter,
}: {
  readonly language: string;
  readonly onHighlighter: (lang: string, fn: CodeHighlighter) => void;
}) {
  const fn = useCodeHighlighter(language);
  useEffect(() => {
    onHighlighter(language, fn);
  }, [language, fn, onHighlighter]);
  return null;
});

function renderHighlightedText(
  text: string,
  spans: readonly HighlightSpan[] | undefined,
  searchQuery: string,
): ReactNode {
  if (searchQuery.length > 0) {
    const lower = text.toLowerCase();
    const idx = lower.indexOf(searchQuery);
    if (idx >= 0) {
      const parts: ReactNode[] = [];
      let cursor = 0;
      let hit = idx;
      let key = 0;
      while (hit >= 0) {
        if (hit > cursor) parts.push(text.slice(cursor, hit));
        parts.push(
          <mark key={key++} className="dsh-diff-search-hit">
            {text.slice(hit, hit + searchQuery.length)}
          </mark>,
        );
        cursor = hit + searchQuery.length;
        hit = lower.indexOf(searchQuery, cursor);
      }
      if (cursor < text.length) parts.push(text.slice(cursor));
      return parts;
    }
  }
  if (spans === undefined) return text;
  return spans.map((span, i) => (
    <span key={i} style={span.style}>
      {span.text}
    </span>
  ));
}

function isLineSelected(
  selection: LineRangeSelection | null | undefined,
  filePath: string,
  side: "L" | "R",
  lineNo: number | null,
): boolean {
  if (selection === null || selection === undefined || lineNo === null) return false;
  return (
    selection.filePath === filePath &&
    selection.side === side &&
    lineNo >= selection.startLine &&
    lineNo <= selection.endLine
  );
}

const gutterStyleCache = new Map<number, CSSProperties>();
function gutterStyleFor(digits: number): CSSProperties {
  let cached = gutterStyleCache.get(digits);
  if (cached === undefined) {
    cached = { "--dsh-diff-gutter-w": `calc(${digits}ch + 20px)` } as CSSProperties;
    gutterStyleCache.set(digits, cached);
  }
  return cached;
}

const UnifiedLineRow = memo(function UnifiedLineRow({
  item,
  syncScroll,
  spans,
  wrap,
  gutterDigits,
  singleSide,
  selectable,
  selected,
  isCurrentMatch,
  searchQuery,
  onSelectLine,
}: {
  readonly item: UnifiedLineItem;
  readonly syncScroll: boolean;
  readonly spans: readonly HighlightSpan[] | undefined;
  readonly wrap: boolean;
  readonly gutterDigits: number;
  readonly singleSide: "L" | "R" | null;
  readonly selectable: boolean;
  readonly selected: boolean;
  readonly isCurrentMatch: boolean;
  readonly searchQuery: string;
  readonly onSelectLine:
    | ((filePath: string, side: "L" | "R", lineNo: number, extend: boolean) => void)
    | undefined;
}) {
  const sign = item.kind === "add" ? "+" : item.kind === "del" ? "-" : " ";
  const handleOldClick = (event: MouseEvent) => {
    if (onSelectLine && item.oldNo !== null) {
      onSelectLine(item.filePath, "L", item.oldNo, event.shiftKey);
    }
  };
  const handleNewClick = (event: MouseEvent) => {
    if (onSelectLine && item.newNo !== null) {
      onSelectLine(item.filePath, "R", item.newNo, event.shiftKey);
    }
  };

  const code = (
    <span
      className={syncScroll ? "dsh-diff-code dsh-diff-code-inner" : "dsh-diff-code"}
      data-diff-code={spans === undefined ? undefined : ""}
    >
      {renderHighlightedText(item.text, spans, searchQuery)}
    </span>
  );
  return (
    <div
      className={`dsh-diff-row dsh-diff-unified-row dsh-diff-kind-${item.kind}${wrap ? " dsh-diff-wrap" : ""}${selected ? " dsh-diff-selected" : ""}${isCurrentMatch ? " dsh-diff-search-current" : ""}`}
      style={gutterStyleFor(gutterDigits)}
      data-diff-line={item.kind}
      data-single-side={singleSide ?? undefined}
    >
      {singleSide !== "R" && (
        <span
          className={`dsh-diff-gutter${selectable && item.oldNo !== null ? " dsh-diff-gutter-btn" : ""}`}
          onClick={selectable ? handleOldClick : undefined}
        >
          {item.oldNo ?? ""}
        </span>
      )}
      {singleSide !== "L" && (
        <span
          className={`dsh-diff-gutter${selectable && item.newNo !== null ? " dsh-diff-gutter-btn" : ""}`}
          onClick={selectable ? handleNewClick : undefined}
        >
          {item.newNo ?? ""}
        </span>
      )}
      <span className="dsh-diff-sign">{sign}</span>
      {syncScroll ? <div className="dsh-diff-code-clip">{code}</div> : code}
    </div>
  );
});

const SplitCellView = memo(function SplitCellView({
  cell,
  side,
  filePath,
  spans,
  wrap,
  selectable,
  selected,
  searchQuery,
  onSelectLine,
}: {
  readonly cell: SplitCell | null;
  readonly side: "L" | "R";
  readonly filePath: string;
  readonly spans: readonly HighlightSpan[] | undefined;
  readonly wrap: boolean;
  readonly selectable: boolean;
  readonly selected: boolean;
  readonly searchQuery: string;
  readonly onSelectLine:
    | ((filePath: string, side: "L" | "R", lineNo: number, extend: boolean) => void)
    | undefined;
}) {
  if (cell === null) {
    return <div className="dsh-diff-split-cell dsh-diff-kind-empty" data-diff-side={side} />;
  }
  const handleClick = (event: MouseEvent) => {
    if (onSelectLine) onSelectLine(filePath, side, cell.no, event.shiftKey);
  };
  return (
    <div
      className={`dsh-diff-split-cell dsh-diff-kind-${cell.kind}${wrap ? " dsh-diff-wrap" : ""}${selected ? " dsh-diff-selected" : ""}`}
      data-diff-side={side}
    >
      <span
        className={`dsh-diff-gutter${selectable ? " dsh-diff-gutter-btn" : ""}`}
        onClick={selectable ? handleClick : undefined}
      >
        {cell.no}
      </span>
      <div className="dsh-diff-code-clip">
        <span
          className="dsh-diff-code dsh-diff-code-inner"
          data-diff-code={spans === undefined ? undefined : ""}
        >
          {renderHighlightedText(cell.text, spans, searchQuery)}
        </span>
      </div>
    </div>
  );
});

const SplitLineRow = memo(function SplitLineRow({
  item,
  leftSpans,
  rightSpans,
  wrap,
  gutterDigits,
  selectable,
  leftSelected,
  rightSelected,
  isCurrentMatch,
  searchQuery,
  onSelectLine,
}: {
  readonly item: SplitLineItem;
  readonly leftSpans: readonly HighlightSpan[] | undefined;
  readonly rightSpans: readonly HighlightSpan[] | undefined;
  readonly wrap: boolean;
  readonly gutterDigits: number;
  readonly selectable: boolean;
  readonly leftSelected: boolean;
  readonly rightSelected: boolean;
  readonly isCurrentMatch: boolean;
  readonly searchQuery: string;
  readonly onSelectLine:
    | ((filePath: string, side: "L" | "R", lineNo: number, extend: boolean) => void)
    | undefined;
}) {
  return (
    <div
      className={`dsh-diff-row dsh-diff-split-row${wrap ? " dsh-diff-wrap" : ""}${isCurrentMatch ? " dsh-diff-search-current" : ""}`}
      style={gutterStyleFor(gutterDigits)}
      data-diff-split-row=""
    >
      <SplitCellView
        cell={item.left}
        side="L"
        filePath={item.filePath}
        spans={leftSpans}
        wrap={wrap}
        selectable={selectable}
        selected={leftSelected}
        searchQuery={searchQuery}
        onSelectLine={onSelectLine}
      />
      <SplitCellView
        cell={item.right}
        side="R"
        filePath={item.filePath}
        spans={rightSpans}
        wrap={wrap}
        selectable={selectable}
        selected={rightSelected}
        searchQuery={searchQuery}
        onSelectLine={onSelectLine}
      />
    </div>
  );
});

const GapRow = memo(function GapRow({
  item,
  onExpandGap,
  t,
}: {
  readonly item: GapItem;
  readonly onExpandGap:
    | ((filePath: string, gapIndex: number, expansion: GapExpansion) => void)
    | undefined;
  readonly t: DiffTranslate;
}) {
  const label =
    item.count === null
      ? t("gap.unchangedRest")
      : t("gap.unchanged", { count: item.count.toLocaleString("en-US") });

  if (item.count === null || item.count <= EXPAND_STEP) {
    return (
      <button
        type="button"
        className="dsh-diff-gap-btn"
        disabled={item.loading || onExpandGap === undefined}
        data-diff-gap={item.gapIndex}
        onClick={() =>
          onExpandGap?.(item.filePath, item.gapIndex, item.count === null ? "down" : "all")
        }
      >
        <IconChevronsUpDownOutlineRegular size={12} />
        <span>{label}</span>
      </button>
    );
  }

  return (
    <div className="dsh-diff-gap-bar" data-diff-gap={item.gapIndex}>
      {item.edge !== "leading" && (
        <button
          type="button"
          className="dsh-diff-gap-step"
          disabled={item.loading || onExpandGap === undefined}
          title={t("gap.expandDown", { count: String(EXPAND_STEP) })}
          onClick={() => onExpandGap?.(item.filePath, item.gapIndex, "down")}
        >
          <IconChevronDownOutlineRegular size={12} />
        </button>
      )}
      {item.edge !== "trailing" && (
        <button
          type="button"
          className="dsh-diff-gap-step"
          disabled={item.loading || onExpandGap === undefined}
          title={t("gap.expandUp", { count: String(EXPAND_STEP) })}
          onClick={() => onExpandGap?.(item.filePath, item.gapIndex, "up")}
        >
          <IconChevronUpOutlineRegular size={12} />
        </button>
      )}
      <span className="dsh-diff-gap-label">{label}</span>
      <button
        type="button"
        className="dsh-diff-gap-all"
        disabled={item.loading || onExpandGap === undefined}
        onClick={() => onExpandGap?.(item.filePath, item.gapIndex, "all")}
      >
        {t("gap.expandAll")}
      </button>
    </div>
  );
});

const MeasuredSlot = memo(function MeasuredSlot({
  index,
  wrap,
  onElement,
  children,
}: {
  readonly index: number;
  readonly wrap: boolean;
  readonly onElement: (index: number, el: HTMLDivElement | null) => void;
  readonly children: ReactNode;
}) {
  const refCb = useCallback(
    (el: HTMLDivElement | null) => {
      if (wrap) onElement(index, el);
    },
    [index, wrap, onElement],
  );
  return (
    <div ref={wrap ? refCb : undefined} data-dsh-diff-index={index} className="dsh-diff-slot">
      {children}
    </div>
  );
});

export const VirtualDiffView = forwardRef<VirtualDiffHandle, VirtualDiffViewProps>(
  function VirtualDiffView(
    {
      model,
      wrap,
      config,
      t,
      fileCards: cards = false,
      renderFileHeader,
      onExpandGap,
      selection,
      onSelectLine,
      onActiveFileChange,
      searchOpen: controlledSearchOpen,
      onSearchOpenChange,
      inlineComment,
    },
    ref,
  ) {
    const scrollerRef = useRef<HTMLDivElement>(null);
    const charRef = useRef<HTMLSpanElement>(null);
    const [charWidth, setCharWidth] = useState(7.8);
    const searchInputRef = useRef<HTMLInputElement>(null);
    const [scrollTop, setScrollTop] = useState(0);
    const [viewportHeight, setViewportHeight] = useState(600);
    const [scrollerWidth, setScrollerWidth] = useState(800);
    const cardInset = cards ? 12 : 0;
    const viewportWidth = scrollerWidth - 2 * cardInset;
    const [splitScrollX, setSplitScrollX] = useState(0);
    // Split cells have one gutter and 26px padding. Unified rows may have
    // two gutters, an 18px sign and 22px padding, but use the full viewport.
    const gutterWidth = model.gutterDigits * charWidth + 20;
    const splitWidth = model.maxSplitLineChars * charWidth + gutterWidth + 26;
    const unifiedWidth = model.maxLineChars * charWidth + 2 * gutterWidth + 40;
    const maxSplitScrollX =
      model.split && !wrap
        ? Math.ceil(Math.max(0, splitWidth - viewportWidth / 2, unifiedWidth - viewportWidth))
        : 0;
    const [measureVersion, setMeasureVersion] = useState(0);
    const commentRef = useRef<HTMLDivElement>(null);
    const resizedHeight = useRef("");
    const revealed = useRef<LineRangeSelection | null>(null);
    const [commentHeight, setCommentHeight] = useState(214);
    const hasComment = inlineComment != null;
    const commentIndex = useMemo(
      () => (selection && hasComment ? commentAnchor(model, selection) : -1),
      [model, selection, hasComment],
    );
    const space = useMemo(
      () => (commentIndex < 0 ? undefined : { index: commentIndex, height: commentHeight }),
      [commentIndex, commentHeight],
    );

    const [internalSearchOpen, setInternalSearchOpen] = useState(false);
    const searchOpen = controlledSearchOpen ?? internalSearchOpen;
    const setSearchOpen = useCallback(
      (next: boolean) => {
        setInternalSearchOpen(next);
        onSearchOpenChange?.(next);
      },
      [onSearchOpenChange],
    );
    const [searchText, setSearchText] = useState("");
    const [matchCursor, setMatchCursor] = useState(0);

    useLayoutEffect(() => {
      setSplitScrollX((prev) => Math.min(prev, maxSplitScrollX));
    }, [maxSplitScrollX]);

    // Estimate characters per column for wrap height estimation.
    const gutterPx = Math.max(36, model.gutterDigits * 7.8 + 20);
    const charsPerColumn = useMemo(() => {
      const colPx = model.split
        ? Math.max(120, viewportWidth / 2 - gutterPx - 26)
        : Math.max(160, viewportWidth - gutterPx * 2 - 44);
      return Math.max(16, Math.floor(colPx / 7.8));
    }, [model.split, viewportWidth, gutterPx]);

    // Retain measured wrap heights across model rebuilds when wrapping geometry
    // stays unchanged, so unchanged rows keep their exact heights and offsets.
    const measuredCacheRef = useRef<MeasuredHeightCache | null>(null);
    if (measuredCacheRef.current === null) {
      measuredCacheRef.current = new MeasuredHeightCache();
    }
    const wrapLayoutKey = `${wrap ? 1 : 0}:${cards ? 1 : 0}:${model.split ? 1 : 0}:${viewportWidth}:${charWidth}`;
    measuredCacheRef.current.syncLayout(wrapLayoutKey);

    // Build prefix-sum height index whenever the model or wrap mode changes.
    const heightIndex = useMemo(() => {
      const cache = measuredCacheRef.current;
      return new HeightIndex(model.items, wrap, charsPerColumn, cards, (item) => {
        const anchor = model.fileAnchors[item.fileIndex];
        return cache?.get(
          item,
          anchor?.gutterDigits ?? model.gutterDigits,
          anchor?.singleSide ?? null,
        );
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps -- width updates use `reestimateUnmeasured` below.
    }, [model, wrap, cards]);

    useEffect(() => {
      if (!wrap) return;
      if (heightIndex.reestimateUnmeasured(model.items, true, charsPerColumn)) {
        setMeasureVersion((v) => v + 1);
      }
    }, [heightIndex, model.items, wrap, charsPerColumn]);

    // Track scroll container dimensions via one ResizeObserver.
    useLayoutEffect(() => {
      const el = scrollerRef.current;
      if (el === null) return;
      const sync = () => {
        setViewportHeight(el.clientHeight || 600);
        setScrollerWidth(el.clientWidth || 800);
        setCharWidth(charRef.current?.getBoundingClientRect().width || 7.8);
      };
      sync();
      if (typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(sync);
      observer.observe(el);
      if (charRef.current) observer.observe(charRef.current);
      return () => {
        observer.disconnect();
      };
    }, []);

    // Single ResizeObserver for dynamic wrap-mode row heights.
    const mountedEls = useRef(new Map<Element, number>());
    const rowObserverRef = useRef<ResizeObserver | null>(null);
    const scrollTopRef = useRef(scrollTop);
    scrollTopRef.current = scrollTop;
    const spaceRef = useRef(space);
    spaceRef.current = space;

    useEffect(() => {
      if (!wrap || typeof ResizeObserver === "undefined") {
        rowObserverRef.current?.disconnect();
        rowObserverRef.current = null;
        mountedEls.current.clear();
        return;
      }
      const cache = measuredCacheRef.current;
      const observer = new ResizeObserver((entries) => {
        let changed = false;
        let anchorDelta = 0;
        const currentTop = scrollTopRef.current;
        const currentSpace = spaceRef.current;
        for (const entry of entries) {
          const index = mountedEls.current.get(entry.target);
          if (index === undefined) continue;
          const rectHeight = entry.contentRect.height;
          const item = model.items[index];
          if (
            item !== undefined &&
            cache !== null &&
            Number.isFinite(rectHeight) &&
            rectHeight > 0
          ) {
            const anchor = model.fileAnchors[item.fileIndex];
            cache.set(
              item,
              anchor?.gutterDigits ?? model.gutterDigits,
              anchor?.singleSide ?? null,
              rectHeight,
            );
          }
          const offsetBefore = heightIndex.offsetOf(index, currentSpace);
          const delta = heightIndex.setMeasuredHeight(index, rectHeight);
          if (delta !== 0) {
            changed = true;
            if (offsetBefore + heightIndex.heightOf(index) - delta < currentTop) {
              anchorDelta += delta;
            }
          }
        }
        if (anchorDelta !== 0 && scrollerRef.current !== null) {
          scrollerRef.current.scrollTop += anchorDelta;
          scrollTopRef.current = scrollerRef.current.scrollTop;
          setScrollTop(scrollerRef.current.scrollTop);
        }
        if (changed) {
          setMeasureVersion((v) => v + 1);
        }
      });
      rowObserverRef.current = observer;
      for (const el of mountedEls.current.keys()) observer.observe(el);
      return () => {
        observer.disconnect();
        rowObserverRef.current = null;
      };
    }, [wrap, heightIndex, model]);

    const handleRowElement = useCallback((index: number, el: HTMLDivElement | null) => {
      const observer = rowObserverRef.current;
      if (el === null) {
        for (const [node, idx] of mountedEls.current) {
          if (idx === index) {
            observer?.unobserve(node);
            mountedEls.current.delete(node);
          }
        }
        return;
      }
      mountedEls.current.set(el, index);
      observer?.observe(el);
    }, []);

    // Compute visible window.
    const windowRange = useMemo(() => {
      void measureVersion;
      return heightIndex.computeWindow(scrollTop, viewportHeight, config.overscanRows, space);
    }, [heightIndex, scrollTop, viewportHeight, config.overscanRows, measureVersion, space]);

    // Observe just the composer in both modes. Its last height survives virtualization.
    const mountedComment = commentIndex >= windowRange.start && commentIndex < windowRange.end;
    useLayoutEffect(() => {
      if (!hasComment) resizedHeight.current = "";
      const el = commentRef.current;
      if (!el) return;
      // The browser stores a manual resize on the textarea, which is evicted with the row.
      const input = el.querySelector("textarea");
      if (input && resizedHeight.current) input.style.height = resizedHeight.current;
      const measure = () => setCommentHeight(Math.ceil(el.getBoundingClientRect().height) || 214);
      measure();
      const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
      observer?.observe(el);
      return () => {
        resizedHeight.current = input?.style.height ?? "";
        observer?.disconnect();
      };
    }, [hasComment, mountedComment, commentIndex, model, cards]);

    // A backwards Shift-click may put the end of the range outside the window.
    // Reveal once per user selection, never on ordinary scroll-back or typing.
    useLayoutEffect(() => {
      const scroller = scrollerRef.current;
      if (!scroller || !selection || !space || revealed.current === selection) return;
      const el = commentRef.current;
      if (el && Math.ceil(el.getBoundingClientRect().height) !== space.height) return;
      // Wrap estimates can still be settling when we first reveal a selection.
      const top = el
        ? scroller.scrollTop + el.getBoundingClientRect().top - scroller.getBoundingClientRect().top
        : heightIndex.offsetOf(space.index + 1);
      const bottom = top + space.height;
      if (top < scroller.scrollTop || bottom > scroller.scrollTop + scroller.clientHeight) {
        scroller.scrollTop = Math.min(top, Math.max(0, bottom - scroller.clientHeight));
        setScrollTop(scroller.scrollTop);
      }
      if (el) {
        revealed.current = selection;
        el.querySelector("textarea")?.focus({ preventScroll: true });
      }
    }, [selection, space, heightIndex, mountedComment]);

    // Highlight controller (persists LRU cache across file switches within the tab).
    const hlController = useMemo(
      () =>
        new AsyncHighlightController({
          budgetMs: config.highlightBudgetMs,
          maxEntries: config.highlightCacheSize,
        }),
      // Recreate only on mount; live config updates go through `configure`.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [],
    );

    useEffect(() => {
      hlController.configure(config.highlightBudgetMs, config.highlightCacheSize);
    }, [hlController, config.highlightBudgetMs, config.highlightCacheSize]);

    useEffect(
      () => () => {
        hlController.dispose();
      },
      [hlController],
    );

    const hlVersion = useSyncExternalStore(
      hlController.subscribe,
      hlController.getVersion,
      hlController.getVersion,
    );

    // Unique languages present in the current model.
    const uniqueLanguages = useMemo(() => {
      const set = new Set<string>();
      for (const run of model.runs.values()) set.add(run.language);
      return [...set];
    }, [model.runs]);

    const highlightersRef = useRef(new Map<string, CodeHighlighter>());
    const [grammarEpoch, setGrammarEpoch] = useState(0);

    const handleLanguageHighlighter = useCallback(
      (lang: string, fn: CodeHighlighter) => {
        if (highlightersRef.current.get(lang) === fn) return;
        highlightersRef.current.set(lang, fn);
        hlController.setHighlighters(highlightersRef.current);
        setGrammarEpoch((e) => e + 1);
      },
      [hlController],
    );

    // Request asynchronous highlighting strictly for the current visible window.
    useEffect(() => {
      hlController.requestVisible(model, windowRange.start, windowRange.end);
    }, [hlController, model, windowRange.start, windowRange.end, grammarEpoch]);

    // Active file at viewport top (for pinned multi-file header & keyboard navigation).
    const firstVisibleIndex = useMemo(() => {
      void measureVersion;
      return heightIndex.findIndexAtOffset(scrollTop + 1, space);
    }, [heightIndex, scrollTop, measureVersion, space]);
    const activeAnchor = useMemo(
      () => findFileAnchorAtItem(model.fileAnchors, firstVisibleIndex),
      [model.fileAnchors, firstVisibleIndex],
    );
    const activeFile = useMemo(() => {
      if (activeAnchor === undefined) return undefined;
      const headerItem = model.items[activeAnchor.startItemIndex];
      return headerItem?.type === "file-header" ? headerItem.file : undefined;
    }, [activeAnchor, model.items]);

    const showPinnedHeader =
      !cards &&
      renderFileHeader !== undefined &&
      activeFile !== undefined &&
      activeAnchor !== undefined &&
      scrollTop > heightIndex.offsetOf(activeAnchor.startItemIndex, space) + 2;

    useEffect(() => {
      onActiveFileChange?.(activeAnchor?.path);
    }, [activeAnchor?.path, onActiveFileChange]);

    // Search matches across the full flat model.
    const normalizedQuery = searchText.trim().toLowerCase();
    const searchMatches = useMemo(
      () =>
        searchOpen && normalizedQuery.length > 0 ? searchFlatDiffModel(model, normalizedQuery) : [],
      [searchOpen, normalizedQuery, model],
    );

    useEffect(() => {
      setMatchCursor(0);
    }, [normalizedQuery, model]);

    const scrollToItem = useCallback(
      (index: number) => {
        const el = scrollerRef.current;
        if (el === null) return;
        const target = Math.max(
          0,
          heightIndex.offsetOf(index, space) - (renderFileHeader ? 40 : 12),
        );
        el.scrollTop = target;
        setScrollTop(target);
      },
      [heightIndex, renderFileHeader, space],
    );

    const scrollToFile = useCallback(
      (path: string) => {
        const anchor = model.fileAnchors.find((a) => a.path === path);
        if (anchor === undefined) return;
        const el = scrollerRef.current;
        if (el === null) return;
        const target = heightIndex.offsetOf(anchor.startItemIndex, space);
        el.scrollTop = target;
        setScrollTop(target);
      },
      [model.fileAnchors, heightIndex, space],
    );

    const jumpMatch = useCallback(
      (delta: number) => {
        if (searchMatches.length === 0) return;
        const next = (matchCursor + delta + searchMatches.length) % searchMatches.length;
        setMatchCursor(next);
        const itemIndex = searchMatches[next];
        if (itemIndex !== undefined) scrollToItem(itemIndex);
      },
      [searchMatches, matchCursor, scrollToItem],
    );

    useImperativeHandle(
      ref,
      () => ({
        scrollToFile,
        scrollToItem,
        openSearch: () => {
          setSearchOpen(true);
          requestAnimationFrame(() => {
            searchInputRef.current?.focus();
            searchInputRef.current?.select();
          });
        },
        getActiveFilePath: () => activeAnchor?.path,
      }),
      [scrollToFile, scrollToItem, setSearchOpen, activeAnchor?.path],
    );

    // Keyboard shortcut Ctrl/Cmd+F opens in-diff search.
    const handleRootKeyDown = useCallback(
      (event: KeyboardEvent<HTMLDivElement>) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
          event.preventDefault();
          event.stopPropagation();
          setSearchOpen(true);
          requestAnimationFrame(() => {
            searchInputRef.current?.focus();
            searchInputRef.current?.select();
          });
        } else if (event.key === "Escape" && searchOpen) {
          event.preventDefault();
          setSearchOpen(false);
        }
      },
      [searchOpen, setSearchOpen],
    );

    const handleWheel = useCallback(
      (event: WheelEvent<HTMLDivElement>) => {
        if (!model.split || wrap || maxSplitScrollX <= 0) return;
        const dx = Math.abs(event.deltaX) > 0 ? event.deltaX : event.shiftKey ? event.deltaY : 0;
        if (dx === 0) return;
        setSplitScrollX((prev) => Math.max(0, Math.min(maxSplitScrollX, prev + dx)));
      },
      [model.split, wrap, maxSplitScrollX],
    );

    const handleScroll = useCallback((event: UIEvent<HTMLDivElement>) => {
      const nextTop = event.currentTarget.scrollTop;
      scrollTopRef.current = nextTop;
      setScrollTop(nextTop);
    }, []);

    const currentMatchItemIndex = searchMatches.length > 0 ? searchMatches[matchCursor] : undefined;

    const rootStyle = useMemo(
      (): CSSProperties =>
        ({
          "--dsh-diff-gutter-w": `calc(${model.gutterDigits}ch + 20px)`,
          "--dsh-diff-line-h": `${CODE_LINE_HEIGHT}px`,
          "--dsh-diff-scroll-x": `${splitScrollX}px`,
          "--dsh-diff-card-inset": `${cardInset}px`,
          "--dsh-diff-comment-width": `${viewportWidth}px`,
          "--dsh-diff-card-gap": `${FILE_CARD_GAP}px`,
          "--dsh-diff-header-height": `${FILE_HEADER_HEIGHT}px`,
        }) as CSSProperties,
      [model.gutterDigits, splitScrollX, cardInset, viewportWidth],
    );

    const trackStyle = useMemo((): CSSProperties => {
      const base: CSSProperties = {
        height: `${windowRange.totalHeight}px`,
      };
      if (!model.split && !wrap) {
        base.minWidth = `calc(${model.maxLineChars}ch + ${model.gutterDigits * 2 + 10}ch + ${2 * cardInset}px)`;
      }
      return base;
    }, [
      windowRange.totalHeight,
      model.split,
      wrap,
      model.maxLineChars,
      model.gutterDigits,
      cardInset,
    ]);

    // Position the virtual slice in layout space (`top`, not `transform`) so
    // `position: sticky` file headers inside `.dsh-diff-file-card` resolve against
    // their real document offset instead of getting shifted down by `topOffset`.
    const sliceStyle = useMemo(
      (): CSSProperties => ({
        top: `${windowRange.topOffset}px`,
      }),
      [windowRange.topOffset],
    );

    const selectable = onSelectLine !== undefined;

    // Render visible items slice. `hlVersion` is read to subscribe to async highlight frames.
    void hlVersion;
    const fileHeader = (file: DiffFileSectionInput, pinned: boolean) => (
      <div className="dsh-diff-file-header-wrap" data-diff-file={file.path}>
        {renderFileHeader ? (
          renderFileHeader(file, pinned)
        ) : (
          <div className="dsh-diff-default-file-header">{file.display}</div>
        )}
      </div>
    );
    const renderedRows: ReactNode[] = [];
    let fileRows: ReactNode[] = [];
    for (let i = windowRange.start; i < windowRange.end; i += 1) {
      const item = model.items[i]!;
      const isCurrent = currentMatchItemIndex === i;
      let node: ReactNode;
      switch (item.type) {
        case "file-header":
          node = cards ? null : fileHeader(item.file, false);
          break;
        case "notice":
          node = (
            <div className={`dsh-diff-notice-row dsh-diff-notice-${item.tone}`} data-diff-notice="">
              {item.text}
            </div>
          );
          break;
        case "hunk-header":
          node = (
            <div className="dsh-diff-hunk-header" data-diff-hunk-header="">
              {item.header}
            </div>
          );
          break;
        case "gap":
          node = <GapRow item={item} onExpandGap={onExpandGap} t={t} />;
          break;
        case "unified-line": {
          const anchor = model.fileAnchors[item.fileIndex];
          const selected =
            isLineSelected(selection, item.filePath, "L", item.oldNo) ||
            isLineSelected(selection, item.filePath, "R", item.newNo);
          node = (
            <UnifiedLineRow
              item={item}
              syncScroll={model.split && !wrap}
              spans={hlController.getSpans(item.hlKey, item.text)}
              wrap={wrap}
              gutterDigits={anchor?.gutterDigits ?? model.gutterDigits}
              singleSide={anchor?.singleSide ?? null}
              selectable={selectable}
              selected={selected}
              isCurrentMatch={isCurrent}
              searchQuery={normalizedQuery}
              onSelectLine={onSelectLine}
            />
          );
          break;
        }
        case "split-line": {
          const anchor = model.fileAnchors[item.fileIndex];
          const leftSel = isLineSelected(selection, item.filePath, "L", item.left?.no ?? null);
          const rightSel = isLineSelected(selection, item.filePath, "R", item.right?.no ?? null);
          node = (
            <SplitLineRow
              item={item}
              leftSpans={hlController.getSpans(item.leftHlKey, item.left?.text)}
              rightSpans={hlController.getSpans(item.rightHlKey, item.right?.text)}
              wrap={wrap}
              gutterDigits={anchor?.gutterDigits ?? model.gutterDigits}
              selectable={selectable}
              leftSelected={leftSel}
              rightSelected={rightSel}
              isCurrentMatch={isCurrent}
              searchQuery={normalizedQuery}
              onSelectLine={onSelectLine}
            />
          );
          break;
        }
      }

      // Keep partial files open at the edges of the virtual window.
      const row = (
        <MeasuredSlot key={item.key} index={i} wrap={wrap} onElement={handleRowElement}>
          {node}
        </MeasuredSlot>
      );
      const rows = cards ? fileRows : renderedRows;
      if (!cards || item.type !== "file-header") rows.push(row);
      if (i === commentIndex) {
        rows.push(
          <div key="inline-comment" ref={commentRef} className="dsh-diff-inline-comment">
            {inlineComment}
          </div>,
        );
      }
      if (!cards) continue;
      const anchor = model.fileAnchors[item.fileIndex]!;
      const end = i === anchor.endItemIndex;
      if (end || i === windowRange.end - 1) {
        const start = anchor.startItemIndex >= windowRange.start;
        const header = model.items[anchor.startItemIndex];
        renderedRows.push(
          <div
            key={anchor.fileIndex}
            className="dsh-diff-file-card"
            data-start={start || undefined}
            data-end={end || undefined}
          >
            {header?.type === "file-header" && fileHeader(header.file, !start)}
            {fileRows}
          </div>,
        );
        fileRows = [];
      }
    }

    return (
      <div
        className="dsh-diff-viewport-host"
        style={rootStyle}
        tabIndex={-1}
        onKeyDown={handleRootKeyDown}
      >
        {uniqueLanguages.map((lang) => (
          <LangSubscriber key={lang} language={lang} onHighlighter={handleLanguageHighlighter} />
        ))}

        {searchOpen && (
          <div className="dsh-diff-search-bar" role="search">
            <IconSearchOutlineRegular size={14} className="dsh-diff-search-icon" />
            <input
              ref={searchInputRef}
              type="text"
              className="dsh-diff-search-input"
              value={searchText}
              placeholder={t("toolbar.searchPlaceholder")}
              onChange={(e) => {
                setSearchText(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  jumpMatch(e.shiftKey ? -1 : 1);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setSearchOpen(false);
                }
              }}
            />
            <span className="dsh-diff-search-count">
              {searchMatches.length === 0
                ? t("toolbar.searchNoMatches")
                : `${matchCursor + 1} / ${searchMatches.length}`}
            </span>
            <button
              type="button"
              className="dsh-diff-icon-btn"
              aria-label={t("toolbar.searchPrev")}
              disabled={searchMatches.length === 0}
              onClick={() => {
                jumpMatch(-1);
              }}
            >
              <IconChevronUpOutlineRegular size={14} />
            </button>
            <button
              type="button"
              className="dsh-diff-icon-btn"
              aria-label={t("toolbar.searchNext")}
              disabled={searchMatches.length === 0}
              onClick={() => {
                jumpMatch(1);
              }}
            >
              <IconChevronDownOutlineRegular size={14} />
            </button>
            <button
              type="button"
              className="dsh-diff-icon-btn"
              aria-label={t("toolbar.close")}
              onClick={() => {
                setSearchOpen(false);
              }}
            >
              <IconCloseOutlineRegular size={14} />
            </button>
          </div>
        )}

        {showPinnedHeader && activeFile !== undefined && renderFileHeader !== undefined && (
          <div className="dsh-diff-pinned-header" data-diff-pinned-file={activeFile.path}>
            {renderFileHeader(activeFile, true)}
          </div>
        )}

        <div
          ref={scrollerRef}
          className={`dsh-diff-scroller${model.split ? " dsh-diff-mode-split" : " dsh-diff-mode-unified"}${wrap ? " dsh-diff-mode-wrap" : " dsh-diff-mode-nowrap"}`}
          data-diff-fast-scroll=""
          data-forge-changes-scroll=""
          onScroll={handleScroll}
          onWheel={handleWheel}
        >
          <span ref={charRef} aria-hidden="true" style={{ position: "absolute", width: "1ch" }} />
          <div className="dsh-diff-track" style={trackStyle}>
            <div className="dsh-diff-window" style={sliceStyle}>
              {renderedRows}
            </div>
          </div>
        </div>

        {model.split && !wrap && maxSplitScrollX > 0 && (
          <div className="dsh-diff-hscroll-bar" aria-label="Horizontal diff scroll">
            <input
              type="range"
              className="dsh-diff-hscroll-range"
              min={0}
              max={maxSplitScrollX}
              value={splitScrollX}
              onChange={(e) => {
                setSplitScrollX(Number(e.target.value));
              }}
            />
          </div>
        )}
      </div>
    );
  },
);
