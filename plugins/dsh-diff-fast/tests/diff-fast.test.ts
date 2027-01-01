/**
 * Behavioral & integration tests for `dsh-diff-fast`:
 * - Multi-file 20,000+ line virtualization, active-file pinning, off-screen search, and wrap re-measurement
 * - Visible-first, time-sliced, context-deduplicated, LRU-bounded syntax highlighting
 * - Multi-hunk gap expansion & stale-text rejection
 * - Deliverables HTTP cache lifecycle (missing/error/retry/reset)
 * - Real built `lib/client.js` ModuleLoader registration, external-require audit, and keyed-slot priority shadowing
 */

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { LauncherItem, TabProvider, WorkbenchResource } from "../../_shared/workbench.ts";
import {
  buildFlatDiffModel,
  commentAnchor,
  findFileAnchorAtItem,
  revealGap,
  searchFlatDiffModel,
  matchesHunks,
  textLines,
  type DiffFileSectionInput,
} from "../src/client/engine/diff-model.ts";
import {
  buildFileTree,
  collectViewedTreePaths,
  filesInTreeOrder,
  filterFileTree,
  type FileTreeEntry,
} from "../src/client/engine/file-tree.ts";
import {
  CODE_LINE_HEIGHT,
  FILE_CARD_GAP,
  FILE_HEADER_HEIGHT,
  HeightIndex,
} from "../src/client/engine/virtualizer.ts";
import { AsyncHighlightController } from "../src/client/engine/highlighter.ts";
import {
  DELIVERABLES_TAB_KEY,
  DIFF_FAST_SLOT_PRIORITY,
  DeliverablesDataCache,
  parseChangesReviewAddress,
} from "../src/client/deliverables/data.ts";
import { FORGE_CHANGES_TAB_KEY, parseForgeChangesAddress } from "../src/client/forge/protocol.ts";
import {
  DIFF_FENCE_KEYS,
  DIFF_FENCE_SLOT_ID,
  DIFF_FENCE_SLOT_NAME,
} from "../src/client/session/diff-parser.ts";

const PLUGIN_ROOT = resolve(import.meta.dir, "..");

function makeLargeMultiFileDiff(fileCount: number, linesPerFile: number): DiffFileSectionInput[] {
  const files: DiffFileSectionInput[] = [];
  for (let f = 0; f < fileCount; f += 1) {
    const lines: string[] = [];
    for (let l = 0; l < linesPerFile; l += 1) {
      if (l % 7 === 0) lines.push(`-const oldVal_${f}_${l} = ${l} // deleted line`);
      else if (l % 7 === 1) lines.push(`+const newVal_${f}_${l} = ${l * 2} // needle_${f}_${l}`);
      else lines.push(` const ctx_${f}_${l} = "unchanged context line ${f}:${l}"`);
    }
    const added = lines.filter((s) => s.startsWith("+")).length;
    const deleted = lines.filter((s) => s.startsWith("-")).length;
    files.push({
      key: `src/module-${f}.ts:digest-${f}`,
      path: `src/module-${f}.ts`,
      display: `src/module-${f}.ts`,
      status: "modified",
      additions: added,
      deletions: deleted,
      hunks: [
        {
          oldStart: 1,
          oldLines: lines.length - added,
          newStart: 1,
          newLines: lines.length - deleted,
          lines,
        },
      ],
      language: "typescript",
      showHeader: true,
      expanded: true,
      showGaps: false,
    });
  }
  return files;
}

