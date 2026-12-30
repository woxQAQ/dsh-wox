/**
 * Shared Host/Client protocol contracts, route constants, and pure path/LSP
 * helpers for `dsh-code-browser`.
 */

export const CODE_BROWSER_PLUGIN_NAME = "code-browser";
export const CODE_BROWSER_SECTION_ID = "code-browser";

export const CODE_BROWSER_TREE_PATH = "/api/code-browser.tree";
export const CODE_BROWSER_FILE_PATH = "/api/code-browser.file";
export const CODE_BROWSER_RAW_PATH = "/api/code-browser.raw";
export const CODE_BROWSER_SEARCH_FILES_PATH = "/api/code-browser.search-files";
export const CODE_BROWSER_SEARCH_TEXT_PATH = "/api/code-browser.search-text";
export const CODE_BROWSER_LSP_PATH = "/api/code-browser.lsp";

export const CODE_BROWSER_TREE_ROUTE = "api/code-browser.tree";
export const CODE_BROWSER_FILE_ROUTE = "api/code-browser.file";
export const CODE_BROWSER_RAW_ROUTE = "api/code-browser.raw";
export const CODE_BROWSER_SEARCH_FILES_ROUTE = "api/code-browser.search-files";
export const CODE_BROWSER_SEARCH_TEXT_ROUTE = "api/code-browser.search-text";
export const CODE_BROWSER_LSP_ROUTE = "api/code-browser.lsp";

export const DEFAULT_MAX_TREE_ENTRIES = 2_000;
export const DEFAULT_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_SEARCH_RESULTS = 200;
export const DEFAULT_LSP_IDLE_TIMEOUT_MS = 10 * 60 * 1000;
export const DEFAULT_LSP_REQUEST_TIMEOUT_MS = 15_000;

export interface CodeBrowserErrorBody {
  readonly code: string;
  readonly message: string;
}

export type TreeEntryKind = "directory" | "file" | "symlink" | "other";

export interface BrowserTreeEntry {
  readonly name: string;
  readonly path: string;
  readonly relativePath: string;
  readonly kind: TreeEntryKind;
  readonly hidden: boolean;
  readonly ignored: boolean;
  readonly size: number;
  readonly isSymlink: boolean;
}

export interface BrowserTreeListing {
  readonly root: string;
  readonly path: string;
  readonly relativePath: string;
  readonly entries: readonly BrowserTreeEntry[];
  readonly truncated: boolean;
}

export type BrowserFileKind = "text" | "image" | "binary" | "too-large";

export interface BrowserFileDocument {
  readonly path: string;
  readonly relativePath: string;
  readonly name: string;
  readonly external: boolean;
  readonly kind: BrowserFileKind;
  readonly size: number;
  readonly mtimeMs: number;
  readonly languageId: string;
  readonly text?: string;
  readonly lineCount?: number;
  readonly mediaType?: string;
  readonly rawUrl?: string;
}

export interface BrowserFileSearchMatch {
  readonly path: string;
  readonly relativePath: string;
  readonly name: string;
  readonly score: number;
}

export interface BrowserFileSearchResponse {
  readonly root: string;
  readonly query: string;
  readonly matches: readonly BrowserFileSearchMatch[];
  readonly truncated: boolean;
}

export interface BrowserTextSearchHit {
  readonly path: string;
  readonly relativePath: string;
  readonly line: number;
  readonly character: number;
  readonly endCharacter: number;
  readonly lineText: string;
}

export interface BrowserTextSearchResponse {
  readonly root: string;
  readonly query: string;
  readonly hits: readonly BrowserTextSearchHit[];
  readonly truncated: boolean;
}

/** Standard LSP zero-based UTF-16 position. */
export interface LspPosition {
  readonly line: number;
  readonly character: number;
}

/** Standard LSP zero-based half-open range `[start, end)`. */
export interface LspRange {
  readonly start: LspPosition;
  readonly end: LspPosition;
}

/** Resolved navigation target returned to the IDE client. */
export interface BrowserLocation {
  readonly path: string;
  readonly relativePath: string;
  readonly external: boolean;
  readonly range: LspRange;
  readonly preview?: string;
}

export interface BrowserHoverResult {
  readonly markdown: string;
  readonly range?: LspRange;
  readonly serverId?: string;
}

export type DocumentHighlightKind = "text" | "read" | "write";

export interface BrowserDocumentHighlight {
  readonly range: LspRange;
  readonly kind: DocumentHighlightKind;
}

/**
 * Standard LSP `SymbolKind` numeric values (1..26).
 * Preserved verbatim so Outline & Workspace Symbol icons map uniformly across all servers.
 */
