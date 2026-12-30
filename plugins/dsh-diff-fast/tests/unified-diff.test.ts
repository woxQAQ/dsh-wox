import { expect, test } from "bun:test";
import { parseUnifiedDiffText } from "../src/client/session/diff-parser.ts";

test("header-like changes remain in their hunk until both ranges are consumed", () => {
  const lines = [" context", "--- comment", "\\ No newline at end of file", "+++ count"];
  const files = parseUnifiedDiffText(
    [
      "--- a/query.sql",
      "+++ b/query.sql",
      "@@ -1,2 +1,2 @@",
      ...lines,
      "--- a/second",
      "+++ b/second",
      "@@ -1 +1 @@",
      "-old",
      "+new",
    ].join("\n"),
  );
  expect(files.map((file) => file.path)).toEqual(["query.sql", "second"]);
  expect(files[0]).toMatchObject({ additions: 1, deletions: 1 });
  expect(files[0]?.hunks[0]?.lines).toEqual(lines);
  expect(files[1]?.hunks[0]?.lines).toEqual(["-old", "+new"]);
});

test("preserves a deletion resembling a file header with an empty new range", () => {
  const [file] = parseUnifiedDiffText("--- a/a.sql\n+++ /dev/null\n@@ -1 +0,0 @@\n--- comment");
  expect(file).toMatchObject({ path: "a.sql", additions: 0, deletions: 1 });
  expect(file?.hunks[0]?.lines).toEqual(["--- comment"]);
});