describe("Large multi-file diff virtualization & navigation workflow", () => {
  test("windows a 100-file, 20,000+ line diff into <= 70 mounted rows, tracks pinned file, and jumps to off-screen search matches", () => {
    const sections = makeLargeMultiFileDiff(100, 220);
    const t0 = performance.now();
    const model = buildFlatDiffModel(sections, true);
    const index = new HeightIndex(model.items, false, 80);
    const elapsedMs = performance.now() - t0;

    // Building the full 100-file model + prefix-sum height index stays fast (< 250ms even in CI).
    expect(model.totalCodeLines).toBeGreaterThan(18_000);
    expect(elapsedMs).toBeLessThan(250);

    // Viewport of 660px (~30 lines) with 15 overscan rows mounts only ~62 rows out of ~19,000+.
    const win = index.computeWindow(0, 660, 15);
    expect(win.end - win.start).toBeLessThan(70);
    expect(win.totalHeight).toBeGreaterThan(350_000);

    // Off-screen search locates a needle deep in file #87 and scrolls straight into its window.
    const matches = searchFlatDiffModel(model, "needle_87_141");
    expect(matches.length).toBe(1);
    const matchIndex = matches[0]!;
    const matchOffset = index.offsetOf(matchIndex);
    const jumpedWin = index.computeWindow(matchOffset, 660, 15);
    expect(matchIndex).toBeGreaterThanOrEqual(jumpedWin.start);
    expect(matchIndex).toBeLessThan(jumpedWin.end);

    // O(log F) active-file anchor resolves the exact file at scrolled position.
    const activeAnchor = findFileAnchorAtItem(
      model.fileAnchors,
      index.findIndexAtOffset(matchOffset),
    );
    expect(activeAnchor?.path).toBe("src/module-87.ts");
    expect(activeAnchor?.singleSide).toBeNull();
    expect(activeAnchor?.gutterDigits).toBe(3);

    // Single-side added/deleted files collapse to one compact gutter column sized per file.
    const mixed = buildFlatDiffModel(
      [
        {
          key: "new.json:1",
          path: "new.json",
          display: "new.json",
          status: "added",
          additions: 6,
          deletions: 0,
          hunks: [
            {
              oldStart: 1,
              oldLines: 0,
              newStart: 1,
              newLines: 6,
              lines: ["+1", "+2", "+3", "+4", "+5", "+6"],
            },
          ],
          language: "json",
          showHeader: true,
          expanded: true,
        },
        {
          key: "huge.ts:1",
          path: "huge.ts",
          display: "huge.ts",
          status: "modified",
          additions: 1,
          deletions: 1,
          hunks: [
            { oldStart: 12000, oldLines: 1, newStart: 12000, newLines: 1, lines: ["-a", "+b"] },
          ],
          language: "typescript",
          showHeader: true,
          expanded: true,
        },
      ],
      true,
    );
    expect(mixed.fileAnchors[0]!.singleSide).toBe("R");
    expect(mixed.fileAnchors[0]!.gutterDigits).toBe(3);
    expect(mixed.fileAnchors[1]!.singleSide).toBeNull();
    expect(mixed.fileAnchors[1]!.gutterDigits).toBe(5);
  });

  test("comment anchors use the end line on the requested side and file, across layout changes", () => {
    const sections = makeLargeMultiFileDiff(2, 50);
    const selection = { filePath: sections[1]!.path, side: "R" as const, startLine: 1, endLine: 7 };
    for (const split of [false, true]) {
      const model = buildFlatDiffModel(sections, split);
      const right = commentAnchor(model, selection);
      const left = commentAnchor(model, { ...selection, side: "L" });
      expect(right).toBeGreaterThan(model.fileAnchors[1]!.startItemIndex);
      expect(right).toBe(searchFlatDiffModel(model, "needle_1_8")[0]!);
      expect(left).toBe(split ? right : right - 1);
      expect(commentAnchor(model, { ...selection, endLine: 1000 })).toBe(-1);
      expect(commentAnchor(model, { ...selection, filePath: "missing" })).toBe(-1);
      const folded = buildFlatDiffModel(
        sections.map((f) => ({ ...f, expanded: false })),
        split,
      );
      expect(commentAnchor(folded, selection)).toBe(-1);
    }
  });

  test("a full-width comment survives virtual eviction and resizing without changing measured code heights", () => {
    const sections = makeLargeMultiFileDiff(2, 220);
    for (const wrap of [false, true]) {
      const model = buildFlatDiffModel(sections, true);
      const heights = new HeightIndex(model.items, wrap, 80, true);
      const index = model.fileAnchors[0]!.endItemIndex;
      if (wrap) heights.setMeasuredHeight(index, CODE_LINE_HEIGHT * 3);
      const boundary = heights.offsetOf(index + 1);
      const total = heights.totalHeight;
      for (const height of [214, 398, 120]) {
        const space = { index, height };
        expect(heights.findIndexAtOffset(boundary, space)).toBe(index);
        expect(heights.findIndexAtOffset(boundary + height - 1, space)).toBe(index);
        expect(heights.findIndexAtOffset(boundary + height, space)).toBe(index + 1);
        const below = heights.computeWindow(boundary + height, 100, 0, space);
        expect(below.start).toBe(index + 1);
        expect(below.topOffset).toBe(boundary + height);
        expect(below.totalHeight).toBe(total + height);
        expect(heights.computeWindow(boundary + 5, 50, 0, space).start).toBe(index);
        expect(heights.heightOf(index)).toBe(wrap ? 3 * CODE_LINE_HEIGHT : CODE_LINE_HEIGHT);
      }
      const last = { index: model.items.length - 1, height: 214 };
      expect(heights.computeWindow(total + 120, 90, 0, last).start).toBe(last.index);
      expect(heights.offsetOf(index + 1)).toBe(boundary);
      expect(heights.totalHeight).toBe(total);
    }
  });

  test("file card gaps survive folding and wrap width changes without shifting later anchors", () => {
    const sections = makeLargeMultiFileDiff(3, 50).map((file, i) => ({
      ...file,
      expanded: i !== 0,
    }));
    const model = buildFlatDiffModel(sections, true);
    const plain = new HeightIndex(model.items, true, 80);
    const cards = new HeightIndex(model.items, true, 80, true);
    expect(cards.offsetOf(model.fileAnchors[1]!.startItemIndex)).toBe(
      FILE_HEADER_HEIGHT + FILE_CARD_GAP,
    );
    for (const width of [30, 100]) {
      plain.reestimateUnmeasured(model.items, true, width);
      cards.reestimateUnmeasured(model.items, true, width);
      for (const { startItemIndex, fileIndex } of model.fileAnchors) {
        expect(cards.offsetOf(startItemIndex) - plain.offsetOf(startItemIndex)).toBe(
          fileIndex * FILE_CARD_GAP,
        );
      }
      expect(cards.totalHeight - plain.totalHeight).toBe(sections.length * FILE_CARD_GAP);
    }
  });

  test("wrap-mode dynamic height measurement updates prefix sums accurately without drifting downstream offsets", () => {
    const sections = makeLargeMultiFileDiff(3, 50);
    const model = buildFlatDiffModel(sections, false);
    const index = new HeightIndex(model.items, true, 40);

    const beforeTotal = index.totalHeight;
    const beforeDownstream = index.offsetOf(60);
    const delta = index.setMeasuredHeight(10, CODE_LINE_HEIGHT * 4);
    expect(delta).toBeGreaterThan(0);
    expect(index.offsetOf(60)).toBe(beforeDownstream + delta);
    expect(index.totalHeight).toBe(beforeTotal + delta);
  });
});

describe("Visible-first, time-sliced, context-deduplicated syntax highlighting workflow", () => {
  test("never blocks render, cancels skipped off-screen scrolls, deduplicates split context lines, compacts spans, and enforces LRU cap", () => {
    const sections = makeLargeMultiFileDiff(2, 160);
    const model = buildFlatDiffModel(sections, true);

    const scheduledFrames: Array<() => void> = [];
    let fakeNow = 0;
    const tokenizedCalls: number[] = [];

    const controller = new AsyncHighlightController({
      budgetMs: 4,
      maxEntries: 500,
      scheduleFrame: (cb) => {
        scheduledFrames.push(cb);
        return () => {
          const idx = scheduledFrames.indexOf(cb);
          if (idx >= 0) scheduledFrames.splice(idx, 1);
        };
      },
      now: () => fakeNow,
    });

    controller.setHighlighters(
      new Map([
        [
          "typescript",
          (code: string) => {
            const lines = code.split("\n");
            tokenizedCalls.push(lines.length);
            fakeNow += 2.5; // Simulate 2.5ms Shiki work per chunk
            return lines.map((line) => [
              { text: line.slice(0, 5), style: { color: "var(--shiki-token-keyword)" } },
              { text: " ", style: { color: "var(--shiki-foreground)" } },
              { text: line.slice(6, 12), style: { color: "var(--shiki-token-keyword)" } },
              { text: line.slice(12), style: { color: "var(--shiki-token-string)" } },
            ]);
          },
        ],
      ]),
    );

    let notifications = 0;
    controller.subscribe(() => {
      notifications += 1;
    });

    // 1. Initial visible request schedules asynchronously without calling Shiki synchronously.
    controller.requestVisible(model, 0, 30);
    expect(tokenizedCalls.length).toBe(0);
    expect(scheduledFrames.length).toBe(1);

    // 2. Rapid scroll to row 200..230 replaces the stale queue before the frame runs.
    controller.requestVisible(model, 200, 230);
    expect(tokenizedCalls.length).toBe(0);

    // 3. Drain frames until visible window is highlighted.
    while (scheduledFrames.length > 0) {
      const frame = scheduledFrames.shift()!;
      frame();
    }
    expect(notifications).toBeGreaterThan(0);

    // Rows 2..15 (scrolled past before frame) were NEVER tokenized.
    const skippedItem = model.items[5];
    if (skippedItem?.type === "split-line") {
      expect(controller.getSpans(skippedItem.rightHlKey)).toBeUndefined();
    }

    // Visible context rows share one highlight key across left & right and have compacted spans + interned styles.
    const visibleCtx = model.items
      .slice(200, 230)
      .find(
        (item) =>
          item.type === "split-line" &&
          item.left?.kind === "context" &&
          item.right?.kind === "context",
      );
    expect(visibleCtx).toBeDefined();
    if (visibleCtx?.type === "split-line") {
      expect(visibleCtx.leftHlKey).toBe(visibleCtx.rightHlKey);
      const spans = controller.getSpans(visibleCtx.leftHlKey);
      expect(spans).toBeDefined();
      // Whitespace between two identical-color keyword tokens was merged into one span!
      expect(spans!.length).toBe(2);
      expect(spans![0]!.style).toBe(controller.getSpans(visibleCtx.rightHlKey)![0]!.style);
    }

    // 4. LRU eviction keeps cache bounded when requesting across a large range.
    controller.configure(100, 500);
    controller.requestVisible(model, 0, model.items.length);
    while (scheduledFrames.length > 0) scheduledFrames.shift()!();
    // Earlier evicted keys are gone while the latest highlighted keys remain cached.
    const lastLine = [...model.items]
      .reverse()
      .find((i) => i.type === "split-line" && i.rightHlKey !== null);
    if (lastLine?.type === "split-line") {
      expect(controller.getSpans(lastLine.rightHlKey)).toBeDefined();
    }

    controller.dispose();
  });
});