export type SymbolKindNumber =
  | 1
  | 2
  | 3
  | 4
  | 5
  | 6
  | 7
  | 8
  | 9
  | 10
  | 11
  | 12
  | 13
  | 14
  | 15
  | 16
  | 17
  | 18
  | 19
  | 20
  | 21
  | 22
  | 23
  | 24
  | 25
  | 26;

export interface BrowserDocumentSymbol {
  readonly name: string;
  readonly detail?: string;
  readonly kind: SymbolKindNumber;
  readonly range: LspRange;
  readonly selectionRange: LspRange;
  readonly children: readonly BrowserDocumentSymbol[];
}

export interface BrowserWorkspaceSymbol {
  readonly name: string;
  readonly containerName?: string;
  readonly kind: SymbolKindNumber;
  readonly path: string;
  readonly relativePath: string;
  readonly external: boolean;
  readonly range: LspRange;
}

export type LspServerState = "available" | "starting" | "ready" | "error" | "unavailable";

export interface LspServerStatusInfo {
  readonly id: string;
  readonly label: string;
  readonly command: string;
  readonly extensions: readonly string[];
  readonly available: boolean;
  readonly state: LspServerState;
  readonly workspaceRoot?: string;
  readonly openDocuments: number;
  readonly lastError?: string;
  readonly stderrTail?: string;
}

export type LspActionRequest =
  | { readonly action: "status"; readonly root: string }
  | {
      readonly action: "hover";
      readonly root: string;
      readonly path: string;
      readonly line: number;
      readonly character: number;
    }
  | {
      readonly action: "definition";
      readonly root: string;
      readonly path: string;
      readonly line: number;
      readonly character: number;
    }
  | {
      readonly action: "typeDefinition";
      readonly root: string;
      readonly path: string;
      readonly line: number;
      readonly character: number;
    }
  | {
      readonly action: "implementation";
      readonly root: string;
      readonly path: string;
      readonly line: number;
      readonly character: number;
    }
  | {
      readonly action: "declaration";
      readonly root: string;
      readonly path: string;
      readonly line: number;
      readonly character: number;
    }
  | {
      readonly action: "references";
      readonly root: string;
      readonly path: string;
      readonly line: number;
      readonly character: number;
    }
  | {
      readonly action: "documentHighlight";
      readonly root: string;
      readonly path: string;
      readonly line: number;
      readonly character: number;
    }
  | { readonly action: "documentSymbols"; readonly root: string; readonly path: string }
  | { readonly action: "workspaceSymbols"; readonly root: string; readonly query: string }
  | { readonly action: "restart"; readonly root: string; readonly serverId?: string };

export type LspActionResponse =
  | { readonly action: "status"; readonly servers: readonly LspServerStatusInfo[] }
  | {
      readonly action: "hover";
      readonly hover: BrowserHoverResult | null;
      readonly serverId?: string;
    }
  | {
      readonly action:
        | "definition"
        | "typeDefinition"
        | "implementation"
        | "declaration"
        | "references";
      readonly locations: readonly BrowserLocation[];
      readonly serverId?: string;
    }
  | {
      readonly action: "documentHighlight";
      readonly highlights: readonly BrowserDocumentHighlight[];
      readonly serverId?: string;
    }
  | {
      readonly action: "documentSymbols";
      readonly symbols: readonly BrowserDocumentSymbol[];
      readonly source: "lsp" | "fallback";
      readonly serverId?: string;
    }
  | {
      readonly action: "workspaceSymbols";
      readonly symbols: readonly BrowserWorkspaceSymbol[];
      readonly source: "lsp" | "fallback";
    }
  | { readonly action: "restart"; readonly ok: true };

export interface LspServerOverrideConfig {
  readonly id: string;
  readonly label?: string;
  readonly command: string;
  readonly args?: readonly string[];
  readonly extensions: readonly string[];
  readonly languageIds?: Readonly<Record<string, string>>;
  readonly rootMarkers?: readonly string[];
  readonly initializationOptions?: Record<string, unknown>;
  readonly enabled?: boolean;
}

export interface CodeBrowserConfig {
  readonly maxTreeEntries: number;
  readonly maxFileBytes: number;
  readonly maxSearchResults: number;
  readonly lspIdleTimeoutMs: number;
  readonly lspRequestTimeoutMs: number;
  readonly registerWithDshLsp: boolean;
  readonly servers: readonly LspServerOverrideConfig[];
}

