import { expect, mock, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildFlatDiffModel, type DiffFileSectionInput } from "../src/client/engine/diff-model.ts";
import { DEFAULT_DIFF_FAST_CONFIG } from "../src/types.ts";

// The host supplies these exports when loading the client bundle.
mock.module("@deepseek-ai/dsh-client-ui-primitives/client", () => ({
  IconChevronDownOutlineRegular: () => null,
  IconChevronsUpDownOutlineRegular: () => null,
  IconChevronUpOutlineRegular: () => null,
  IconCloseOutlineRegular: () => null,
  IconSearchOutlineRegular: () => null,
  useCodeHighlighter: () => undefined,
}));
const { VirtualDiffView } = await import("../src/client/engine/VirtualDiffView.tsx");

function file(status: "added" | "deleted" | "modified", length: number): DiffFileSectionInput {
  const text = "x".repeat(length);
  const additions = Number(status !== "deleted");
  const deletions = Number(status !== "added");
  const lines = [...(deletions ? [`-${text}`] : []), ...(additions ? [`+${text}`] : [])];
  return {
    key: status,
    path: status,
    display: status,
    status,
    additions,
    deletions,
    hunks: [{ oldStart: 1, oldLines: deletions, newStart: 1, newLines: additions, lines }],
    language: undefined,
    showHeader: false,
    expanded: true,
  };
}

function render(files: DiffFileSectionInput[], wrap = false) {
  return renderToStaticMarkup(
    createElement(VirtualDiffView, {
      model: buildFlatDiffModel(files, true),
      wrap,
      config: DEFAULT_DIFF_FAST_CONFIG,
      t: (key) => key,
    }),
  );
}

for (const status of ["added", "deleted"] as const) {
  test(`${status} alone keeps native horizontal scrolling when split is requested`, () => {
    const html = render([file(status, 300)]);
    expect(html).toContain("dsh-diff-mode-unified");
    expect(html).toContain("min-width:calc(300ch");
    expect(html).not.toContain("dsh-diff-hscroll-range");
  });
}

test("mixed rows share one scroll control even when only the unified line overflows", () => {
  const files = [file("modified", 10), file("added", 300), file("deleted", 300)];
  const html = render(files);
  expect(html).toContain("dsh-diff-mode-split");
  expect(html.match(/dsh-diff-hscroll-range/g)).toHaveLength(1);
  expect(html.match(/dsh-diff-code-clip/g)).toHaveLength(4);
  expect(html.match(/dsh-diff-code-inner/g)).toHaveLength(4);
  expect(render(files, true)).not.toContain("dsh-diff-hscroll-range");
});

test("a unified line fitting the full viewport does not force half-width scrolling", () => {
  expect(render([file("modified", 10), file("added", 70)])).not.toContain("dsh-diff-hscroll-range");
  expect(render([file("modified", 70), file("added", 10)])).toContain("dsh-diff-hscroll-range");
});

test("folding the last split file restores native scrolling", () => {
  const folded = { ...file("modified", 300), showHeader: true, expanded: false };
  const html = render([folded, file("deleted", 300)]);
  expect(html).toContain("dsh-diff-mode-unified");
  expect(html).not.toContain("dsh-diff-hscroll-range");
});