describe("Multi-hunk gap expansion & stale file text validation", () => {
  test("reveals unchanged context rows step-by-step and merges fully revealed gaps", () => {
    const fullFile = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    const hunks = [
      { oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: [" line 1", "+line 2"] },
      { oldStart: 35, oldLines: 2, newStart: 36, newLines: 2, lines: [" line 36", "+line 37"] },
    ];
    const baseFile: DiffFileSectionInput = {
      key: "gap.ts:1",
      path: "gap.ts",
      display: "gap.ts",
      status: "modified",
      additions: 2,
      deletions: 0,
      hunks,
      language: "typescript",
      showHeader: true,
      expanded: true,
      showGaps: true,
    };

    expect(matchesHunks(fullFile, hunks)).toBe(true);
    expect(matchesHunks(textLines("mutated\nfile\n"), hunks)).toBe(false);

    // Initially, lines 3..35 (33 lines) collapse into gap #1 and trailing lines collapse into gap #2.
    const initial = buildFlatDiffModel([baseFile], false);
    const initialGaps = initial.items.filter((i) => i.type === "gap");
    expect(initialGaps.length).toBe(2);
    expect(initialGaps[0]!.count).toBe(33);
    expect(initialGaps[1]!.count).toBeNull();

    // Expanding gap #1 down by one step (20 lines) leaves 13 hidden lines.
    const step1Open = revealGap(undefined, 1, "down");
    const afterStep1 = buildFlatDiffModel(
      [{ ...baseFile, fullLines: fullFile, openGaps: step1Open }],
      false,
    );
    const gap1AfterStep = afterStep1.items.find((i) => i.type === "gap" && i.gapIndex === 1);
    expect(gap1AfterStep?.type === "gap" ? gap1AfterStep.count : -1).toBe(13);

    // Expanding gap #1 all removes gap #1 completely and shows all 33 context lines inline.
    const allOpen = revealGap(step1Open, 1, "all");
    const afterAll = buildFlatDiffModel(
      [{ ...baseFile, fullLines: fullFile, openGaps: allOpen }],
      false,
    );
    expect(afterAll.items.some((i) => i.type === "gap" && i.gapIndex === 1)).toBe(false);
    expect(afterAll.totalCodeLines).toBe(4 + 33);
  });
});