export const SYMBOL_KIND_LABELS: Readonly<Record<SymbolKindNumber, string>> = {
  1: "file",
  2: "module",
  3: "namespace",
  4: "package",
  5: "class",
  6: "method",
  7: "property",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  15: "string",
  16: "number",
  17: "boolean",
  18: "array",
  19: "object",
  20: "key",
  21: "null",
  22: "enum-member",
  23: "struct",
  24: "event",
  25: "operator",
  26: "type-parameter",
};

const IMAGE_MEDIA_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".bmp": "image/bmp",
  ".avif": "image/avif",
};

const EXTENSION_TO_LANGUAGE_ID: Readonly<Record<string, string>> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescriptreact",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascriptreact",
  ".rs": "rust",
  ".go": "go",
  ".py": "python",
  ".pyi": "python",
  ".nix": "nix",
  ".lua": "lua",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".cxx": "cpp",
  ".hpp": "cpp",
  ".hh": "cpp",
  ".zig": "zig",
  ".sh": "shellscript",
  ".bash": "shellscript",
  ".zsh": "shellscript",
  ".fish": "fish",
  ".nu": "nushell",
  ".json": "json",
  ".jsonc": "jsonc",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".toml": "toml",
  ".md": "markdown",
  ".markdown": "markdown",
  ".mkd": "markdown",
  ".mdx": "mdx",
  ".html": "html",
  ".htm": "html",
  ".css": "css",
  ".scss": "scss",
  ".less": "less",
  ".sql": "sql",
  ".xml": "xml",
  ".java": "java",
  ".kt": "kotlin",
  ".rb": "ruby",
  ".php": "php",
  ".swift": "swift",
  ".dart": "dart",
  ".ex": "elixir",
  ".exs": "elixir",
  ".hs": "haskell",
  ".ml": "ocaml",
  ".vue": "vue",
  ".svelte": "svelte",
  ".astro": "astro",
  ".graphql": "graphql",
  ".gql": "graphql",
  ".proto": "protobuf",
  ".dockerfile": "dockerfile",
};

export function basenameOfPath(input: string): string {
  const normalized = input.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function dirnameOfPath(input: string): string {
  const normalized = input.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  if (idx < 0) return "";
  if (idx === 0) return "/";
  return normalized.slice(0, idx);
}

export function extensionOfPath(input: string): string {
  const base = basenameOfPath(input).toLowerCase();
  const idx = base.lastIndexOf(".");
  if (idx <= 0) return "";
  return base.slice(idx);
}

export function detectImageMediaType(input: string): string | undefined {
  return IMAGE_MEDIA_TYPES[extensionOfPath(input)];
}

export function inferLanguageId(input: string): string {
  const base = basenameOfPath(input).toLowerCase();
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === "makefile" || base === "gnumakefile") return "makefile";
  if (base === "justfile" || base === ".justfile") return "just";
  if (base === "flake.lock") return "json";
  return EXTENSION_TO_LANGUAGE_ID[extensionOfPath(input)] ?? "plaintext";
}

export function toRelativePath(
  root: string,
  target: string,
): { readonly relativePath: string; readonly external: boolean } {
  const normRoot = root.replace(/\\/g, "/").replace(/\/+$/, "");
  const normTarget = target.replace(/\\/g, "/");
  if (normTarget === normRoot) {
    return { relativePath: "", external: false };
  }
  const prefix = normRoot === "/" ? "/" : `${normRoot}/`;
  if (normTarget.startsWith(prefix)) {
    return { relativePath: normTarget.slice(prefix.length), external: false };
  }
  return { relativePath: normTarget, external: true };
}

/** Simple subsequence/prefix fuzzy score; returns `-1` when `query` does not match `candidate`. */
export function fuzzyScore(query: string, candidate: string): number {
  const q = query.trim().toLowerCase();
  if (q.length === 0) return 1;
  const text = candidate.toLowerCase();
  const base = basenameOfPath(text);
  const exactIdx = base.indexOf(q);
  if (exactIdx === 0) return 1000 - base.length;
  if (exactIdx > 0) return 700 - exactIdx * 4 - base.length;
  const fullIdx = text.indexOf(q);
  if (fullIdx >= 0) return 450 - fullIdx - text.length * 0.25;

  let qi = 0;
  let score = 100;
  let prevMatch = -1;
  for (let ti = 0; ti < text.length && qi < q.length; ti += 1) {
    if (text[ti] === q[qi]) {
      if (prevMatch === ti - 1) score += 18;
      else if (
        ti === 0 ||
        text[ti - 1] === "/" ||
        text[ti - 1] === "_" ||
        text[ti - 1] === "-" ||
        text[ti - 1] === "."
      )
        score += 12;
      prevMatch = ti;
      qi += 1;
    }
  }
  return qi === q.length ? Math.max(1, score - text.length * 0.2) : -1;
}
