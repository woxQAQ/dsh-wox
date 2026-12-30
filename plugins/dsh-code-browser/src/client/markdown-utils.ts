/**
 * Pure utilities for Markdown preview in `dsh-code-browser`:
 * - Markdown document detection
 * - YAML frontmatter extraction
 * - Relative / repo-root local path & image URL resolution
 * - Document-order heading index lookup for Outline -> Preview jumps
 */

import {
  CODE_BROWSER_RAW_ROUTE,
  detectImageMediaType,
  dirnameOfPath,
  extensionOfPath,
  type BrowserDocumentSymbol,
} from "../shared.ts";

export interface MarkdownFrontmatterEntry {
  readonly key: string;
  readonly value: string;
}

export interface SplitFrontmatterResult {
  readonly frontmatter: readonly MarkdownFrontmatterEntry[];
  readonly body: string;
  /** 0-based line index in the original file where `body` starts. */
  readonly bodyStartLine: number;
}

const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown", ".mdx", ".mkd"]);
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const SYSTEM_ABSOLUTE_PREFIXES = [
  "/home/",
  "/Users/",
  "/tmp/",
  "/var/",
  "/etc/",
  "/usr/",
  "/opt/",
  "/nix/",
  "/mnt/",
  "/root/",
];

export function isMarkdownDocument(languageId: string | undefined, filePath: string): boolean {
  if (languageId === "markdown" || languageId === "mdx") return true;
  return MARKDOWN_EXTENSIONS.has(extensionOfPath(filePath));
}

/**
 * Extract leading YAML frontmatter (`--- ... ---`) when present.
 * Only recognizes blocks whose non-empty lines match basic YAML key/list/comment
 * syntax so documents beginning with a thematic break (`---`) stay intact.
 */
export function splitMarkdownFrontmatter(source: string): SplitFrontmatterResult {
  const lines = source.split(/\r?\n/);
  if (lines.length < 3 || lines[0]!.trim() !== "---") {
    return { frontmatter: [], body: source, bodyStartLine: 0 };
  }

  let endIdx = -1;
  for (let i = 1; i < Math.min(lines.length, 120); i += 1) {
    const trimmed = lines[i]!.trim();
    if (trimmed === "---" || trimmed === "...") {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 2) {
    return { frontmatter: [], body: source, bodyStartLine: 0 };
  }

  const entries: Array<{ key: string; value: string }> = [];
  let activeEntry: { key: string; value: string } | null = null;

  for (let i = 1; i < endIdx; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;

    const isIndented = /^[ \t]+/.test(line);
    if (isIndented) {
      if (activeEntry === null) {
        return { frontmatter: [], body: source, bodyStartLine: 0 };
      }
      const itemText = trimmed.replace(/^-\s+/, "").trim();
      if (itemText.length > 0) {
        activeEntry.value =
          activeEntry.value.length > 0
            ? `${activeEntry.value}, ${stripYamlQuotes(itemText)}`
            : stripYamlQuotes(itemText);
      }
      continue;
    }

    const kvMatch = /^([A-Za-z0-9_.-]+)\s*:\s*(.*)$/.exec(line);
    if (kvMatch === null) {
      return { frontmatter: [], body: source, bodyStartLine: 0 };
    }
    const entry = { key: kvMatch[1]!, value: stripYamlQuotes(kvMatch[2]!.trim()) };
    entries.push(entry);
    activeEntry = entry;
  }

  if (entries.length === 0) {
    return { frontmatter: [], body: source, bodyStartLine: 0 };
  }

  const bodyStartLine = endIdx + 1;
  const body = lines.slice(bodyStartLine).join("\n");
  return { frontmatter: entries, body, bodyStartLine };
}

function stripYamlQuotes(raw: string): string {
  if (raw.length >= 2) {
    if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
      return raw.slice(1, -1);
    }
  }
  return raw;
}

