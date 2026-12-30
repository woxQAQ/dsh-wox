/**
 * Diff conversion and unified-diff parsing for in-session diff surfaces:
 * - Tool-call inline diffs (`DiffBlock` -> `{ path, oldText, newText }[]`)
 * - Chat Markdown fenced `diff` / `patch` blocks (unified diff text)
 *
 * Produces `DiffFileSectionInput[]` consumed directly by `buildFlatDiffModel`
 * and `VirtualDiffView`.
 */

import {
  formatHunkHeader,
  stripCr,
  type DiffFileSectionInput,
  type DiffHunkInput,
} from "../engine/diff-model.ts";

export const DIFF_FENCE_SLOT_NAME = "conversation.chat.markdown.fence";
export const DIFF_FENCE_SLOT_ID = "@deepseek-ai/dsh-client-ui-chat/fence/diff";
export const DIFF_FENCE_KEYS = ["diff", "patch"] as const;

export type LanguageResolver = (path: string) => string | undefined;

export interface DiffBlockHunkInput {
  readonly path: string;
  readonly oldText: string | null;
  readonly newText: string;
}

const CONTEXT_LINES = 3;
const MAX_MYERS_EDIT_DISTANCE = 512;
const MAX_MYERS_TOTAL_LINES = 4000;

interface EditOp {
  readonly kind: "eq" | "del" | "add";
  readonly oldIdx: number;
  readonly newIdx: number;
  readonly text: string;
}

function splitContentLines(text: string): string[] {
  if (text.length === 0) return [];
  const normalized = text.endsWith("\n") ? text.slice(0, -1) : text;
  return normalized.split("\n").map(stripCr);
}

/**
 * Compute shortest edit script between `a` and `b` using Myers' O((N+M)D)
 * algorithm bounded by `maxD`. Returns `null` when edit distance exceeds `maxD`.
 */
function myersDiff(
  a: readonly string[],
  b: readonly string[],
  oldBase: number,
  newBase: number,
  maxD: number,
): EditOp[] | null {
  const n = a.length;
  const m = b.length;
  const limit = Math.min(maxD, n + m);
  const offset = limit;
  const width = 2 * limit + 1;
  const v = new Int32Array(width);
  const trace: Int32Array[] = [];

  let foundD = -1;
  for (let d = 0; d <= limit; d += 1) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      const kIdx = k + offset;
      let x: number;
      if (k === -d || (k !== d && v[kIdx - 1]! < v[kIdx + 1]!)) {
        x = v[kIdx + 1]!;
      } else {
        x = v[kIdx - 1]! + 1;
      }
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[kIdx] = x;
      if (x >= n && y >= m) {
        foundD = d;
        break;
      }
    }
    if (foundD >= 0) break;
  }

  if (foundD < 0) return null;

  const reversed: EditOp[] = [];
  let x = n;
  let y = m;
  for (let d = foundD; d > 0; d -= 1) {
    const prevV = trace[d]!;
    const k = x - y;
    let prevK: number;
    if (k === -d || (k !== d && prevV[k - 1 + offset]! < prevV[k + 1 + offset]!)) {
      prevK = k + 1;
    } else {
      prevK = k - 1;
    }
    const prevX = prevV[prevK + offset]!;
    const prevY = prevX - prevK;

    while (x > prevX && y > prevY) {
      x -= 1;
      y -= 1;
      reversed.push({ kind: "eq", oldIdx: oldBase + x, newIdx: newBase + y, text: a[x]! });
    }
    if (x === prevX) {
      y -= 1;
      reversed.push({ kind: "add", oldIdx: oldBase + x, newIdx: newBase + y, text: b[y]! });
    } else {
      x -= 1;
      reversed.push({ kind: "del", oldIdx: oldBase + x, newIdx: newBase + y, text: a[x]! });
    }
  }
  while (x > 0 && y > 0) {
    x -= 1;
    y -= 1;
    reversed.push({ kind: "eq", oldIdx: oldBase + x, newIdx: newBase + y, text: a[x]! });
  }

  reversed.reverse();
  return reversed;
}

