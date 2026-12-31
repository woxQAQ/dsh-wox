/**
 * Pure state model and structural reconciliation for loaded Forge diff snapshots.
 *
 * Keeping diff payload, expanded gaps, and fetched full-file texts in one
 * snapshot lets refreshes that return an identical diff keep the exact previous
 * object references (preventing downstream model rebuilds and scroll drift),
 * while partial updates preserve expanded gaps on unchanged files.
 */

import type { DiffHunkInput, GapReveal } from "../engine/diff-model.ts";
import type { ForgeCommitRange, ForgeDiffFile, ForgeLocalScope } from "./protocol.ts";

export type LoadedDiffData =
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

export type FileTextEntry = readonly string[] | "loading";

export interface ForgeDiffSnapshot {
  readonly data: LoadedDiffData | null;
  readonly openGaps: Readonly<Record<string, ReadonlyMap<number, GapReveal>>>;
  readonly fileTexts: Readonly<Record<string, FileTextEntry>>;
}

export const EMPTY_DIFF_SNAPSHOT: ForgeDiffSnapshot = {
  data: null,
  openGaps: {},
  fileTexts: {},
};

function sameCommitRange(a: ForgeCommitRange | null, b: ForgeCommitRange | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return a.from === b.from && a.to === b.to;
}

function sameLocalScope(a: ForgeLocalScope, b: ForgeLocalScope): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "branch" && b.kind === "branch") {
    return a.base === b.base && sameCommitRange(a.commits, b.commits);
  }
  return true;
}

function sameStringRecord(
  a: Readonly<Record<string, string>>,
  b: Readonly<Record<string, string>>,
): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  for (const key of aKeys) {
    if (!Object.hasOwn(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}

function sameHunks(a: readonly DiffHunkInput[], b: readonly DiffHunkInput[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ha = a[i]!;
    const hb = b[i]!;
    if (
      ha.oldStart !== hb.oldStart ||
      ha.oldLines !== hb.oldLines ||
      ha.newStart !== hb.newStart ||
      ha.newLines !== hb.newLines ||
      ha.lines.length !== hb.lines.length
    ) {
      return false;
    }
    for (let j = 0; j < ha.lines.length; j += 1) {
      if (ha.lines[j] !== hb.lines[j]) return false;
    }
  }
  return true;
}

function sameDiffFile(a: ForgeDiffFile, b: ForgeDiffFile): boolean {
  if (a === b) return true;
  return (
    a.path === b.path &&
    a.previousPath === b.previousPath &&
    a.status === b.status &&
    a.binary === b.binary &&
    a.oversized === b.oversized &&
    a.untracked === b.untracked &&
    a.submodule === b.submodule &&
    a.additions === b.additions &&
    a.deletions === b.deletions &&
    a.layer === b.layer &&
    a.digest === b.digest &&
    sameHunks(a.hunks, b.hunks)
  );
}

function sameDiffFiles(a: readonly ForgeDiffFile[], b: readonly ForgeDiffFile[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!sameDiffFile(a[i]!, b[i]!)) return false;
  }
  return true;
}

export function sameLoadedDiffData(prev: LoadedDiffData | null, next: LoadedDiffData): boolean {
  if (prev === next) return true;
  if (prev === null || prev.kind !== next.kind) return false;
  if (prev.kind === "local" && next.kind === "local") {
    return (
      prev.base === next.base &&
      prev.omitted === next.omitted &&
      prev.worktree === next.worktree &&
      sameLocalScope(prev.scope, next.scope) &&
      sameDiffFiles(prev.files, next.files)
    );
  }
  if (prev.kind === "change" && next.kind === "change") {
    return (
      prev.headSha === next.headSha &&
      prev.localAhead === next.localAhead &&
      sameStringRecord(prev.fileUrls, next.fileUrls) &&
      sameDiffFiles(prev.files, next.files)
    );
  }
  return false;
}

function retainRecord<T>(
  record: Readonly<Record<string, T>>,
  allowedPaths: ReadonlySet<string>,
): Readonly<Record<string, T>> {
  const keys = Object.keys(record);
  if (keys.length === 0) return record;
  let removed = false;
  const next: Record<string, T> = {};
  for (const key of keys) {
    if (allowedPaths.has(key)) next[key] = record[key]!;
    else removed = true;
  }
  return removed ? next : record;
}

/**
 * Reconcile a freshly fetched diff payload against the current snapshot.
 *
 * - Returns `prev` untouched when the payload has no changes.
 * - Preserves `openGaps` and `fileTexts` for unchanged files within the same
 *   local scope or PR head revision, dropping state for changed/removed files.
 */
export function reconcileDiffSnapshot(
  prev: ForgeDiffSnapshot,
  next: LoadedDiffData,
): ForgeDiffSnapshot {
  if (sameLoadedDiffData(prev.data, next)) return prev;

  const sameContext =
    prev.data !== null &&
    prev.data.kind === next.kind &&
    (prev.data.kind === "local" && next.kind === "local"
      ? sameLocalScope(prev.data.scope, next.scope)
      : prev.data.kind === "change" && next.kind === "change"
        ? prev.data.headSha === next.headSha
        : false);

  if (!sameContext || prev.data === null) {
    return {
      data: next,
      openGaps: Object.keys(prev.openGaps).length === 0 ? prev.openGaps : {},
      fileTexts: Object.keys(prev.fileTexts).length === 0 ? prev.fileTexts : {},
    };
  }

  const prevByPath = new Map<string, ForgeDiffFile>();
  for (const file of prev.data.files) prevByPath.set(file.path, file);

  const unchangedPaths = new Set<string>();
  for (const file of next.files) {
    const existing = prevByPath.get(file.path);
    if (existing !== undefined && sameDiffFile(existing, file)) {
      unchangedPaths.add(file.path);
    }
  }

  return {
    data: next,
    openGaps: retainRecord(prev.openGaps, unchangedPaths),
    fileTexts: retainRecord(prev.fileTexts, unchangedPaths),
  };
}

/** Merge host viewed marks without allocating a new map when nothing changed. */
export function mergeViewedMarks(
  prev: Record<string, string>,
  incoming: Readonly<Record<string, string>>,
): Record<string, string> {
  let changed = false;
  for (const [path, digest] of Object.entries(incoming)) {
    if (prev[path] !== digest) {
      changed = true;
      break;
    }
  }
  return changed ? { ...prev, ...incoming } : prev;
}
