/**
 * Lightweight structural symbol extractor used as a fast fallback when no LSP
 * server is installed or when a language (e.g. Markdown, TOML, Justfile, Shell)
 * does not run a language server.
 *
 * Produces standard `BrowserDocumentSymbol` trees and `BrowserWorkspaceSymbol`
 * matches using the exact same `SymbolKindNumber` vocabulary as LSP servers.
 */

import { readFile, stat } from "node:fs/promises";
import {
  fuzzyScore,
  inferLanguageId,
  type BrowserDocumentSymbol,
  type BrowserWorkspaceSymbol,
  type SymbolKindNumber,
} from "./shared.ts";
import { isLikelyBinaryBuffer, searchWorkspaceFiles } from "./fs.ts";

interface SymbolPattern {
  readonly regex: RegExp;
  readonly kind: SymbolKindNumber;
  readonly detailGroup?: number;
}

const TS_JS_PATTERNS: readonly SymbolPattern[] = [
  { regex: /^\s*(?:export\s+(?:default\s+)?)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/, kind: 5 },
  { regex: /^\s*(?:export\s+)?interface\s+([A-Za-z_$][\w$]*)/, kind: 11 },
  { regex: /^\s*(?:export\s+)?type\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*=/, kind: 26 },
  { regex: /^\s*(?:export\s+)?(?:const\s+)?enum\s+([A-Za-z_$][\w$]*)/, kind: 10 },
  {
    regex: /^\s*(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/,
    kind: 12,
  },
  {
    regex:
      /^\s*(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/,
    kind: 12,
  },
  { regex: /^\s*(?:export\s+)const\s+([A-Z][A-Z0-9_]{2,})\s*(?::[^=]+)?=/, kind: 14 },
  {
    regex:
      /^\s+(?:public|private|protected|static|readonly|async|get|set|\s)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^{;]+)?\{/,
    kind: 6,
  },
];

const RUST_PATTERNS: readonly SymbolPattern[] = [
  { regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+([A-Za-z_]\w*)/, kind: 2 },
  { regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?struct\s+([A-Za-z_]\w*)/, kind: 23 },
  { regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?enum\s+([A-Za-z_]\w*)/, kind: 10 },
  { regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?trait\s+([A-Za-z_]\w*)/, kind: 11 },
  { regex: /^\s*impl(?:<[^>]*>)?\s+(?:[A-Za-z_][\w:<>]*\s+for\s+)?([A-Za-z_][\w:]*)/, kind: 5 },
  {
    regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_]\w*)/,
    kind: 12,
  },
  { regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?type\s+([A-Za-z_]\w*)/, kind: 26 },
  { regex: /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:const|static)\s+([A-Z][A-Z0-9_]*)/, kind: 14 },
];

const GO_PATTERNS: readonly SymbolPattern[] = [
  { regex: /^\s*package\s+([A-Za-z_]\w*)/, kind: 4 },
  { regex: /^\s*type\s+([A-Za-z_]\w*)\s+struct\b/, kind: 23 },
  { regex: /^\s*type\s+([A-Za-z_]\w*)\s+interface\b/, kind: 11 },
  { regex: /^\s*type\s+([A-Za-z_]\w*)\b/, kind: 26 },
  { regex: /^\s*func\s+\([^)]*\)\s+([A-Za-z_]\w*)/, kind: 6 },
  { regex: /^\s*func\s+([A-Za-z_]\w*)/, kind: 12 },
  { regex: /^\s*const\s+([A-Za-z_]\w*)/, kind: 14 },
];

const PYTHON_PATTERNS: readonly SymbolPattern[] = [
  { regex: /^\s*class\s+([A-Za-z_]\w*)/, kind: 5 },
  { regex: /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)/, kind: 12 },
  { regex: /^([A-Z][A-Z0-9_]{2,})\s*(?::[^=]+)?=/, kind: 14 },
];