function groupOpsIntoHunks(ops: readonly EditOp[], context: number): DiffHunkInput[] {
  const changeRanges: Array<{ start: number; end: number }> = [];
  let idx = 0;
  while (idx < ops.length) {
    if (ops[idx]!.kind === "eq") {
      idx += 1;
      continue;
    }
    const start = Math.max(0, idx - context);
    while (idx < ops.length && ops[idx]!.kind !== "eq") idx += 1;
    const end = Math.min(ops.length, idx + context);
    const prev = changeRanges.at(-1);
    if (prev !== undefined && start <= prev.end) {
      prev.end = end;
    } else {
      changeRanges.push({ start, end });
    }
  }

  const hunks: DiffHunkInput[] = [];
  for (const range of changeRanges) {
    const slice = ops.slice(range.start, range.end);
    let oldStart = 1;
    let newStart = 1;
    let oldSet = false;
    let newSet = false;
    let oldLines = 0;
    let newLines = 0;
    const lines: string[] = [];

    for (const op of slice) {
      if (op.kind === "eq") {
        if (!oldSet) {
          oldStart = op.oldIdx + 1;
          oldSet = true;
        }
        if (!newSet) {
          newStart = op.newIdx + 1;
          newSet = true;
        }
        oldLines += 1;
        newLines += 1;
        lines.push(` ${op.text}`);
      } else if (op.kind === "del") {
        if (!oldSet) {
          oldStart = op.oldIdx + 1;
          oldSet = true;
        }
        if (!newSet) {
          newStart = op.newIdx + 1;
          newSet = true;
        }
        oldLines += 1;
        lines.push(`-${op.text}`);
      } else {
        if (!oldSet) {
          oldStart = op.oldIdx + 1;
          oldSet = true;
        }
        if (!newSet) {
          newStart = op.newIdx + 1;
          newSet = true;
        }
        newLines += 1;
        lines.push(`+${op.text}`);
      }
    }

    hunks.push({ oldStart, oldLines, newStart, newLines, lines });
  }
  return hunks;
}

/**
 * Compute unified diff hunks between `oldText` and `newText` without blocking
 * the main thread on large dissimilar edits.
 */
export function computeTextHunks(oldText: string | null, newText: string): DiffHunkInput[] {
  const oldLines = oldText === null ? [] : splitContentLines(oldText);
  const newLines = splitContentLines(newText);

  if (oldLines.length === 0 && newLines.length === 0) return [];
  if (oldLines.length === 0) {
    return [
      {
        oldStart: 1,
        oldLines: 0,
        newStart: 1,
        newLines: newLines.length,
        lines: newLines.map((line) => `+${line}`),
      },
    ];
  }
  if (newLines.length === 0) {
    return [
      {
        oldStart: 1,
        oldLines: oldLines.length,
        newStart: 1,
        newLines: 0,
        lines: oldLines.map((line) => `-${line}`),
      },
    ];
  }

  // Trim shared prefix and suffix in O(min(N, M)) before running Myers.
  let prefix = 0;
  const maxPrefix = Math.min(oldLines.length, newLines.length);
  while (prefix < maxPrefix && oldLines[prefix] === newLines[prefix]) prefix += 1;

  let suffix = 0;
  const maxSuffix = Math.min(oldLines.length - prefix, newLines.length - prefix);
  while (
    suffix < maxSuffix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix += 1;
  }

  const oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  const newMid = newLines.slice(prefix, newLines.length - suffix);

  if (oldMid.length === 0 && newMid.length === 0) return [];

  const ops: EditOp[] = [];
  const leadingStart = Math.max(0, prefix - CONTEXT_LINES);
  for (let i = leadingStart; i < prefix; i += 1) {
    ops.push({ kind: "eq", oldIdx: i, newIdx: i, text: oldLines[i]! });
  }

  let midOps: EditOp[] | null = null;
  if (oldMid.length === 0) {
    midOps = newMid.map((text, idx) => ({
      kind: "add" as const,
      oldIdx: prefix,
      newIdx: prefix + idx,
      text,
    }));
  } else if (newMid.length === 0) {
    midOps = oldMid.map((text, idx) => ({
      kind: "del" as const,
      oldIdx: prefix + idx,
      newIdx: prefix,
      text,
    }));
  } else if (oldMid.length + newMid.length <= MAX_MYERS_TOTAL_LINES) {
    midOps = myersDiff(oldMid, newMid, prefix, prefix, MAX_MYERS_EDIT_DISTANCE);
  }

  if (midOps !== null) {
    ops.push(...midOps);
  } else {
    for (let i = 0; i < oldMid.length; i += 1) {
      ops.push({ kind: "del", oldIdx: prefix + i, newIdx: prefix, text: oldMid[i]! });
    }
    for (let i = 0; i < newMid.length; i += 1) {
      ops.push({
        kind: "add",
        oldIdx: prefix + oldMid.length,
        newIdx: prefix + i,
        text: newMid[i]!,
      });
    }
  }

  const trailingCount = Math.min(suffix, CONTEXT_LINES);
  const oldTrailStart = oldLines.length - suffix;
  const newTrailStart = newLines.length - suffix;
  for (let i = 0; i < trailingCount; i += 1) {
    ops.push({
      kind: "eq",
      oldIdx: oldTrailStart + i,
      newIdx: newTrailStart + i,
      text: oldLines[oldTrailStart + i]!,
    });
  }

  return groupOpsIntoHunks(ops, CONTEXT_LINES);
}

