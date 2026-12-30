import { expect, test } from "bun:test";
import { continueList, markdownRuns } from "../src/client/format.ts";

const styleAt = (text: string, needle: string) => {
  const i = text.indexOf(needle);
  return markdownRuns(text).find((r) => r.start <= i && r.end > i)?.style ?? "";
};

test("renders headings, inline emphasis, quotes and task markers with sorted UTF-16 offsets", () => {
  const text = "# 🐈标题\n> **加粗** *斜体* ~~删除~~ ***组合***\n- [x] 完成\n## **a\uFFFCb**";
  expect(styleAt(text, "标题")).toContain("font-size:");
  expect(styleAt(text, "加粗")).toContain("font-weight:");
  expect(styleAt(text, "斜体")).toContain("font-style: italic");
  expect(styleAt(text, "删除")).toContain("line-through");
  expect(styleAt(text, "组合")).toContain("italic");
  expect(styleAt(text, "组合")).toContain("font-weight:");
  for (const marker of ["#", ">", "[x]", "**"]) expect(styleAt(text, marker)).toContain("color:");
  let end = 0;
  for (const run of markdownRuns(text)) {
    expect(run.start).toBeGreaterThanOrEqual(end);
    expect(run.end).toBeGreaterThan(run.start);
    expect(run.end).toBeLessThanOrEqual(text.length);
    expect(text.slice(run.start, run.end)).not.toMatch(/[\n\uFFFC]/);
    end = run.end;
  }
});

test("leaves escaped punctuation, identifiers and incomplete emphasis alone", () => {
  expect(markdownRuns("a_b_c 2 * 3 * 4 \\*escaped* **unfinished")).toEqual([]);
  expect(styleAt("**foo _bar_ baz**", "bar")).toContain("italic");
  expect(styleAt("**foo _bar_ baz**", "bar")).toContain("font-weight");
});

test("ignores Markdown inside inline and fenced code, including mismatched fences", () => {
  const text = "`` `**a**` ``\n````ts\n```\n# **b**\n- item\n````\n- list";
  for (const needle of ["a", "b"]) {
    const style = styleAt(text, needle);
    expect(style).toContain("monospace");
    expect(style).not.toContain("font-weight");
  }
  expect(continueList(text, text.indexOf("item") + 4)).toBeNull();
  expect(continueList(text, text.length)?.text).toBe("\n- ");
  expect(continueList("~~~\n- x", 7)).toBeNull();
});

test("continues indented, ordered and task items while keeping chips atomic", () => {
  for (const [draft, prefix] of [
    ["- x", "- "],
    ["  * 🐾", "  * "],
    ["+ \uFFFC", "+ "],
    ["009. 项", "010. "],
    ["4) x", "5) "],
    ["- [x] a", "- [ ] "],
    ["  7. [X] done", "  8. [ ] "],
  ] as const) {
    expect(continueList(draft, draft.length)).toEqual({
      start: draft.length,
      end: draft.length,
      text: `\n${prefix}`,
    });
  }
  expect(continueList("- xy", 3)).toEqual({ start: 3, end: 3, text: "\n- " });
  expect(continueList("x\n  - [ ] ", 10)).toEqual({ start: 2, end: 10, text: "" });
  expect(continueList("1. ", 3)).toEqual({ start: 0, end: 3, text: "" });
  for (const line of ["- - -", "* * *", "```js\r\n- code"])
    expect(continueList(line, line.length)).toBeNull();
  const crlf = "```js\r\n- code\r\n```\r\n- next";
  expect(continueList(crlf, crlf.length)?.text).toBe("\n- ");
  expect(styleAt(crlf, "code")).toContain("monospace");
  expect(styleAt(crlf, "next")).toBe("");
  expect(continueList("plain", 5)).toBeNull();
  expect(continueList("- x", 1)).toBeNull();
});