const NIX_PATTERNS: readonly SymbolPattern[] = [
  {
    regex:
      /^\s*([A-Za-z_][\w.-]*)\s*=\s*(?:pkgs\.callPackage|import|let|\{|\(|[A-Za-z_][\w.]*\s*:)/,
    kind: 7,
  },
];

const LUA_PATTERNS: readonly SymbolPattern[] = [
  { regex: /^\s*(?:local\s+)?function\s+([A-Za-z_][\w.:]*)/, kind: 12 },
];

const C_CPP_PATTERNS: readonly SymbolPattern[] = [
  { regex: /^\s*(?:class|struct)\s+([A-Za-z_]\w*)/, kind: 23 },
  { regex: /^\s*enum\s+(?:class\s+)?([A-Za-z_]\w*)/, kind: 10 },
  { regex: /^\s*namespace\s+([A-Za-z_]\w*)/, kind: 3 },
  { regex: /^\s*#define\s+([A-Za-z_]\w*)/, kind: 14 },
  { regex: /^[A-Za-z_][\w:*&<>\s]*\s+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const)?\s*\{/, kind: 12 },
];

const SHELL_PATTERNS: readonly SymbolPattern[] = [
  { regex: /^\s*(?:function\s+)?([A-Za-z_][\w-]*)\s*\(\s*\)\s*\{/, kind: 12 },
  { regex: /^\s*function\s+([A-Za-z_][\w-]*)/, kind: 12 },
];

const JUST_PATTERNS: readonly SymbolPattern[] = [
  { regex: /^([A-Za-z_][\w-]*)(?:\s+[^:=]*)?:/, kind: 12 },
];

const MARKDOWN_PATTERNS: readonly SymbolPattern[] = [
  { regex: /^(#{1,6})\s+(.+?)\s*#*$/, kind: 15 },
];

const YAML_TOML_PATTERNS: readonly SymbolPattern[] = [
  { regex: /^\[([^\]]+)\]/, kind: 3 },
  { regex: /^([A-Za-z_][\w.-]*)\s*[:=]/, kind: 20 },
];

const JSON_PATTERNS: readonly SymbolPattern[] = [{ regex: /^\s{0,2}"([^"]+)"\s*:/, kind: 20 }];

const RESERVED_METHOD_NAMES = new Set([
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "new",
  "typeof",
  "delete",
  "throw",
]);

function patternsForLanguage(languageId: string): readonly SymbolPattern[] {
  switch (languageId) {
    case "typescript":
    case "typescriptreact":
    case "javascript":
    case "javascriptreact":
      return TS_JS_PATTERNS;
    case "rust":
      return RUST_PATTERNS;
    case "go":
      return GO_PATTERNS;
    case "python":
      return PYTHON_PATTERNS;
    case "nix":
      return NIX_PATTERNS;
    case "lua":
      return LUA_PATTERNS;
    case "c":
    case "cpp":
      return C_CPP_PATTERNS;
    case "shellscript":
      return SHELL_PATTERNS;
    case "just":
      return JUST_PATTERNS;
    case "markdown":
    case "mdx":
      return MARKDOWN_PATTERNS;
    case "yaml":
    case "toml":
      return YAML_TOML_PATTERNS;
    case "json":
    case "jsonc":
      return JSON_PATTERNS;
    default:
      return TS_JS_PATTERNS;
  }
}

/** Extract a flat-or-nested document symbol outline directly from source text. */
export function extractFallbackDocumentSymbols(
  text: string,
  languageId: string,
): BrowserDocumentSymbol[] {
  const lines = text.split(/\r?\n/);
  if (languageId === "markdown" || languageId === "mdx") {
    return extractMarkdownHeadings(lines);
  }

  const patterns = patternsForLanguage(languageId);
  const symbols: BrowserDocumentSymbol[] = [];
  let inBlockComment = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;

    if (inBlockComment) {
      if (trimmed.includes("*/")) inBlockComment = false;
      continue;
    }
    if (trimmed.startsWith("/*")) {
      if (!trimmed.includes("*/")) inBlockComment = true;
      continue;
    }
    if (trimmed.startsWith("//") || trimmed.startsWith("# ") || trimmed.startsWith("--")) continue;

    for (const pattern of patterns) {
      const match = pattern.regex.exec(line);
      if (match === null) continue;
      const name = match[1]?.trim();
      if (name === undefined || name.length === 0) continue;
      if (pattern.kind === 6 && RESERVED_METHOD_NAMES.has(name)) continue;
      const col = Math.max(0, line.indexOf(name));
      const range = {
        start: { line: i, character: col },
        end: { line: i, character: col + name.length },
      };
      symbols.push({
        name,
        kind: pattern.kind,
        range,
        selectionRange: range,
        children: [],
      });
      break;
    }
  }

  return symbols;
}

function extractMarkdownHeadings(lines: readonly string[]): BrowserDocumentSymbol[] {
  interface StackEntry {
    readonly level: number;
    readonly node: {
      name: string;
      kind: SymbolKindNumber;
      range: BrowserDocumentSymbol["range"];
      selectionRange: BrowserDocumentSymbol["selectionRange"];
      children: BrowserDocumentSymbol[];
    };
  }

  const roots: BrowserDocumentSymbol[] = [];
  const stack: StackEntry[] = [];
  let inFence = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = MARKDOWN_PATTERNS[0]!.regex.exec(line);
    if (match === null) continue;
    const level = match[1]!.length;
    const title = match[2]!.trim();
    const col = Math.max(0, line.indexOf(title));
    const range = {
      start: { line: i, character: col },
      end: { line: i, character: col + title.length },
    };
    const node = {
      name: title,
      kind: 15 as SymbolKindNumber,
      range,
      selectionRange: range,
      children: [] as BrowserDocumentSymbol[],
    };

    while (stack.length > 0 && stack[stack.length - 1]!.level >= level) {
      stack.pop();
    }
    if (stack.length === 0) {
      roots.push(node);
    } else {
      stack[stack.length - 1]!.node.children.push(node);
    }
    stack.push({ level, node });
  }

  return roots;
}

/** Bounded fallback workspace symbol index when no LSP servers answer `workspace/symbol`. */
export async function searchFallbackWorkspaceSymbols(
  root: string,
  query: string,
  limit: number = 120,
  signal?: AbortSignal,
): Promise<BrowserWorkspaceSymbol[]> {
  const listing = await searchWorkspaceFiles({ root, query: "", limit: 250, signal });
  const matches: Array<{ readonly score: number; readonly symbol: BrowserWorkspaceSymbol }> = [];

  const collect = (
    items: readonly BrowserDocumentSymbol[],
    filePath: string,
    relativePath: string,
    containerName?: string,
  ): void => {
    for (const sym of items) {
      const score = fuzzyScore(query, sym.name);
      if (score >= 0) {
        matches.push({
          score,
          symbol: {
            name: sym.name,
            ...(containerName !== undefined ? { containerName } : {}),
            kind: sym.kind,
            path: filePath,
            relativePath,
            external: false,
            range: sym.selectionRange,
          },
        });
      }
      if (sym.children.length > 0) {
        collect(sym.children, filePath, relativePath, sym.name);
      }
    }
  };

  for (const file of listing.matches) {
    if (signal?.aborted) break;
    try {
      const info = await stat(file.path);
      if (!info.isFile() || info.size > 256 * 1024) continue;
      const buf = await readFile(file.path);
      if (isLikelyBinaryBuffer(buf)) continue;
      const text = buf.toString("utf8");
      const lang = inferLanguageId(file.path);
      const docSymbols = extractFallbackDocumentSymbols(text, lang);
      collect(docSymbols, file.path, file.relativePath);
    } catch {
      continue;
    }
  }

  matches.sort((a, b) => b.score - a.score || a.symbol.name.localeCompare(b.symbol.name));
  return matches.slice(0, limit).map((entry) => entry.symbol);
}