function countHunkChanges(hunks: readonly DiffHunkInput[]): {
  additions: number;
  deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith("+")) additions += 1;
      else if (line.startsWith("-")) deletions += 1;
    }
  }
  return { additions, deletions };
}

/**
 * Convert DSH `DiffBlock` inputs (`{ path, oldText, newText }[]`) into
 * `DiffFileSectionInput[]` for `VirtualDiffView`, grouping consecutive entries
 * belonging to the same file.
 */
export function buildSectionsFromDiffHunks(
  diffs: readonly DiffBlockHunkInput[],
  resolveLanguage?: LanguageResolver,
): DiffFileSectionInput[] {
  if (diffs.length === 0) return [];

  const grouped: Array<{
    path: string;
    hunks: DiffHunkInput[];
    allAdded: boolean;
    allDeleted: boolean;
  }> = [];

  for (const entry of diffs) {
    const hunks = computeTextHunks(entry.oldText, entry.newText);
    if (hunks.length === 0) continue;

    const isCreate = entry.oldText === null || entry.oldText.length === 0;
    const isDelete = entry.newText.length === 0 && !isCreate;
    const prev = grouped.at(-1);
    if (prev !== undefined && prev.path === entry.path) {
      prev.hunks.push(...hunks);
      prev.allAdded = prev.allAdded && isCreate;
      prev.allDeleted = prev.allDeleted && isDelete;
    } else {
      grouped.push({
        path: entry.path,
        hunks: [...hunks],
        allAdded: isCreate,
        allDeleted: isDelete,
      });
    }
  }

  const multiFile = grouped.length > 1;
  return grouped.map((file, idx) => {
    const { additions, deletions } = countHunkChanges(file.hunks);
    const status = file.allAdded ? "added" : file.allDeleted ? "deleted" : "modified";
    return {
      key: `tool:${idx}:${file.path}:${additions}:${deletions}:${file.hunks.length}`,
      path: file.path,
      display: file.path,
      status,
      additions,
      deletions,
      hunks: file.hunks,
      language: resolveLanguage?.(file.path),
      showHeader: multiFile,
      expanded: true,
      showGaps: false,
    };
  });
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/;
const DIFF_GIT_RE = /^diff --git\s+(?:"a\/(.+?)"|a\/(\S+))\s+(?:"b\/(.+?)"|b\/(\S+))$/;

function cleanDiffPath(raw: string): string {
  const trimmed = raw.trim().split("\t")[0]?.trim() ?? "";
  const unquoted =
    trimmed.startsWith('"') && trimmed.endsWith('"') ? trimmed.slice(1, -1) : trimmed;
  if (unquoted === "/dev/null") return "/dev/null";
  if (unquoted.startsWith("a/") || unquoted.startsWith("b/")) return unquoted.slice(2);
  return unquoted;
}

interface ParsedFileAcc {
  oldPath: string | null;
  newPath: string | null;
  status: "added" | "deleted" | "modified" | "renamed";
  binary: boolean;
  hunks: Array<{
    oldStart: number;
    oldLines: number;
    newStart: number;
    newLines: number;
    lines: string[];
  }>;
}

/**
 * Parse a unified diff / git patch string (as found in Markdown ```` ```diff ````
 * or ```` ```patch ```` fences) into `DiffFileSectionInput[]`.
 *
 * Supports:
 * - Multi-file `diff --git` patches
 * - Standard `---` / `+++` / `@@ -a,b +c,d @@` unified diffs
 * - Headerless `@@` hunks
 * - Minimal hunkless `+` / `-` / ` ` diff snippets
 *
 * Returns `[]` when the input contains no recognizable diff lines so the caller
 * can fall back to the stock plain code block.
 */
export function parseUnifiedDiffText(
  code: string,
  resolveLanguage?: LanguageResolver,
): DiffFileSectionInput[] {
  const rawLines = code.replace(/\r\n/g, "\n").split("\n");
  if (rawLines.at(-1) === "") rawLines.pop();
  if (rawLines.length === 0) return [];

  const files: ParsedFileAcc[] = [];
  let currentFile: ParsedFileAcc | null = null;
  let currentHunk: ParsedFileAcc["hunks"][number] | null = null;

  const ensureFile = (): ParsedFileAcc => {
    if (currentFile === null) {
      currentFile = {
        oldPath: null,
        newPath: null,
        status: "modified",
        binary: false,
        hunks: [],
      };
      files.push(currentFile);
    }
    return currentFile;
  };

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i]!;

    const gitMatch = DIFF_GIT_RE.exec(line);
    if (gitMatch !== null) {
      currentFile = {
        oldPath: gitMatch[1] ?? gitMatch[2] ?? null,
        newPath: gitMatch[3] ?? gitMatch[4] ?? null,
        status: "modified",
        binary: false,
        hunks: [],
      };
      files.push(currentFile);
      currentHunk = null;
      continue;
    }

    if (line.startsWith("--- ")) {
      const parsedOld = cleanDiffPath(line.slice(4));
      // Start a new file block if we already saw hunks on the current file.
      if (currentFile === null || currentFile.hunks.length > 0) {
        currentFile = {
          oldPath: parsedOld === "/dev/null" ? null : parsedOld,
          newPath: null,
          status: parsedOld === "/dev/null" ? "added" : "modified",
          binary: false,
          hunks: [],
        };
        files.push(currentFile);
      } else {
        currentFile.oldPath = parsedOld === "/dev/null" ? null : parsedOld;
        if (parsedOld === "/dev/null") currentFile.status = "added";
      }
      currentHunk = null;
      continue;
    }

    if (line.startsWith("+++ ")) {
      const file = ensureFile();
      const parsedNew = cleanDiffPath(line.slice(4));
      if (parsedNew === "/dev/null") {
        file.newPath = null;
        file.status = "deleted";
      } else {
        file.newPath = parsedNew;
      }
      currentHunk = null;
      continue;
    }

    if (currentHunk === null) {
      if (line.startsWith("new file mode ")) {
        ensureFile().status = "added";
        continue;
      }
      if (line.startsWith("deleted file mode ")) {
        ensureFile().status = "deleted";
        continue;
      }
      if (line.startsWith("rename from ")) {
        const file = ensureFile();
        file.oldPath = line.slice("rename from ".length).trim();
        file.status = "renamed";
        continue;
      }
      if (line.startsWith("rename to ")) {
        const file = ensureFile();
        file.newPath = line.slice("rename to ".length).trim();
        file.status = "renamed";
        continue;
      }
      if (line.startsWith("Binary files ") || line === "GIT binary patch") {
        ensureFile().binary = true;
        continue;
      }
      if (
        line.startsWith("index ") ||
        line.startsWith("old mode ") ||
        line.startsWith("new mode ") ||
        line.startsWith("similarity index ") ||
        line.startsWith("dissimilarity index ")
      ) {
        continue;
      }
    }

    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch !== null) {
      const file = ensureFile();
      currentHunk = {
        oldStart: Number(hunkMatch[1]),
        oldLines: hunkMatch[2] === undefined ? 1 : Number(hunkMatch[2]),
        newStart: Number(hunkMatch[3]),
        newLines: hunkMatch[4] === undefined ? 1 : Number(hunkMatch[4]),
        lines: [],
      };
      file.hunks.push(currentHunk);
      continue;
    }

    if (currentHunk !== null) {
      const ch = line.charAt(0);
      if (ch === "+" || ch === "-" || ch === " " || ch === "\\") {
        currentHunk.lines.push(line);
      } else if (line.length === 0) {
        currentHunk.lines.push(" ");
      }
    }
  }

  // Filter to files that actually carry hunks (or binary notice).
  const validFiles = files.filter((f) => f.hunks.some((h) => h.lines.length > 0) || f.binary);

  if (validFiles.length > 0) {
    const multiFile = validFiles.length > 1;
    return validFiles.map((file, idx) => {
      const resolvedPath = file.newPath ?? file.oldPath ?? "";
      const hunks: DiffHunkInput[] = file.hunks
        .filter((h) => h.lines.length > 0)
        .map((h) => {
          let oldCount = 0;
          let newCount = 0;
          for (const l of h.lines) {
            const c = l.charAt(0);
            if (c === "-") oldCount += 1;
            else if (c === "+") newCount += 1;
            else if (c !== "\\") {
              oldCount += 1;
              newCount += 1;
            }
          }
          return {
            oldStart: h.oldStart,
            oldLines: oldCount,
            newStart: h.newStart,
            newLines: newCount,
            lines: h.lines,
          };
        });
      const { additions, deletions } = countHunkChanges(hunks);
      return {
        key: `fence:${idx}:${resolvedPath || "snippet"}:${additions}:${deletions}:${hunks.length}`,
        path: resolvedPath,
        display: resolvedPath,
        previousPath: file.status === "renamed" ? file.oldPath : null,
        status: file.status,
        binary: file.binary,
        additions,
        deletions,
        hunks,
        language: resolvedPath.length > 0 ? resolveLanguage?.(resolvedPath) : undefined,
        showHeader: multiFile,
        expanded: true,
        showGaps: false,
      };
    });
  }

  // Fallback: minimal hunkless diff snippet (`+` / `-` / ` ` lines without `@@`).
  let hasAddOrDel = false;
  const snippetLines: string[] = [];
  let oldCount = 0;
  let newCount = 0;
  for (const line of rawLines) {
    if (line.startsWith("+++") || line.startsWith("---")) continue;
    if (line.startsWith("+")) {
      hasAddOrDel = true;
      snippetLines.push(line);
      newCount += 1;
    } else if (line.startsWith("-")) {
      hasAddOrDel = true;
      snippetLines.push(line);
      oldCount += 1;
    } else if (line.startsWith(" ")) {
      snippetLines.push(line);
      oldCount += 1;
      newCount += 1;
    } else if (line.startsWith("\\")) {
      snippetLines.push(line);
    } else {
      snippetLines.push(` ${line}`);
      oldCount += 1;
      newCount += 1;
    }
  }

  if (!hasAddOrDel) return [];

  const hunks: DiffHunkInput[] = [
    {
      oldStart: 1,
      oldLines: oldCount,
      newStart: 1,
      newLines: newCount,
      lines: snippetLines,
    },
  ];
  const { additions, deletions } = countHunkChanges(hunks);
  return [
    {
      key: `fence:snippet:${additions}:${deletions}:${snippetLines.length}`,
      path: "",
      display: "",
      status: "modified",
      additions,
      deletions,
      hunks,
      language: undefined,
      showHeader: false,
      expanded: true,
      showGaps: false,
    },
  ];
}

/**
 * Serialize `DiffFileSectionInput[]` back to unified diff text for clipboard copy.
 */
export function formatSectionsForCopy(sections: readonly DiffFileSectionInput[]): string {
  const out: string[] = [];
  for (const file of sections) {
    if (file.path.length > 0) {
      out.push(`--- a/${file.previousPath ?? file.path}`);
      out.push(`+++ b/${file.path}`);
    }
    for (const hunk of file.hunks) {
      out.push(formatHunkHeader(hunk));
      for (const line of hunk.lines) out.push(line);
    }
  }
  return out.join("\n");
}
