/**
 * Behavioral tests verifying refresh & scroll stability in `dsh-diff-fast`:
 * - Refreshing with an unchanged payload preserves snapshot & viewed-mark
 *   identities and keeps expanded gaps / fetched file texts intact.
 * - Partial refreshes preserve gap state for unchanged files while dropping
 *   stale state on modified/removed files or scope/head transitions.
 * - Rebuilding a wrap-mode `HeightIndex` with `MeasuredHeightCache` retains
 *   measured row heights across model rebuilds and gap expansions so
 *   `ResizeObserver` produces zero scroll-anchor drift, while clearing cached
 *   heights when wrapping geometry changes.
 */

import { describe, expect, test } from "bun:test";
import {
  buildFlatDiffModel,
  revealGap,
  type DiffFileSectionInput,
  type FlatDiffModel,
} from "../src/client/engine/diff-model.ts";
import {
  CODE_LINE_HEIGHT,
  HeightIndex,
  MeasuredHeightCache,
} from "../src/client/engine/virtualizer.ts";
import type { ForgeDiffFile } from "../src/client/forge/protocol.ts";
import {
  EMPTY_DIFF_SNAPSHOT,
  mergeViewedMarks,
  reconcileDiffSnapshot,
  type LoadedDiffData,
} from "../src/client/forge/snapshot.ts";

function makeForgeFile(
  path: string,
  digest: string,
  lines: readonly string[] = [" const a = 1;", "-const b = 2;", "+const b = 3;"],
): ForgeDiffFile {
  const additions = lines.filter((l) => l.startsWith("+")).length;
  const deletions = lines.filter((l) => l.startsWith("-")).length;
  return {
    path,
    previousPath: null,
    status: "modified",
    binary: false,
    oversized: false,
    untracked: false,
    submodule: false,
    additions,
    deletions,
    hunks: [
      {
        oldStart: 10,
        oldLines: lines.length - additions,
        newStart: 10,
        newLines: lines.length - deletions,
        lines: [...lines],
      },
    ],
    layer: "implementation",
    digest,
  };
}

function buildIndexWithCache(
  model: FlatDiffModel,
  cache: MeasuredHeightCache,
  charsPerColumn: number,
  fileCards = true,
): HeightIndex {
  return new HeightIndex(model.items, true, charsPerColumn, fileCards, (item) => {
    const anchor = model.fileAnchors[item.fileIndex];
    return cache.get(item, anchor?.gutterDigits ?? model.gutterDigits, anchor?.singleSide ?? null);
  });
}

describe("Forge refresh snapshot reconciliation workflow", () => {
  test("no-change refresh preserves snapshot identity, expanded gaps, file texts, and viewed marks", () => {
    const makeLocalPayload = (): LoadedDiffData => ({
      kind: "local",
      base: "main",
      omitted: 0,
      scope: { kind: "branch", base: null, commits: null },
      worktree: "/repo",
      files: [makeForgeFile("src/a.ts", "d-a"), makeForgeFile("src/b.ts", "d-b")],
    });

    const loaded = reconcileDiffSnapshot(EMPTY_DIFF_SNAPSHOT, makeLocalPayload());
    const withGap = {
      ...loaded,
      openGaps: { "src/a.ts": revealGap(undefined, 0, "down") },
      fileTexts: { "src/a.ts": Array.from({ length: 20 }, (_, i) => `line ${i + 1}`) },
    };

    // Refresh returns a freshly deserialized identical payload.
    const afterRefresh = reconcileDiffSnapshot(withGap, makeLocalPayload());
    expect(afterRefresh).toBe(withGap);
    expect(afterRefresh.data).toBe(withGap.data);
    expect(afterRefresh.openGaps).toBe(withGap.openGaps);
    expect(afterRefresh.fileTexts).toBe(withGap.fileTexts);

    // PR refresh with identical payload and identical host viewed marks stays stable too.
    const makePrPayload = (): LoadedDiffData => ({
      kind: "change",
      headSha: "abc123",
      localAhead: 0,
      fileUrls: { "src/a.ts": "https://example.test/a.ts" },
      files: [makeForgeFile("src/a.ts", "d-a")],
    });
    const prLoaded = reconcileDiffSnapshot(EMPTY_DIFF_SNAPSHOT, makePrPayload());
    expect(reconcileDiffSnapshot(prLoaded, makePrPayload())).toBe(prLoaded);

    const viewed = { "src/a.ts": "d-a" };
    expect(mergeViewedMarks(viewed, { "src/a.ts": "d-a" })).toBe(viewed);
    expect(mergeViewedMarks(viewed, { "src/a.ts": "d-a", "src/b.ts": "d-b" })).toEqual({
      "src/a.ts": "d-a",
      "src/b.ts": "d-b",
    });
  });

  test("partial refresh retains expanded gaps on unchanged files and drops stale state on edited files or scope changes", () => {
    const initialPayload: LoadedDiffData = {
      kind: "local",
      base: "main",
      omitted: 0,
      scope: { kind: "branch", base: null, commits: null },
      worktree: "/repo",
      files: [makeForgeFile("src/a.ts", "d-a"), makeForgeFile("src/b.ts", "d-b")],
    };

    const withGaps = {
      ...reconcileDiffSnapshot(EMPTY_DIFF_SNAPSHOT, initialPayload),
      openGaps: {
        "src/a.ts": revealGap(undefined, 0, "down"),
        "src/b.ts": revealGap(undefined, 0, "down"),
      },
      fileTexts: {
        "src/a.ts": ["a1", "a2"],
        "src/b.ts": ["b1", "b2"],
      },
    };

    // Only src/b.ts changed on refresh.
    const partialRefresh = reconcileDiffSnapshot(withGaps, {
      ...initialPayload,
      files: [
        makeForgeFile("src/a.ts", "d-a"),
        makeForgeFile("src/b.ts", "d-b-v2", [" const a = 1;", "-const b = 2;", "+const b = 4;"]),
      ],
    });
    expect(partialRefresh).not.toBe(withGaps);
    expect(partialRefresh.openGaps["src/a.ts"]).toBe(withGaps.openGaps["src/a.ts"]);
    expect(partialRefresh.fileTexts["src/a.ts"]).toBe(withGaps.fileTexts["src/a.ts"]);
    expect(partialRefresh.openGaps["src/b.ts"]).toBeUndefined();
    expect(partialRefresh.fileTexts["src/b.ts"]).toBeUndefined();

    // Switching scope resets expanded gaps and fetched file texts even when file hunks match.
    const switchedScope = reconcileDiffSnapshot(partialRefresh, {
      ...initialPayload,
      scope: { kind: "unstaged" },
    });
    expect(Object.keys(switchedScope.openGaps)).toHaveLength(0);
    expect(Object.keys(switchedScope.fileTexts)).toHaveLength(0);
  });
});

