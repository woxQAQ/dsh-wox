/**
 * Unified flat virtual-row model for both single-file (Deliverables) and
 * multi-file (Forge) diffs.
 *
 * Every diff surface projects into a single contiguous array of `VirtualItem`
 * entries with O(1) random access, precomputed `maxLineChars` (eliminating
 * CSS `minmax(max-content, 100%)` grid layout stalls), and sorted `fileOffsets`
 * for O(log F) active-file tracking and instant file jumping.
 */

export interface DiffHunkInput {
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly string[];
}

export interface GapReveal {
  readonly top: number;
  readonly bottom: number;
}

export type GapExpansion = "down" | "up" | "all";
export type GapEdge = "leading" | "middle" | "trailing";

export const EXPAND_STEP = 20;

export interface NumberedRow {
  readonly kind: "add" | "del" | "context";
  readonly old: number | null;
  readonly new: number | null;
  readonly text: string;
}

export interface SplitCell {
  readonly kind: "add" | "del" | "context";
  readonly no: number;
  readonly text: string;
}

export interface SplitPair {
  readonly left: SplitCell | null;
  readonly right: SplitCell | null;
}

export interface DiffFileSectionInput {
  /** Stable unique key for caching & identity (e.g. `${path}:${digest}`). */
  readonly key: string;
  readonly path: string;
  readonly display: string;
  readonly previousPath?: string | null | undefined;
  readonly status?: "added" | "deleted" | "modified" | "renamed" | undefined;
  readonly binary?: boolean | undefined;
  readonly oversized?: boolean | undefined;
  readonly untracked?: boolean | undefined;
  readonly submodule?: boolean | undefined;
  readonly additions: number;
  readonly deletions: number;
  readonly hunks: readonly DiffHunkInput[];
  readonly language: string | undefined;
  /** Whether the file header is shown and the file can collapse (multi-file mode). */
  readonly showHeader: boolean;
  /** Whether the file's hunks are currently expanded. */
  readonly expanded: boolean;
  /** Optional whole new-side file lines for expanding gaps between hunks. */
  readonly fullLines?: readonly string[] | undefined;
  /** Whether the full file text is currently loading for gap expansion. */
  readonly loadingText?: boolean | undefined;
  /** Per-gap expansion counts (used when `showGaps` is true). */
  readonly openGaps?: ReadonlyMap<number, GapReveal> | undefined;
  /** Whether unchanged gaps between hunks render as expandable gap rows. */
  readonly showGaps?: boolean | undefined;
  /** Optional one-line notes above the hunks (e.g. created/deleted/coarse). */
  readonly notices?:
    | readonly { readonly kind: "info" | "warning"; readonly text: string }[]
    | undefined;
  /** Opaque caller metadata attached to the file header row. */
  readonly meta?: unknown;
}

export interface FileHeaderItem {
  readonly type: "file-header";
  readonly key: string;
  readonly fileIndex: number;
  readonly file: DiffFileSectionInput;
}

export interface NoticeItem {
  readonly type: "notice";
  readonly key: string;
  readonly fileIndex: number;
  readonly tone: "info" | "warning";
  readonly text: string;
}

export interface HunkHeaderItem {
  readonly type: "hunk-header";
  readonly key: string;
  readonly fileIndex: number;
  readonly fileKey: string;
  readonly header: string;
}

export interface GapItem {
  readonly type: "gap";
  readonly key: string;
  readonly fileIndex: number;
  readonly filePath: string;
  readonly gapIndex: number;
  readonly count: number | null;
  readonly edge: GapEdge;
  readonly loading: boolean;
}

export interface UnifiedLineItem {
  readonly type: "unified-line";
  readonly key: string;
  readonly fileIndex: number;
  readonly fileKey: string;
  readonly filePath: string;
  readonly language: string | undefined;
  readonly runId: string;
  readonly indexInRun: number;
  readonly kind: "add" | "del" | "context";
  readonly oldNo: number | null;
  readonly newNo: number | null;
  readonly text: string;
  readonly hlKey: string;
}

export interface SplitLineItem {
  readonly type: "split-line";
  readonly key: string;
  readonly fileIndex: number;
  readonly fileKey: string;
  readonly filePath: string;
  readonly language: string | undefined;
  readonly leftRunId: string | null;
  readonly leftIndexInRun: number;
  readonly rightRunId: string | null;
  readonly rightIndexInRun: number;
  readonly left: SplitCell | null;
  readonly right: SplitCell | null;
  readonly leftHlKey: string | null;
  readonly rightHlKey: string | null;
}

