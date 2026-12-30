import { describe, expect, it, mock } from "bun:test";
import {
  commentLayout,
  insertLineComment,
  rangeLabel,
  selectCommentLine,
} from "../src/client/comments.ts";

describe("line comments", () => {
  it("keeps one measured editor between the selected row and the next jump target", () => {
    for (const height of [0, 214, 378]) {
      const layout = commentLayout(471, height, 21);
      expect(layout.lineTop(470)).toBe(470 * 21);
      expect(layout.lineTop(471)).toBe(471 * 21 + height);
      expect(layout.codeOffset(471 * 21 + height / 2)).toBe(471 * 21);
      expect(layout.codeOffset(layout.lineTop(800))).toBe(800 * 21);
    }
  });

  it("splits spacers around the editor above, inside and below the rendered window", () => {
    const layout = commentLayout(471, 214, 21);
    for (const start of [0, 390, 450, 471, 800]) {
      const left = layout.segment(0, 471, start, start + 60);
      const right = layout.segment(471, 1000, start, start + 60);
      expect(left.before + left.count * 21 + left.after).toBe(471 * 21);
      expect(right.before + right.count * 21 + right.after).toBe(529 * 21);
      expect(left.count + right.count).toBe(60);
      if (right.count) expect(right.start).toBe(left.count);
    }
  });

  it("retains the original Shift anchor in either direction and resets it on plain click", () => {
    const first = selectCommentLine(null, 7, true);
    expect(rangeLabel(first)).toBe("L7");
    const reverse = selectCommentLine(first, 3, true);
    expect(rangeLabel(reverse)).toBe("L3-L7");
    expect(rangeLabel(selectCommentLine(reverse, 10, true))).toBe("L7-L10");
    expect(rangeLabel(selectCommentLine(reverse, 2, false))).toBe("L2");
  });

  it("inserts one quote after existing numbered comments without setting or submitting the draft", () => {
    const draft = "Existing text\n> ## User Comment 12\n## User Comment 3";
    const insertQuote = mock(() => true);
    const input = {
      state: { getSnapshot: () => ({ draft }) },
      insertQuote,
      setDraft: mock(),
      submit: mock(),
    };
    const range = selectCommentLine(selectCommentLine(null, 3, false), 2, true);
    expect(
      insertLineComment(
        () => input,
        "/src/my file.ts",
        range,
        "before\r\ntwo\r\nthree\r\nafter",
        "  review  ",
      ),
    ).toBe(true);
    expect(insertQuote).toHaveBeenCalledTimes(1);
    expect(insertQuote).toHaveBeenCalledWith(
      "## User Comment 13\nFile: `/src/my file.ts` (L2-L3)\n\n    two\n    three\n\nreview",
      {
        label: "Comment 13",
        title: "/src/my file.ts:L2-L3",
        detail: "/src/my file.ts",
        body: "review",
      },
    );
    expect(input.setDraft).not.toHaveBeenCalled();
    expect(input.submit).not.toHaveBeenCalled();
  });

  it("reports missing or locked sessions, skips blank bodies and bounds large excerpts", () => {
    const range = selectCommentLine(null, 1, false);
    const source = "x".repeat(2001);
    const insertQuote = mock((_quote: string) => false);
    const resolve = () => ({ state: { getSnapshot: () => ({ draft: "" }) }, insertQuote });
    expect(insertLineComment(resolve, "a", range, source, "  ")).toBe(false);
    expect(insertLineComment(() => undefined, "a", range, source, "check")).toBe(false);
    expect(
      insertLineComment(
        () => {
          throw new Error("disposed");
        },
        "a",
        range,
        source,
        "check",
      ),
    ).toBe(false);
    expect(insertLineComment(resolve, "a", range, source, "check")).toBe(false);
    expect(insertQuote).toHaveBeenCalledTimes(1);
    expect(insertQuote.mock.calls[0]?.[0]).toBe("## User Comment 1\nFile: `a` (L1)\n\ncheck");
  });
});
