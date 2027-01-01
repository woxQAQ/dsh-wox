import { expect, test } from "bun:test";
import { arrange, centerRect } from "../src/client/Split.tsx";
import type { LayoutNode } from "../src/client/store.ts";

const tree: LayoutNode = {
  kind: "split",
  id: "root",
  direction: "right",
  ratio: 0.5,
  first: { kind: "leaf", id: "main" },
  second: {
    kind: "split",
    id: "inner",
    direction: "down",
    ratio: 0.4,
    first: { kind: "leaf", id: "diff" },
    second: { kind: "leaf", id: "terminal" },
  },
};

test("bar excludes both native sidebars, caption and inspector even after the center shrinks", () => {
  const grid = { left: 10, top: 5, width: 2000, height: 1075 };
  const center = { left: 288, top: 77, width: 400, height: 500 };
  const right = { left: 771, top: 41, width: 1239, height: 890 };
  expect(centerRect(grid, center, right)).toEqual({ left: 278, top: 36, width: 483, height: 890 });
  expect(
    centerRect(grid, { ...center, left: grid.left }, { ...right, left: 2010, width: 0 }).width,
  ).toBe(grid.width);
});

test("nested resize affects only the selected split and keeps the main pane at the origin", () => {
  const { panes, dividers } = arrange(tree, 1600, 1000, { id: "inner", ratio: 0.7 });
  expect(dividers.map((d) => d.down)).toEqual([false, true]);
  expect(panes.get("main")).toEqual({ left: 0, top: 0, width: 800, height: 1000 });
  expect(panes.get("diff")).toEqual({ left: 800, top: 0, width: 800, height: 700 });
  expect(panes.get("terminal")).toEqual({ left: 800, top: 700, width: 800, height: 300 });
});

test("narrow layouts stack temporarily without changing saved orientations or ratios", () => {
  const stacked = arrange(tree, 483, 900);
  expect(stacked.dividers.every((d) => d.down)).toBe(true);
  let bottom = 0;
  for (const box of stacked.panes.values()) {
    expect(box.width).toBe(483);
    expect(box.top).toBeCloseTo(bottom);
    bottom += box.height;
  }
  expect(bottom).toBeCloseTo(900);
  expect(arrange(tree, 1600, 900).panes.get("diff")?.height).toBe(360);
});