describe("Deliverables & Forge address parsing and cache lifecycle", () => {
  test("parses valid resource addresses and rejects malformed ones", () => {
    expect(
      parseChangesReviewAddress("dsh-resource://changes-review/session/sess%201/42/3"),
    ).toEqual({
      sessionId: "sess 1" as never,
      seq: 42,
      turn: 3,
    });
    expect(
      parseChangesReviewAddress("dsh-resource://changes-review/session/s1/bad/1"),
    ).toBeUndefined();

    expect(parseForgeChangesAddress("dsh-resource://forge-changes/sess-1/local")).toEqual({
      sessionId: "sess-1" as never,
      source: { kind: "local" },
    });
    expect(
      parseForgeChangesAddress(
        "dsh-resource://forge-changes/sess-1/change/https%3A%2F%2Fgithub.com%2Fa%2Fb%2Fpull%2F9",
      ),
    ).toEqual({
      sessionId: "sess-1" as never,
      source: { kind: "change", url: "https://github.com/a/b/pull/9" },
    });
    expect(parseForgeChangesAddress("dsh-resource://other/sess-1/local")).toBeUndefined();
  });

  test("DeliverablesDataCache caches hits, maps 404 to missing, retries errors, and clears on reset", async () => {
    const origFetch = globalThis.fetch;
    let diffAttempts = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("changes.summary")) {
        return new Response(
          JSON.stringify({
            turn: 1,
            cwd: "/repo",
            files: [{ path: "a.ts", display: "a.ts", added: 1, deleted: 0 }],
            total: 1,
            added: 1,
            deleted: 0,
          }),
          { status: 200 },
        );
      }
      diffAttempts += 1;
      if (diffAttempts === 1) return new Response("fail", { status: 500 });
      if (diffAttempts === 2) {
        return new Response(
          JSON.stringify({
            kind: "text",
            path: "a.ts",
            display: "a.ts",
            before: true,
            after: true,
            coarse: false,
            hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 2, lines: [" a", "+b"] }],
          }),
          { status: 200 },
        );
      }
      return new Response("gone", { status: 404 });
    }) as typeof fetch;

    try {
      const cache = new DeliverablesDataCache();
      const sid = "s1" as never;
      await cache.loadSummary(sid, 10);
      expect(typeof cache.getSummary(sid, 10)).toBe("object");

      // First diff read fails -> retryable error state.
      await cache.loadDiff(sid, 10, 0);
      expect(cache.getDiff(sid, 10, 0)).toBe("error");

      // Second read retries automatically and caches the text diff.
      await cache.loadDiff(sid, 10, 0);
      expect(typeof cache.getDiff(sid, 10, 0)).toBe("object");

      // Third read hits cache without fetching again.
      await cache.loadDiff(sid, 10, 0);
      expect(diffAttempts).toBe(2);

      // Reset clears cache; next read gets 404 -> 'missing'.
      cache.reset();
      expect(cache.getDiff(sid, 10, 0)).toBeUndefined();
      await cache.loadDiff(sid, 10, 0);
      expect(cache.getDiff(sid, 10, 0)).toBe("missing");

      cache.dispose();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe("Directory-organized file tree workflow", () => {
  test("compacts single-directory chains, sorts directories before files, aligns tree order, filters by current/previous path, and bubbles viewed status", () => {
    const files: FileTreeEntry[] = [
      { path: "README.md", previousPath: null, additions: 3, deletions: 1, binary: false },
      {
        path: "src/client/engine/virtualizer.ts",
        previousPath: null,
        additions: 10,
        deletions: 2,
        binary: false,
      },
      {
        path: "src/client/engine/diff-model.ts",
        previousPath: "src/legacy/model.ts",
        additions: 5,
        deletions: 0,
        binary: false,
      },
      {
        path: "src/client/forge/ForgeChangesView.tsx",
        previousPath: null,
        additions: 40,
        deletions: 12,
        binary: false,
      },
      { path: "a/b/c/deep.ts", previousPath: null, additions: 1, deletions: 0, binary: false },
    ];

    const tree = buildFileTree(files);
    // Root has directories sorted before root files (`a/b/c`, `src/client`, `README.md`).
    expect(tree.map((n) => `${n.kind}:${n.name}`)).toEqual([
      "directory:a/b/c",
      "directory:src/client",
      "file:README.md",
    ]);

    // Depth-first tree order matches directory-first alphabetical layout.
    expect(filesInTreeOrder(tree).map((f) => f.path)).toEqual([
      "a/b/c/deep.ts",
      "src/client/engine/diff-model.ts",
      "src/client/engine/virtualizer.ts",
      "src/client/forge/ForgeChangesView.tsx",
      "README.md",
    ]);

    // Filter matches renamed `previousPath` and retains ancestor chain without mutating identities.
    const byOldName = filterFileTree(tree, "legacy/model");
    expect(filesInTreeOrder(byOldName).map((f) => f.path)).toEqual([
      "src/client/engine/diff-model.ts",
    ]);
    expect(byOldName[0]?.kind === "directory" ? byOldName[0].path : "").toBe("src/client");

    // Viewed status bubbles up to a directory only when every descendant file is viewed.
    const partial = collectViewedTreePaths(
      tree,
      new Set(["a/b/c/deep.ts", "src/client/engine/diff-model.ts"]),
    );
    expect(partial.has("a/b/c")).toBe(true);
    expect(partial.has("src/client/engine")).toBe(false);
    expect(partial.has("src/client")).toBe(false);

    const engineDone = collectViewedTreePaths(
      tree,
      new Set(["src/client/engine/diff-model.ts", "src/client/engine/virtualizer.ts"]),
    );
    expect(engineDone.has("src/client/engine")).toBe(true);
    expect(engineDone.has("src/client")).toBe(false);
  });
});

describe("Built browser bundle ModuleLoader, keyed-slot shadowing & PR Review bridge", () => {
  test("lib/client.js loads cleanly into ModuleLoader, shadows Deliverables + Forge tabs, bridges forge.review.detail (page & tab), and restores cleanly on dispose", () => {
    const bundleText = readFileSync(join(PLUGIN_ROOT, "lib", "client.js"), "utf8");
    const allowedExternals = new Set([
      "react",
      "react/jsx-runtime",
      "react-dom",
      "react-dom/client",
      "@deepseek-ai/dsh-client-ui-primitives/client",
    ]);

    // Minimal zero-dep React element + hook shim so the real built bundle executes cleanly in pure Nix sandboxes.
    const ELEMENT_TYPE = Symbol("react.element");
    interface FakeEl {
      readonly $$typeof: symbol;
      readonly type: unknown;
      readonly key: string | null;
      readonly props: Record<string, unknown>;
    }
    const makeEl = (
      type: unknown,
      props: Record<string, unknown> | null,
      key: string | null = null,
    ): FakeEl => ({
      $$typeof: ELEMENT_TYPE,
      type,
      key,
      props: props ?? {},
    });
    type Subscribe = (listener: () => void) => () => void;
    const subscriptions = new Set<Subscribe>();
    const fakeReact = {
      Fragment: Symbol("react.fragment"),
      createElement: (type: unknown, props: Record<string, unknown> | null) =>
        makeEl(type, props, (props?.key as string | null) ?? null),
      cloneElement: (el: FakeEl, extra?: Record<string, unknown>) =>
        makeEl(el.type, { ...el.props, ...extra }, (extra?.key as string | null) ?? el.key),
      isValidElement: (val: unknown): val is FakeEl =>
        typeof val === "object" && val !== null && (val as FakeEl).$$typeof === ELEMENT_TYPE,
      useCallback: <T>(fn: T) => fn,
      useMemo: <T>(fn: () => T) => fn(),
      useEffect: () => {},
      useLayoutEffect: () => {},
      useRef: <T>(init: T) => ({ current: init }),
      useState: <T>(init: T | (() => T)) => [
        typeof init === "function" ? (init as () => T)() : init,
        () => {},
      ],
      useSyncExternalStore: <T>(subscribe: Subscribe, get: () => T) => {
        subscriptions.add(subscribe);
        return get();
      },
      useImperativeHandle: () => {},
      forwardRef: <T>(fn: T) => fn,
      memo: <T>(fn: T) => fn,
    };
    const fakeJsxRuntime = {
      Fragment: fakeReact.Fragment,
      jsx: (type: unknown, props: Record<string, unknown>, key?: string) =>
        makeEl(type, props, key ?? null),
      jsxs: (type: unknown, props: Record<string, unknown>, key?: string) =>
        makeEl(type, props, key ?? null),
    };

    let loadedModule:
      | {
          id: string;
          factory: (req: (id: string) => unknown) => Record<string, unknown>;
          meta: () => { stylesheets: Record<string, { text: () => string }> };
        }
      | undefined;

    const fn = new Function("window", bundleText) as (w: unknown) => void;
    fn({
      __ModuleLoader__: {
        load(entry: typeof loadedModule) {
          loadedModule = entry;
        },
      },
    });

    expect(loadedModule).toBeDefined();
    expect(loadedModule!.id).toBe("dsh-diff-fast");
    const cssText = loadedModule!.meta().stylesheets["src/client/diff-fast.css"]?.text() ?? "";
    expect(cssText).toContain(".dsh-diff-scroller");
    expect(cssText).toContain(".dsh-diff-tree-dir-row");
    expect(cssText).toContain(".dsh-diff-row");
    expect(cssText).not.toMatch(/\.df-[a-z]/u);
    expect(cssText).not.toContain("minmax(max-content");
    // Keep `.dsh-diff-window` free of `will-change: transform` so sticky card headers stay pinned to the viewport top.
    expect(cssText).not.toMatch(/\.dsh-diff-window\s*\{[^}]*transform/u);

    const StockDiffBlock = (_p: Record<string, unknown>) => makeEl("stock-diff-block", _p);
    const primitivesTarget: Record<string, unknown> = {
      DiffBlock: StockDiffBlock,
      languageForPath: (path: string) =>
        path.endsWith(".ts") ? "typescript" : path.endsWith(".rs") ? "rust" : undefined,
      useClipboardCopy: () => ({ copied: false, onCopy: () => {} }),
    };
    const primitivesProxy = new Proxy(primitivesTarget, {
      get: (target, prop) => (prop in target ? target[prop as string] : () => null),
      set: (target, prop, value) => {
        target[prop as string] = value;
        return true;
      },
      getOwnPropertyDescriptor: (target, prop) => Object.getOwnPropertyDescriptor(target, prop),
    });

    const clientExports = loadedModule!.factory((specifier: string) => {
      expect(allowedExternals.has(specifier)).toBe(true);
      if (specifier === "react") return fakeReact;
      if (specifier === "react/jsx-runtime") return fakeJsxRuntime;
      if (specifier === "@deepseek-ai/dsh-client-ui-primitives/client") return primitivesProxy;
      return new Proxy({}, { get: () => () => null });
    });
    expect(typeof clientExports.apply).toBe("function");

    // Simulate DSH ClientContext with SlotCore factory registry for `forge.review.detail`.
    const registered: Array<{
      name: string;
      key?: string;
      id?: string;
      priority?: number;
      component: unknown;
      active: boolean;
    }> = [];
    const cleanups: Array<() => void> = [];
    const factoryListeners = new Set<() => void>();
    const reviewFactoryRecord: {
      definition: { component: unknown } | undefined;
      version: number;
      listeners: Set<() => void>;
    } = {
      definition: undefined,
      version: 0,
      listeners: factoryListeners,
    };

    let launched: WorkbenchResource | null = null;
    let side: WorkbenchResource | null = null;
    const panes = new Map<string, WorkbenchResource>();
    let provider: TabProvider | undefined;
    let launcher: LauncherItem | undefined;
    let panel = "";
    let targetSession: string | null = null;
    let workspace = { id: "workspace-a", path: "/repo" };
    const workbench = {
      getWorkspace: () => workspace,
      getTargetSessionId: () => targetSession,
      getActive: () => launched,
      getSideActive: (paneId?: string) =>
        paneId === undefined ? side : (panes.get(paneId) ?? null),
      open: (resource: WorkbenchResource) => {
        launched = resource;
      },
      registerProvider: (value: TabProvider) => {
        provider = value;
        return () => {
          provider = undefined;
        };
      },
      registerLauncher: (value: LauncherItem) => {
        launcher = value;
        return () => {
          launcher = undefined;
        };
      },
    };
    const calls: string[] = [];
    const forgePanel = {
      localDiff: (id: string) => calls.push(`read ${id}`),
      localWrite: (id: string) => calls.push(`write ${id}`),
    };
    const makeCtx = (hasForge: boolean) => ({
      layout: {
        selectPanel: (id: string) => {
          panel = id;
        },
      },
      locale: {
        register: () => () => {},
        bind: () => (k: string) => k,
      },
      on: () => () => {},
      effect: (cb: () => (() => void) | void) => {
        const dispose = cb();
        if (typeof dispose === "function") cleanups.push(dispose);
        return () => {
          if (typeof dispose === "function") dispose();
        };
      },
      get: (key: string) =>
        key === "workbench" ? workbench : key === "remote" && hasForge ? { forgePanel } : undefined,
      inject: (deps: string[], cb: (subCtx: unknown) => void) => {
        if (hasForge && (deps.includes("remote:forgePanel") || deps.includes("workbench"))) {
          cb(makeCtx(true));
        }
      },
      slots: {
        inject: (_slot: string, cb: () => () => void) => cb(),
        register: (
          opts: { name: string; key?: string; id?: string; priority?: number },
          component: unknown,
        ) => {
          const rec = { ...opts, component, active: true };
          registered.push(rec);
          return () => {
            rec.active = false;
          };
        },
        _core: {
          factory: (name: string) =>
            name === "forge.review.detail" ? reviewFactoryRecord.definition : undefined,
          subscribeFactory: (name: string, listener: () => void) => {
            if (name === "forge.review.detail") factoryListeners.add(listener);
            return () => {
              factoryListeners.delete(listener);
            };
          },
          factoryRecord: () => reviewFactoryRecord,
          markFactoryDirty: (rec: typeof reviewFactoryRecord) => {
            rec.version += 1;
            for (const listener of rec.listeners) listener();
          },
        },
      },
    });

    const apply = clientExports.apply as (ctx: unknown, config?: unknown) => void;
    const ctx = makeCtx(true);
    let overscanRows = 24;
    const watchers = new Set<() => void>();
    apply(ctx, {
      overscanRows: {
        get: () => overscanRows,
        subscribe: (refresh: () => void) => {
          watchers.add(refresh);
          return () => watchers.delete(refresh);
        },
      },
    });

    // 1. Keyed-slot shadowing for Deliverables & Forge Changes tabs, plus hoc shadowing for Markdown diff/patch fences.
    const deliverablesEntry = registered.find((r) => r.key === DELIVERABLES_TAB_KEY);
    const forgeEntry = registered.find((r) => r.key === FORGE_CHANGES_TAB_KEY);
    expect(deliverablesEntry?.name).toBe("sidebar.right.pane.tab");
    expect(deliverablesEntry?.priority).toBe(DIFF_FAST_SLOT_PRIORITY);
    expect(deliverablesEntry?.priority).toBeLessThan(0);
    expect(forgeEntry?.name).toBe("sidebar.right.pane.tab");
    expect(forgeEntry?.priority).toBe(DIFF_FAST_SLOT_PRIORITY);
    expect(forgeEntry?.priority).toBeLessThan(0);

    // A workspace diff retains its launching Session even after another chat receives focus.
    expect(launcher?.group).toBe("tools");
    expect(() => launcher!.create(workspace)).toThrow("forge.sessionRequired");
    targetSession = "owner";
    launcher!.create({ id: "stale-workspace", path: "/stale" });
    launcher!.create({ id: workspace.id, path: "/other" });
    expect(launched).toBeNull();
    launcher!.create(workspace);
    const diff = workbench.getActive()!;
    expect(diff.kind).toBe("diff");
    expect(diff.params.sessionId).toBe("owner");
    provider!.activate(diff);
    const renderMain = registered.find((r) => r.name === "main" && r.key === panel)!.component as (
      p: Record<string, unknown>,
    ) => FakeEl;
    const renderDiff = (cwd: string) =>
      renderMain({
        useSessions: (pick: (state: unknown) => unknown) => pick({ byId: { owner: { cwd } } }),
      });
    targetSession = "different";
    expect(renderDiff("/foreign").props.transport).toBeUndefined();
    const local = renderDiff("/repo");
    expect(local.props.initialScope).toBe("uncommitted");
    const transport = local.props.transport as {
      isCurrent(): boolean;
      localDiff(): void;
      localWrite(): void;
      openLocalFile(path: string, worktree: string): void;
    };
    transport.localDiff();
    transport.localWrite();
    expect(calls).toEqual(["read owner", "write owner"]);
    transport.openLocalFile("src/view.ts", "/repo");
    expect(workbench.getActive()?.params).toEqual({
      root: "/repo",
      path: "/repo/src/view.ts",
      pinned: "1",
    });
    side = diff;
    const pane = provider!.renderPane!(diff, {
      useSessions: (pick: (state: unknown) => unknown) =>
        pick({ byId: { owner: { cwd: "/repo" } } }),
    }) as FakeEl;
    const renderPane = () => (pane.type as (props: Record<string, unknown>) => FakeEl)(pane.props);
    const split = renderPane().props.transport as typeof transport;
    split.localDiff();
    split.localWrite();
    expect(calls).toEqual(["read owner", "write owner", "read owner", "write owner"]);
    split.openLocalFile("src/side.ts", "/repo");
    const file = workbench.getActive();
    expect(file?.params.path).toBe("/repo/src/side.ts");
    expect(workbench.getSideActive()).toBe(diff);
    side = null;
    split.openLocalFile("src/stale.ts", "/repo");
    expect(workbench.getActive()).toBe(file);
    expect(renderPane().props.transport).toBeUndefined();
    launcher!.create(workspace);
    const other = workbench.getActive()!;
    panes.set("right", diff);
    panes.set("bottom", other);
    const renderNamed = (tab: WorkbenchResource, paneId: string) => {
      const element = provider!.renderPane!(
        tab,
        {
          useSessions: (pick: (state: unknown) => unknown) =>
            pick({ byId: { owner: { cwd: "/repo" }, different: { cwd: "/repo" } } }),
        },
        paneId,
      ) as FakeEl;
      return (element.type as (props: Record<string, unknown>) => FakeEl)(element.props).props
        .transport as typeof transport;
    };
    const right = renderNamed(diff, "right");
    const bottom = renderNamed(other, "bottom");
    expect(renderNamed(diff, "bottom")).toBeUndefined();
    bottom.localDiff();
    right.localWrite();
    right.localDiff();
    bottom.localWrite();
    expect(calls.slice(-4)).toEqual([
      "read different",
      "write owner",
      "read owner",
      "write different",
    ]);
    panes.delete("right");
    expect(right.isCurrent()).toBe(false);
    expect(bottom.isCurrent()).toBe(true);
    bottom.openLocalFile("bottom.ts", "/repo");
    right.openLocalFile("stale.ts", "/repo");
    expect(workbench.getActive()?.params.path).toBe("/repo/bottom.ts");
    expect(renderNamed(diff, "right")).toBeUndefined();
    workspace = { ...workspace, path: "/other" };
    expect(bottom.isCurrent()).toBe(false);
    bottom.openLocalFile("stale.ts", "/repo");
    expect(workbench.getActive()?.params.path).toBe("/repo/bottom.ts");
    workbench.open(diff);
    expect(renderDiff("/other").props.transport).toBeUndefined();
    expect(subscriptions.size).toBe(1);
    subscriptions.clear(); // Measure the chat renderers' shared config subscription independently.

    for (const key of DIFF_FENCE_KEYS) {
      const fenceEntry = registered.find((r) => r.name === DIFF_FENCE_SLOT_NAME && r.key === key);
      expect(fenceEntry?.id).toBe(DIFF_FENCE_SLOT_ID);
      expect(fenceEntry?.priority).toBe(DIFF_FAST_SLOT_PRIORITY);
    }

    // 1b. In-session tool-call `DiffBlock` bridge replaces stock `DiffBlock` on primitives exports.
    expect(primitivesTarget.DiffBlock).not.toBe(StockDiffBlock);
    const bridgedDiffBlock = primitivesTarget.DiffBlock as (
      p: Record<string, unknown>,
    ) => FakeEl | null;

    // Multi-file `apply_patch` / `edit` payload renders `InlineDiffCard` with `variant="tool"`.
    const toolDiffEl = bridgedDiffBlock({
      diffs: [
        {
          path: "src/app.ts",
          oldText: "const a = 1\nconst b = 2\n",
          newText: "const a = 1\nconst b = 3\nconst c = 4\n",
        },
        { path: "src/lib.rs", oldText: null, newText: "pub fn hello() -> i32 { 42 }\n" },
      ],
      maxLines: 9,
      className: "tool-diff-body",
    });
    expect(toolDiffEl).not.toBeNull();
    expect(toolDiffEl!.props.variant).toBe("tool");
    expect(toolDiffEl!.props.className).toBe("tool-diff-body");
    const toolSections = toolDiffEl!.props.sections as readonly DiffFileSectionInput[];
    expect(toolSections.length).toBe(2);
    expect(toolSections[0]!.path).toBe("src/app.ts");
    expect(toolSections[0]!.language).toBe("typescript");
    expect(toolSections[0]!.additions).toBe(2);
    expect(toolSections[0]!.deletions).toBe(1);
    expect(toolSections[0]!.showHeader).toBe(true);
    expect(toolSections[1]!.path).toBe("src/lib.rs");
    expect(toolSections[1]!.language).toBe("rust");
    expect(toolSections[1]!.status).toBe("added");
    expect(toolSections[1]!.additions).toBe(1);

    // Single-file `write` creation (`oldText: null`) renders as pure additions with single-side gutter.
    const writeDiffEl = bridgedDiffBlock({
      diffs: [
        {
          path: "src/created.ts",
          oldText: null,
          newText: "export const a = 1\nexport const b = 2\n",
        },
      ],
      maxLines: 9,
    });
    expect(writeDiffEl).not.toBeNull();
    const writeSections = writeDiffEl!.props.sections as readonly DiffFileSectionInput[];
    expect(writeSections.length).toBe(1);
    expect(writeSections[0]!.status).toBe("added");
    expect(writeSections[0]!.additions).toBe(2);
    expect(writeSections[0]!.deletions).toBe(0);
    const writeModel = buildFlatDiffModel(writeSections, false);
    expect(writeModel.fileAnchors[0]!.singleSide).toBe("R");

    // Multi-hunk same-file edits assign distinct highlight keys per segment so line-1 hunks never collide.
    const multiHunkEl = bridgedDiffBlock({
      diffs: [
        { path: "src/multi.ts", oldText: "const x = 1\n", newText: "const x = 2\n" },
        { path: "src/multi.ts", oldText: "const y = 10\n", newText: "const y = 20\n" },
      ],
    });
    expect(multiHunkEl).not.toBeNull();
    const multiHunkSections = multiHunkEl!.props.sections as readonly DiffFileSectionInput[];
    const multiHunkModel = buildFlatDiffModel(multiHunkSections, false);
    const multiAddKeys = multiHunkModel.items
      .filter(
        (item): item is Extract<typeof item, { type: "unified-line" }> =>
          item.type === "unified-line" && item.kind === "add",
      )
      .map((item) => item.hlKey);
    expect(new Set(multiAddKeys).size).toBe(2);

    // Identical or empty diffs render nothing (matching stock `DiffBlock` contract).
    expect(
      bridgedDiffBlock({ diffs: [{ path: "same.ts", oldText: "x\n", newText: "x\n" }] }),
    ).toBeNull();
    expect(bridgedDiffBlock({ diffs: [] })).toBeNull();

    // Large 5,000-line dissimilar edit degrades cleanly without stalling the main thread.
    const tLarge = performance.now();
    const bigOld = Array.from({ length: 2500 }, (_, i) => `old_line_${i}`).join("\n");
    const bigNew = Array.from({ length: 2500 }, (_, i) => `new_line_${i}`).join("\n");
    const largeToolEl = bridgedDiffBlock({
      diffs: [{ path: "src/generated.ts", oldText: bigOld, newText: bigNew }],
    });
    expect(performance.now() - tLarge).toBeLessThan(200);
    expect(largeToolEl).not.toBeNull();
    const largeSections = largeToolEl!.props.sections as readonly DiffFileSectionInput[];
    expect(largeSections[0]!.additions).toBe(2500);
    expect(largeSections[0]!.deletions).toBe(2500);

    // 1c. In-session Markdown `diff` / `patch` fence layer parses multi-file unified diffs,
    // hunkless snippets, and falls back to `children` for plain non-diff text.
    const diffFenceEntry = registered.find(
      (r) => r.name === DIFF_FENCE_SLOT_NAME && r.key === "diff",
    )!;
    const DiffFenceComp = diffFenceEntry.component as (p: Record<string, unknown>) => FakeEl | null;

    const gitPatch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,3 +10,3 @@",
      " const keep = true",
      "-const oldName = 1",
      "+const newName = 2",
      " export { keep }",
      "diff --git a/src/b.rs b/src/b.rs",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/b.rs",
      "@@ -0,0 +1,2 @@",
      "+fn main() {}",
      "+// done",
    ].join("\n");
    const fencePatchEl = DiffFenceComp({
      lang: "diff",
      code: gitPatch,
      streaming: false,
      children: makeEl("fallback", {}),
    });
    expect(fencePatchEl).not.toBeNull();
    expect(fencePatchEl!.props.variant).toBe("fence");
    // Both session views share one stable subscription and cached config snapshot.
    expect(subscriptions.size).toBe(1);
    expect(fencePatchEl!.props.config).toBe(toolDiffEl!.props.config);
    expect(toolDiffEl!.props.config).toMatchObject({ overscanRows: 24 });
    let notifications = 0;
    const [subscribe] = subscriptions;
    const unsubscribe = subscribe!(() => notifications++);
    const renderConfig = () => DiffFenceComp({ lang: "diff", code: gitPatch })!.props.config;
    for (const refresh of watchers) refresh();
    expect(notifications).toBe(0);
    expect(renderConfig()).toBe(toolDiffEl!.props.config);
    overscanRows = 32;
    for (const refresh of watchers) refresh();
    expect(notifications).toBe(1);
    expect(renderConfig()).toMatchObject({ overscanRows: 32 });
    expect(toolDiffEl!.props.config).toMatchObject({ overscanRows: 24 });
    unsubscribe();
    overscanRows = 40;
    for (const refresh of watchers) refresh();
    expect(notifications).toBe(1);

    const fenceSections = fencePatchEl!.props.sections as readonly DiffFileSectionInput[];
    expect(fenceSections.length).toBe(2);
    expect(fenceSections[0]!.path).toBe("src/a.ts");
    expect(fenceSections[0]!.language).toBe("typescript");
    expect(fenceSections[1]!.path).toBe("src/b.rs");
    expect(fenceSections[1]!.language).toBe("rust");
    expect(fenceSections[1]!.status).toBe("added");

    // Minimal hunkless snippet (`-` / `+` / ` ` without `@@`) also renders via `InlineDiffCard`.
    const snippetEl = DiffFenceComp({
      lang: "patch",
      code: " context\n-before\n+after\n",
      streaming: false,
      children: makeEl("fallback", {}),
    });
    expect(snippetEl!.props.variant).toBe("fence");
    expect((snippetEl!.props.sections as readonly DiffFileSectionInput[])[0]!.additions).toBe(1);
    expect((snippetEl!.props.sections as readonly DiffFileSectionInput[])[0]!.deletions).toBe(1);

    // Plain text with no diff markers falls back cleanly to stock `children`.
    const fallbackChild = makeEl("stock-fence-fallback", {});
    const nonDiffEl = DiffFenceComp({
      lang: "diff",
      code: "just plain prose while streaming",
      streaming: true,
      children: fallbackChild,
    });
    expect(nonDiffEl).toBe(fallbackChild);

    // Verify rendered `InlineDiffCard` mounts `VirtualDiffView` with bounded viewport height
    // and positions `.dsh-diff-window` via layout `top` (never `transform`, which offsets sticky card headers).
    const renderedCard = (toolDiffEl!.type as (p: Record<string, unknown>) => FakeEl)(
      toolDiffEl!.props,
    );
    expect(renderedCard.props["data-diff-fast"]).toBe("session-tool");
    const cardChildren = renderedCard.props.children as readonly (FakeEl | false | null)[];
    const viewportWrap = cardChildren.find((c): c is FakeEl =>
      Boolean(c && c.props?.className === "dsh-diff-inline-viewport"),
    )!;
    const virtualDiffEl = viewportWrap.props.children as FakeEl;
    const renderedViewport = (
      virtualDiffEl.type as (p: Record<string, unknown>, ref: unknown) => FakeEl
    )(virtualDiffEl.props, null);
    const findByClass = (node: unknown, cls: string): FakeEl | undefined => {
      if (!fakeReact.isValidElement(node)) return undefined;
      if (node.props.className === cls) return node;
      const kids = node.props.children;
      if (Array.isArray(kids)) {
        for (const kid of kids) {
          const hit = findByClass(kid, cls);
          if (hit !== undefined) return hit;
        }
        return undefined;
      }
      return findByClass(kids, cls);
    };
    const windowEl = findByClass(renderedViewport, "dsh-diff-window");
    expect(windowEl).toBeDefined();
    const windowStyle = windowEl!.props.style as Record<string, unknown>;
    expect(windowStyle.top).toBe("0px");
    expect(windowStyle.transform).toBeUndefined();
    expect(cssText).toContain(".dsh-diff-inline-card");
    expect(cssText).toContain(".dsh-diff-inline-viewport");

    // 2. Late registration of `forge.review.detail` Factory automatically wraps both page & tab placements.
    const StockReviewChanges = (_p: Record<string, unknown>) => null;
    const StockReviewDetail = (_p: Record<string, unknown>) => null;
    const StockReviewDetailView = (props: Record<string, unknown>) =>
      makeEl(StockReviewDetail, {
        url: props.url,
        tab: props.tab,
        renderChanges: (frame: { url: string }) =>
          makeEl(StockReviewChanges, {
            frame,
            visible: props.tab === "changes" && props.hostVisible !== false,
            bindCommands: () => () => {},
            changes: {
              changeRequestDiff: async () => ({
                ok: true,
                value: { headSha: "abc", files: [], localAhead: null, fileUrls: {} },
              }),
              changeRequestCommits: async () => ({ ok: true, value: null }),
              changeRequestText: async () => ({ ok: true, value: "" }),
              changeRequestViewed: async () => ({ ok: true, value: null }),
              setFileViewed: async () => ({ ok: true, value: undefined }),
              submitReview: async () => ({ ok: true, value: undefined }),
            },
            useStore: (sel: (s: Record<string, unknown>) => unknown) => sel({ byTab: {} }),
            actions: { navigated: () => {}, committed: () => {} },
          }),
      });
    const StockReviewTabDetail = (props: Record<string, unknown>) =>
      makeEl(StockReviewDetailView, { ...props, tab: "changes", hostVisible: props.visible });
    const StockReviewDetailPane = (props: Record<string, unknown>) =>
      props.placement === "tab"
        ? makeEl(StockReviewTabDetail, props)
        : makeEl(StockReviewDetailView, { ...props, hostVisible: true });

    reviewFactoryRecord.definition = { component: StockReviewDetailPane };
    ctx.slots._core.markFactoryDirty(reviewFactoryRecord);
    expect(reviewFactoryRecord.definition.component).not.toBe(StockReviewDetailPane);

    const wrappedPane = reviewFactoryRecord.definition.component as (
      p: Record<string, unknown>,
    ) => FakeEl;

    // Page placement: ReviewDetailPane -> WrappedReviewDetailView -> StockReviewDetail (with swapped renderChanges).
    const pageViewEl = wrappedPane({
      placement: "page",
      url: "https://github.com/org/repo/pull/42",
      tab: "changes",
    });
    const pageDetailEl = (pageViewEl.type as (p: Record<string, unknown>) => FakeEl)(
      pageViewEl.props,
    );
    expect(pageDetailEl.type).toBe(StockReviewDetail);
    const pageChangesEl = (pageDetailEl.props.renderChanges as (f: { url: string }) => FakeEl)({
      url: "https://github.com/org/repo/pull/42",
    });
    expect(pageChangesEl.type).not.toBe(StockReviewChanges);
    expect(pageChangesEl.props.visible).toBe(true);

    // Tab placement: ReviewDetailPane -> WrappedReviewTabDetail -> WrappedReviewDetailView -> StockReviewDetail.
    const tabEl = wrappedPane({
      placement: "tab",
      url: "https://github.com/org/repo/pull/7",
      visible: false,
    });
    const tabViewEl = (tabEl.type as (p: Record<string, unknown>) => FakeEl)(tabEl.props);
    const tabDetailEl = (tabViewEl.type as (p: Record<string, unknown>) => FakeEl)(tabViewEl.props);
    expect(tabDetailEl.type).toBe(StockReviewDetail);
    const tabChangesEl = (tabDetailEl.props.renderChanges as (f: { url: string }) => FakeEl)({
      url: "https://github.com/org/repo/pull/7",
    });
    expect(tabChangesEl.type).not.toBe(StockReviewChanges);
    expect(tabChangesEl.props.visible).toBe(false);

    // 3. Disposal cleanly removes all shadowing registrations AND restores both `forge.review.detail` and `DiffBlock`.
    const versionBeforeDispose = reviewFactoryRecord.version;
    for (const dispose of cleanups) dispose();
    expect(registered.every((r) => !r.active)).toBe(true);
    expect(provider).toBeUndefined();
    expect(launcher).toBeUndefined();
    expect(reviewFactoryRecord.definition.component).toBe(StockReviewDetailPane);
    expect(reviewFactoryRecord.version).toBe(versionBeforeDispose + 1);
    expect(primitivesTarget.DiffBlock).toBe(StockDiffBlock);

    // 4. Without Forge installed, Deliverables + in-session Markdown fences still register cleanly with zero errors.
    registered.length = 0;
    expect(watchers.size).toBe(0);
    cleanups.length = 0;
    apply(makeCtx(false));
    expect(registered.map((r) => r.key)).toEqual([DELIVERABLES_TAB_KEY, ...DIFF_FENCE_KEYS]);
    for (const dispose of cleanups) dispose();
    expect(primitivesTarget.DiffBlock).toBe(StockDiffBlock);
  });
});
