import { expect, test } from "bun:test";
import { buildFlatDiffModel } from "../src/client/engine/diff-model.ts";
import { AsyncHighlightController } from "../src/client/engine/highlighter.ts";

function revision(text: string, split = false) {
  const model = buildFlatDiffModel(
    [
      {
        key: "index.ts:1:1",
        path: "index.ts",
        display: "index.ts",
        additions: 1,
        deletions: 1,
        language: "typescript",
        showHeader: false,
        expanded: true,
        hunks: [
          { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-base", `+${text}`] },
        ],
      },
    ],
    split,
  );
  const index = model.items.findIndex(
    (row) => row.type === "split-line" || (row.type === "unified-line" && row.kind === "add"),
  );
  const row = model.items[index]!;
  if (row.type !== "unified-line" && row.type !== "split-line") throw new Error("Missing edit");
  return { model, index, key: row.type === "split-line" ? row.rightHlKey! : row.hlKey };
}

function setup(tokenize = (code: string) => code) {
  const frames: Array<() => void> = [];
  const controller = new AsyncHighlightController({
    now: () => 0,
    scheduleFrame(cb) {
      frames.push(cb);
      return () => frames.splice(frames.indexOf(cb), 1);
    },
  });
  controller.setHighlighters(
    new Map([["typescript", (code: string) => [[{ text: tokenize(code), style: {} }]]]]),
  );
  const request = ({ model, index }: ReturnType<typeof revision>) =>
    controller.requestVisible(model, index, index + 1);
  return { controller, request, frames };
}

test("render rejects the previous text before the visible window effect runs", () => {
  const { controller, request, frames } = setup();
  const before = revision("old");
  const after = revision("new");
  expect(before.key).toBe(after.key);
  request(before);
  frames.shift()!();
  expect(controller.getSpans(after.key, "new")).toBeUndefined();
  expect(controller.getSpans(before.key, "old")?.[0]?.text).toBe("old");
});

for (const split of [false, true]) {
  test(`requestVisible refreshes changed text without a preceding read (split=${split})`, () => {
    const { controller, request, frames } = setup();
    const before = revision("old", split);
    const after = revision("new", split);
    expect(before.key).toBe(after.key);
    request(before);
    frames.shift()!();
    request(after);
    expect(frames).toHaveLength(1);
    expect(controller.getSpans(after.key)).toBeUndefined();
    frames.shift()!();
    expect(controller.getSpans(after.key, "new")?.[0]?.text).toBe("new");
    request(after);
    expect(frames).toHaveLength(0);
  });
}

test("a pending frame tokenizes only the latest revision", () => {
  const calls: string[] = [];
  const { controller, request, frames } = setup((code) => {
    calls.push(code);
    return code;
  });
  const after = revision("new");
  request(revision("old"));
  request(after);
  frames.shift()!();
  expect(calls).toEqual(["new"]);
  expect(controller.getSpans(after.key, "new")?.[0]?.text).toBe("new");
});

test("a tokenizer result with mismatched text is never published", () => {
  const { controller, request, frames } = setup(() => "old");
  const after = revision("new");
  request(after);
  frames.shift()!();
  expect(controller.getSpans(after.key, "new")).toBeUndefined();
  expect(controller.getVersion()).toBe(0);
});