export type VirtualItem =
  | FileHeaderItem
  | NoticeItem
  | HunkHeaderItem
  | GapItem
  | UnifiedLineItem
  | SplitLineItem;

/** One contiguous sequence of lines on one side of a file for contextual syntax highlighting. */
export interface HighlightRun {
  readonly runId: string;
  readonly language: string;
  readonly texts: readonly string[];
  readonly hlKeys: readonly string[];
}

export interface FileAnchor {
  readonly fileIndex: number;
  readonly path: string;
  readonly startItemIndex: number;
  readonly endItemIndex: number;
  readonly gutterDigits: number;
  readonly singleSide: "L" | "R" | null;
}

export interface FlatDiffModel {
  readonly items: readonly VirtualItem[];
  readonly fileAnchors: readonly FileAnchor[];
  readonly runs: ReadonlyMap<string, HighlightRun>;
  readonly maxLineChars: number;
  readonly maxSplitLineChars: number;
  readonly gutterDigits: number;
  readonly split: boolean;
  readonly totalCodeLines: number;
}

export function stripCr(text: string): string {
  return text.endsWith("\r") ? text.slice(0, -1) : text;
}

export function textLines(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

export function matchesHunks(lines: readonly string[], hunks: readonly DiffHunkInput[]): boolean {
  return hunks.every((hunk) => {
    let at = hunk.newStart - 1;
    for (const line of hunk.lines) {
      const sign = line.charAt(0);
      if (sign === "-" || sign === "\\") continue;
      if (lines[at] !== line.slice(1)) return false;
      at += 1;
    }
    return true;
  });
}

export function hunkRows(hunk: DiffHunkInput): NumberedRow[] {
  let oldNo = hunk.oldStart;
  let newNo = hunk.newStart;
  const rows: NumberedRow[] = [];
  for (const line of hunk.lines) {
    const sign = line.charAt(0);
    const text = stripCr(line.slice(1));
    if (sign === "+") rows.push({ kind: "add", old: null, new: newNo++, text });
    else if (sign === "-") rows.push({ kind: "del", old: oldNo++, new: null, text });
    else if (sign !== "\\") rows.push({ kind: "context", old: oldNo++, new: newNo++, text });
  }
  return rows;
}

export function splitRows(rows: readonly NumberedRow[]): SplitPair[] {
  const paired: SplitPair[] = [];
  let deleted: SplitCell[] = [];
  let added: SplitCell[] = [];

  const flush = (): void => {
    const count = Math.max(deleted.length, added.length);
    for (let at = 0; at < count; at += 1) {
      paired.push({ left: deleted[at] ?? null, right: added[at] ?? null });
    }
    deleted = [];
    added = [];
  };

  for (const row of rows) {
    if (row.kind === "del") {
      if (added.length > 0) flush();
      deleted.push({ kind: "del", no: row.old!, text: row.text });
    } else if (row.kind === "add") {
      added.push({ kind: "add", no: row.new!, text: row.text });
    } else {
      flush();
      paired.push({
        left: { kind: "context", no: row.old!, text: row.text },
        right: { kind: "context", no: row.new!, text: row.text },
      });
    }
  }
  flush();
  return paired;
}

export function revealGap(
  open: ReadonlyMap<number, GapReveal> | undefined,
  index: number,
  expansion: GapExpansion,
): ReadonlyMap<number, GapReveal> {
  const previous = open?.get(index) ?? { top: 0, bottom: 0 };
  const next =
    expansion === "all"
      ? { top: Number.POSITIVE_INFINITY, bottom: 0 }
      : expansion === "down"
        ? { ...previous, top: previous.top + EXPAND_STEP }
        : { ...previous, bottom: previous.bottom + EXPAND_STEP };
  return new Map([...(open ?? []), [index, next]]);
}

export function formatHunkHeader(hunk: DiffHunkInput): string {
  return `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`;
}

function endsNewSide(hunk: DiffHunkInput): boolean {
  let previous = "-";
  for (const line of hunk.lines) {
    if (line.startsWith("\\") && !previous.startsWith("-")) return true;
    previous = line;
  }
  return false;
}

type Segment =
  | { readonly kind: "rows"; readonly header: string | null; readonly rows: readonly NumberedRow[] }
  | {
      readonly kind: "gap";
      readonly index: number;
      readonly count: number | null;
      readonly edge: GapEdge;
    };

function buildFileSegments(file: DiffFileSectionInput): Segment[] {
  if (!file.showGaps) {
    return file.hunks.map((hunk) => ({
      kind: "rows" as const,
      header: formatHunkHeader(hunk),
      rows: hunkRows(hunk),
    }));
  }

  const lines = file.fullLines;
  const open = file.openGaps;
  const segments: Segment[] = [];
  let rows: NumberedRow[] = [];

  const flush = (): void => {
    if (rows.length > 0) {
      segments.push({ kind: "rows", header: null, rows });
      rows = [];
    }
  };

  const pushContext = (
    known: readonly string[],
    first: number,
    last: number,
    offset: number,
  ): void => {
    for (let lineNo = first; lineNo <= last; lineNo += 1) {
      const text = known[lineNo - 1];
      if (text === undefined) continue;
      rows.push({ kind: "context", old: lineNo + offset, new: lineNo, text: stripCr(text) });
    }
  };

  const pushGap = (index: number, from: number, to: number | null, offset: number): void => {
    const edge: GapEdge =
      index === 0 ? "leading" : index === file.hunks.length ? "trailing" : "middle";
    const reveal = open?.get(index);
    if (lines === undefined || to === null || reveal === undefined) {
      flush();
      segments.push({ kind: "gap", index, count: to === null ? null : to - from + 1, edge });
      return;
    }
    const total = to - from + 1;
    const top = Math.min(reveal.top, total);
    const bottom = Math.min(reveal.bottom, total - top);
    pushContext(lines, from, from + top - 1, offset);
    if (top + bottom < total) {
      flush();
      segments.push({ kind: "gap", index, count: total - top - bottom, edge });
    }
    pushContext(lines, to - bottom + 1, to, offset);
  };

  let newEnd = 0;
  let oldEnd = 0;
  for (let index = 0; index < file.hunks.length; index += 1) {
    const hunk = file.hunks[index]!;
    if (hunk.newStart - 1 > newEnd) {
      pushGap(index, newEnd + 1, hunk.newStart - 1, hunk.oldStart - hunk.newStart);
    }
    rows.push(...hunkRows(hunk));
    newEnd = hunk.newStart + hunk.newLines - 1;
    oldEnd = hunk.oldStart + hunk.oldLines - 1;
  }

  const last = file.hunks.at(-1);
  if (
    last !== undefined &&
    file.status !== "added" &&
    file.status !== "deleted" &&
    !endsNewSide(last)
  ) {
    if (lines === undefined) {
      pushGap(file.hunks.length, newEnd + 1, null, oldEnd - newEnd);
    } else if (lines.length > newEnd) {
      pushGap(file.hunks.length, newEnd + 1, lines.length, oldEnd - newEnd);
    }
  }
  flush();
  return segments;
}

/**
 * Project one or more files into a single flat virtual-row model.
 */
export function buildFlatDiffModel(
  files: readonly DiffFileSectionInput[],
  requestedSplit: boolean,
): FlatDiffModel {
  const items: VirtualItem[] = [];
  const fileAnchors: FileAnchor[] = [];
  const runs = new Map<string, HighlightRun>();
  let maxLineChars = 40;
  let maxSplitLineChars: number | null = null;
  let maxLineNo = 99;
  let totalCodeLines = 0;

  for (let fileIndex = 0; fileIndex < files.length; fileIndex += 1) {
    const file = files[fileIndex]!;
    const startItemIndex = items.length;

    if (file.showHeader) {
      items.push({
        type: "file-header",
        key: `fh:${file.key}`,
        fileIndex,
        file,
      });
    }

    let fileMaxLineNo = 1;
    let fileHasOld = false;
    let fileHasNew = false;

    if (file.expanded) {
      if (file.notices !== undefined) {
        for (let nIdx = 0; nIdx < file.notices.length; nIdx += 1) {
          const notice = file.notices[nIdx]!;
          items.push({
            type: "notice",
            key: `nt:${file.key}:${nIdx}`,
            fileIndex,
            tone: notice.kind,
            text: notice.text,
          });
        }
      }

      if (!file.binary && !file.oversized && file.hunks.length > 0) {
        const useSplit = requestedSplit && file.additions > 0 && file.deletions > 0;
        const segments = buildFileSegments(file);
        const lang = file.language;

        for (let segIdx = 0; segIdx < segments.length; segIdx += 1) {
          const seg = segments[segIdx]!;
          if (seg.kind === "gap") {
            items.push({
              type: "gap",
              key: `gap:${file.key}:${seg.index}`,
              fileIndex,
              filePath: file.path,
              gapIndex: seg.index,
              count: seg.count,
              edge: seg.edge,
              loading: file.loadingText === true,
            });
            continue;
          }

          if (seg.header !== null) {
            items.push({
              type: "hunk-header",
              key: `hh:${file.key}:${segIdx}`,
              fileIndex,
              fileKey: file.key,
              header: seg.header,
            });
          }

          // Build per-side contiguous runs for contextual syntax highlighting.
          // Context lines share one key across old/new so split view tokenizes
          // them once rather than twice.
          const oldRunId = `${file.key}:s${segIdx}:old`;
          const newRunId = `${file.key}:s${segIdx}:new`;
          const oldTexts: string[] = [];
          const oldKeys: string[] = [];
          const newTexts: string[] = [];
          const newKeys: string[] = [];
          const oldPosByNo = new Map<number, number>();
          const newPosByNo = new Map<number, number>();

          for (const row of seg.rows) {
            if (row.text.length > maxLineChars) maxLineChars = row.text.length;
            if (useSplit) maxSplitLineChars = Math.max(maxSplitLineChars ?? 0, row.text.length);
            if (row.old !== null) {
              fileHasOld = true;
              if (row.old > fileMaxLineNo) fileMaxLineNo = row.old;
              if (row.old > maxLineNo) maxLineNo = row.old;
            }
            if (row.new !== null) {
              fileHasNew = true;
              if (row.new > fileMaxLineNo) fileMaxLineNo = row.new;
              if (row.new > maxLineNo) maxLineNo = row.new;
            }

            if (row.kind === "context") {
              const ctxKey = `${file.key}:s${segIdx}:ctx:${row.old}:${row.new}`;
              if (lang !== undefined) {
                oldPosByNo.set(row.old!, oldTexts.length);
                oldTexts.push(row.text);
                oldKeys.push(ctxKey);
                newPosByNo.set(row.new!, newTexts.length);
                newTexts.push(row.text);
                newKeys.push(ctxKey);
              }
            } else if (row.kind === "del") {
              if (lang !== undefined) {
                oldPosByNo.set(row.old!, oldTexts.length);
                oldTexts.push(row.text);
                oldKeys.push(`${file.key}:s${segIdx}:del:${row.old}`);
              }
            } else {
              if (lang !== undefined) {
                newPosByNo.set(row.new!, newTexts.length);
                newTexts.push(row.text);
                newKeys.push(`${file.key}:s${segIdx}:add:${row.new}`);
              }
            }
          }

          if (lang !== undefined) {
            if (oldTexts.length > 0) {
              runs.set(oldRunId, {
                runId: oldRunId,
                language: lang,
                texts: oldTexts,
                hlKeys: oldKeys,
              });
            }
            if (newTexts.length > 0) {
              runs.set(newRunId, {
                runId: newRunId,
                language: lang,
                texts: newTexts,
                hlKeys: newKeys,
              });
            }
          }

          if (useSplit) {
            const pairs = splitRows(seg.rows);
            totalCodeLines += pairs.length;
            for (let rowIdx = 0; rowIdx < pairs.length; rowIdx += 1) {
              const pair = pairs[rowIdx]!;
              const left = pair.left;
              const right = pair.right;
              // For context rows, both sides share the identical `ctx:` highlight key
              // and we point both sides at `newRunId` so only one side tokenizes it.
              const leftIsCtx = left !== null && left.kind === "context" && right !== null;
              const leftHlKey =
                left === null
                  ? null
                  : leftIsCtx
                    ? `${file.key}:s${segIdx}:ctx:${left.no}:${right.no}`
                    : `${file.key}:s${segIdx}:del:${left.no}`;
              const rightHlKey =
                right === null
                  ? null
                  : leftIsCtx
                    ? `${file.key}:s${segIdx}:ctx:${left.no}:${right.no}`
                    : `${file.key}:s${segIdx}:add:${right.no}`;

              items.push({
                type: "split-line",
                key: `sp:${file.key}:${segIdx}:${rowIdx}`,
                fileIndex,
                fileKey: file.key,
                filePath: file.path,
                language: lang,
                leftRunId:
                  left === null || lang === undefined ? null : leftIsCtx ? newRunId : oldRunId,
                leftIndexInRun:
                  left === null || lang === undefined
                    ? -1
                    : leftIsCtx
                      ? (newPosByNo.get(right.no) ?? -1)
                      : (oldPosByNo.get(left.no) ?? -1),
                rightRunId: right === null || lang === undefined ? null : newRunId,
                rightIndexInRun:
                  right === null || lang === undefined ? -1 : (newPosByNo.get(right.no) ?? -1),
                left,
                right,
                leftHlKey,
                rightHlKey,
              });
            }
          } else {
            totalCodeLines += seg.rows.length;
            for (let rowIdx = 0; rowIdx < seg.rows.length; rowIdx += 1) {
              const row = seg.rows[rowIdx]!;
              const isDel = row.kind === "del";
              const hlKey =
                row.kind === "context"
                  ? `${file.key}:s${segIdx}:ctx:${row.old}:${row.new}`
                  : isDel
                    ? `${file.key}:s${segIdx}:del:${row.old}`
                    : `${file.key}:s${segIdx}:add:${row.new}`;
              const runId = isDel ? oldRunId : newRunId;
              const indexInRun =
                lang === undefined
                  ? -1
                  : isDel
                    ? (oldPosByNo.get(row.old!) ?? -1)
                    : (newPosByNo.get(row.new!) ?? -1);

              items.push({
                type: "unified-line",
                key: `un:${file.key}:${segIdx}:${rowIdx}`,
                fileIndex,
                fileKey: file.key,
                filePath: file.path,
                language: lang,
                runId,
                indexInRun,
                kind: row.kind,
                oldNo: row.old,
                newNo: row.new,
                text: row.text,
                hlKey,
              });
            }
          }
        }
      }
    }

    const singleSide: "L" | "R" | null =
      file.status === "added" || (!fileHasOld && fileHasNew)
        ? "R"
        : file.status === "deleted" || (fileHasOld && !fileHasNew)
          ? "L"
          : null;

    const minDigits = singleSide === null ? 2 : 3;
    fileAnchors.push({
      fileIndex,
      path: file.path,
      startItemIndex,
      endItemIndex: Math.max(startItemIndex, items.length - 1),
      gutterDigits: Math.max(minDigits, String(fileMaxLineNo).length),
      singleSide,
    });
  }

  return {
    items,
    fileAnchors,
    runs,
    maxLineChars,
    maxSplitLineChars: maxSplitLineChars ?? 0,
    gutterDigits: Math.max(2, String(maxLineNo).length),
    // Collapsed and one-sided files contribute no split rows.
    split: maxSplitLineChars !== null,
    totalCodeLines,
  };
}

export interface LineRangeSelection {
  readonly filePath: string;
  readonly side: "L" | "R";
  readonly startLine: number;
  readonly endLine: number;
}

/** Resolve the last selected line in the current layout, including expanded gaps. */
export function commentAnchor(model: FlatDiffModel, selection: LineRangeSelection): number {
  const file = model.fileAnchors.find((a) => a.path === selection.filePath);
  if (!file) return -1;
  const left = selection.side === "L";
  for (let i = file.startItemIndex; i <= file.endItemIndex; i++) {
    const item = model.items[i];
    if (item?.type === "unified-line" && (left ? item.oldNo : item.newNo) === selection.endLine)
      return i;
    if (item?.type === "split-line" && (left ? item.left : item.right)?.no === selection.endLine)
      return i;
  }
  return -1;
}

/**
 * Find the file anchor containing `itemIndex` in O(log F).
 */
export function findFileAnchorAtItem(
  anchors: readonly FileAnchor[],
  itemIndex: number,
): FileAnchor | undefined {
  if (anchors.length === 0) return undefined;
  let lo = 0;
  let hi = anchors.length - 1;
  let best = anchors[0];
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const anchor = anchors[mid]!;
    if (anchor.startItemIndex <= itemIndex) {
      best = anchor;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/**
 * Fast case-insensitive substring search across all flat diff items, including
 * off-screen rows not currently mounted in the DOM.
 */
export function searchFlatDiffModel(model: FlatDiffModel, rawQuery: string): number[] {
  const query = rawQuery.trim().toLowerCase();
  if (query.length === 0) return [];
  const matches: number[] = [];
  for (let i = 0; i < model.items.length; i += 1) {
    const item = model.items[i]!;
    if (item.type === "unified-line") {
      if (item.text.toLowerCase().includes(query)) matches.push(i);
    } else if (item.type === "split-line") {
      const leftHit = item.left !== null && item.left.text.toLowerCase().includes(query);
      const rightHit = item.right !== null && item.right.text.toLowerCase().includes(query);
      if (leftHit || rightHit) matches.push(i);
    } else if (item.type === "file-header") {
      if (item.file.path.toLowerCase().includes(query)) matches.push(i);
    }
  }
  return matches;
}