export function normalizePosixPath(input: string): string {
  const normalized = input.replace(/\\/g, "/");
  const isAbs = normalized.startsWith("/");
  const parts = normalized.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!isAbs) {
        stack.push("..");
      }
    } else {
      stack.push(part);
    }
  }
  const joined = stack.join("/");
  return isAbs ? `/${joined}` : joined;
}

/**
 * Resolve a Markdown link or image destination against the current file and
 * workspace root. Returns `null` for remote URLs, fragment-only links, or
 * malformed destinations.
 */
export function resolveMarkdownLocalPath(
  currentFilePath: string,
  rawDestination: string,
  workspaceRoot: string | null,
): string | null {
  const trimmed = rawDestination.trim();
  if (trimmed.length === 0 || trimmed.startsWith("#")) return null;
  if (URI_SCHEME_RE.test(trimmed)) return null;

  const cleanPart = trimmed.split(/[?#]/u)[0] ?? "";
  if (cleanPart.length === 0) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(cleanPart);
  } catch {
    decoded = cleanPart;
  }
  if (/[\u0000-\u001f\u007f]/.test(decoded)) return null;

  if (decoded.startsWith("/")) {
    const normRoot = workspaceRoot !== null ? normalizePosixPath(workspaceRoot) : null;
    const isAlreadySystemOrRoot =
      (normRoot !== null && (decoded === normRoot || decoded.startsWith(`${normRoot}/`))) ||
      SYSTEM_ABSOLUTE_PREFIXES.some((prefix) => decoded.startsWith(prefix));
    if (isAlreadySystemOrRoot || normRoot === null) {
      return normalizePosixPath(decoded);
    }
    return normalizePosixPath(`${normRoot}${decoded}`);
  }

  const baseDir = dirnameOfPath(currentFilePath);
  if (baseDir.length === 0) return normalizePosixPath(decoded);
  return normalizePosixPath(`${baseDir}/${decoded}`);
}

/**
 * Resolve a local Markdown image destination into an absolute URL served by
 * `/api/code-browser.raw`, suitable for `MarkdownText`'s `pathImages` resolver.
 */
export function resolveMarkdownImageUrl(
  currentFilePath: string,
  rawDestination: string,
  workspaceRoot: string | null,
  origin?: string,
): string | undefined {
  const absPath = resolveMarkdownLocalPath(currentFilePath, rawDestination, workspaceRoot);
  if (absPath === null) return undefined;
  if (detectImageMediaType(absPath) === undefined) return undefined;

  const baseOrigin =
    origin ??
    (typeof window !== "undefined" && window.location?.origin && window.location.origin !== "null"
      ? window.location.origin
      : undefined);
  if (baseOrigin === undefined) return undefined;

  try {
    return new URL(
      `${CODE_BROWSER_RAW_ROUTE}?path=${encodeURIComponent(absPath)}`,
      `${baseOrigin}/`,
    ).href;
  } catch {
    return undefined;
  }
}

/**
 * Find the 0-based rendered heading index corresponding to `line` (or the
 * nearest enclosing preceding heading) for Outline -> Markdown Preview jumps.
 */
export function findHeadingIndexForLine(
  symbols: readonly BrowserDocumentSymbol[],
  line: number,
  bodyStartLine: number = 0,
): number {
  const headingLines: number[] = [];
  const visit = (nodes: readonly BrowserDocumentSymbol[]) => {
    for (const node of nodes) {
      if (node.range.start.line >= bodyStartLine) {
        headingLines.push(node.range.start.line);
      }
      if (node.children.length > 0) visit(node.children);
    }
  };
  visit(symbols);

  if (headingLines.length === 0) return -1;

  let best = -1;
  for (let i = 0; i < headingLines.length; i += 1) {
    const headingLine = headingLines[i]!;
    if (headingLine === line) return i;
    if (headingLine < line) best = i;
    else break;
  }
  return best;
}