describe("Wrap-mode scroll-anchor stability across model rebuilds", () => {
  test("rebuilding a wrapped HeightIndex preserves measured heights and yields zero anchor delta on re-observation", () => {
    const makeSections = (
      openGaps?: ReadonlyMap<number, { top: number; bottom: number }>,
    ): DiffFileSectionInput[] => {
      const fullLines = Array.from({ length: 45 }, (_, i) => `const context_line_${i + 1} = "x";`);
      return [
        {
          key: "src/wrapped.ts:digest-1",
          path: "src/wrapped.ts",
          display: "src/wrapped.ts",
          status: "modified",
          additions: 12,
          deletions: 12,
          hunks: [
            {
              oldStart: 1,
              oldLines: 14,
              newStart: 1,
              newLines: 14,
              lines: Array.from({ length: 26 }, (_, i) =>
                i % 2 === 0
                  ? `-const oldLongSymbol_${i} = "payload_${i}";`
                  : `+const newLongSymbol_${i} = "payload_${i}";`,
              ),
            },
            {
              oldStart: 35,
              oldLines: 4,
              newStart: 35,
              newLines: 4,
              lines: [
                " const tailA = 1;",
                "-const tailB = 2;",
                "+const tailB = 3;",
                " const tailC = 4;",
              ],
            },
          ],
          language: "typescript",
          showHeader: true,
          expanded: true,
          showGaps: true,
          fullLines: openGaps ? fullLines : undefined,
          openGaps,
        },
      ];
    };

    const cache = new MeasuredHeightCache();
    cache.syncLayout("1:1:1:776:7.8");

    const model1 = buildFlatDiffModel(makeSections(), true);
    const index1 = buildIndexWithCache(model1, cache, 48);

    // Simulate real browser wrap measurements that differ from character-count estimates.
    const measuredHeights = new Map<number, number>();
    for (let i = 0; i < model1.items.length; i += 1) {
      const item = model1.items[i]!;
      if (item.type !== "split-line") continue;
      const actualHeight = i % 3 === 0 ? CODE_LINE_HEIGHT * 3 : CODE_LINE_HEIGHT * 2;
      index1.setMeasuredHeight(i, actualHeight);
      const anchor = model1.fileAnchors[item.fileIndex];
      cache.set(
        item,
        anchor?.gutterDigits ?? model1.gutterDigits,
        anchor?.singleSide ?? null,
        actualHeight,
      );
      measuredHeights.set(i, actualHeight);
    }

    const scrollTop = index1.offsetOf(10);
    const winBefore = index1.computeWindow(scrollTop, 220, 6);

    // Rebuild model + HeightIndex (simulating a refresh or sibling file edit).
    const model2 = buildFlatDiffModel(makeSections(), true);
    const index2 = buildIndexWithCache(model2, cache, 48);
    const winAfter = index2.computeWindow(scrollTop, 220, 6);

    expect(winAfter).toEqual(winBefore);

    // Re-observing every mounted row in the new ResizeObserver produces zero delta (no scroll drift).
    let anchorDelta = 0;
    for (let i = winAfter.start; i < winAfter.end; i += 1) {
      const actual = measuredHeights.get(i);
      if (actual === undefined) continue;
      const delta = index2.setMeasuredHeight(i, actual);
      expect(delta).toBe(0);
      if (index2.offsetOf(i) + index2.heightOf(i) - delta < scrollTop) {
        anchorDelta += delta;
      }
    }
    expect(anchorDelta).toBe(0);

    // Expanding the gap shifts segment/row indices, yet previously measured hunk rows keep their heights.
    const modelExpanded = buildFlatDiffModel(makeSections(revealGap(undefined, 1, "down")), true);
    const indexExpanded = buildIndexWithCache(modelExpanded, cache, 48);
    const tailRowIndex = modelExpanded.items.findIndex(
      (item) => item.type === "split-line" && item.right?.text.includes("tailB = 3"),
    );
    expect(tailRowIndex).toBeGreaterThan(-1);
    const originalTailIndex = model1.items.findIndex(
      (item) => item.type === "split-line" && item.right?.text.includes("tailB = 3"),
    );
    expect(indexExpanded.heightOf(tailRowIndex)).toBe(measuredHeights.get(originalTailIndex)!);

    // Resizing the viewport invalidates stale wrap-width measurements.
    cache.syncLayout("1:1:1:500:7.8");
    const indexResized = buildIndexWithCache(model2, cache, 30);
    expect(indexResized.heightOf(tailRowIndex - 20)).not.toBe(CODE_LINE_HEIGHT * 3);
  });
});
