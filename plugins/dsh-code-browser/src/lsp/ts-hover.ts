/**
 * TypeScript hover post-processing for type-only import/export specifiers.
 *
 * `tsserver` reports both value and type declarations when hovering a merged
 * symbol (e.g. `export type SessionId` + `export function SessionId(...)`) at
 * an `import type { SessionId }` or `import { type SessionId }` site. When the
 * cursor is provably inside a type-only import/export specifier and the hover
 * contains at least one type-space declaration, strip pure value declarations
 * (`function` / `const` / `let` / `var`) while preserving type declarations.
 */

import type { LspPosition } from "../shared.ts";

const PURE_VALUE_DECL_RE =
  /^(?:\(alias\)\s+)?(?:declare\s+)?(?:export\s+)?(?:async\s+)?(?:function|const|let|var)\b/;
const TYPE_SPACE_DECL_RE =
  /^(?:\(alias\)\s+)?(?:declare\s+)?(?:export\s+)?(?:type|interface|class|abstract\s+class|enum|const\s+enum|namespace|module)\b/;
const TOP_LEVEL_DECL_START_RE =
  /^(?:\(alias\)\s+|import\s+|export\s+|declare\s+|type\s+|interface\s+|class\s+|abstract\s+class\s+|enum\s+|const\s+enum\s+|namespace\s+|module\s+|function\s+|async\s+function\s+|const\s+|let\s+|var\s+)/;

function positionToOffset(text: string, position: LspPosition): number {
  let line = 0;
  let index = 0;
  while (line < position.line && index < text.length) {
    const nl = text.indexOf("\n", index);
    if (nl < 0) return text.length;
    index = nl + 1;
    line += 1;
  }
  return Math.min(text.length, index + Math.max(0, position.character));
}

/**
 * Determine whether `position` in TypeScript source lies on an identifier
 * imported or re-exported in a type-only position:
 * - `import type Foo from '...'`
 * - `import type * as Foo from '...'`
 * - `import type { Foo, Bar as Baz } from '...'` (single or multi-line)
 * - `import { a, type Foo, type Bar as Baz } from '...'`
 * - `export type { Foo } from '...'` / `export { type Foo } from '...'`
 */
export function isTypeOnlyImportExportAtPosition(
  sourceText: string,
  position: LspPosition,
): boolean {
  const offset = positionToOffset(sourceText, position);
  if (offset < 0 || offset > sourceText.length) return false;

  // Scan the bounded prefix before cursor for the nearest enclosing `import` / `export` statement.
  const windowStart = Math.max(0, offset - 2048);
  const prefix = sourceText.slice(windowStart, offset);

  const headerRe = /(?:^|[\n;])[ \t]*(import|export)\b/g;
  let lastHeaderEnd = -1;
  let match: RegExpExecArray | null;
  while ((match = headerRe.exec(prefix)) !== null) {
    lastHeaderEnd = match.index + match[0].length;
  }
  if (lastHeaderEnd < 0) return false;

  const clauseBeforeCursor = prefix.slice(lastHeaderEnd);
  // Already past the end of this import/export statement.
  if (clauseBeforeCursor.includes(";") || /\bfrom\s+['"`]/.test(clauseBeforeCursor)) {
    return false;
  }

  const openBrace = clauseBeforeCursor.lastIndexOf("{");
  const closeBrace = clauseBeforeCursor.lastIndexOf("}");
  const insideBraces = openBrace >= 0 && openBrace > closeBrace;

  // If outside braces and a new top-level declaration started on a subsequent line, we left the import/export.
  if (
    !insideBraces &&
    /\n[ \t]*(?:const|let|var|function|async\s+function|class|abstract\s+class|interface|type|enum|namespace|declare|return)\b/.test(
      clauseBeforeCursor,
    )
  ) {
    return false;
  }

  // Case 1: Statement-level `import type ...` or `export type ...`.
  if (/^\s+type\b/.test(clauseBeforeCursor) && !/^\s+type\s+from\b/.test(clauseBeforeCursor)) {
    return true;
  }

  // Case 2: Specifier-level `import { ..., type Foo [as Bar] }` or `export { ..., type Foo [as Bar] }`.
  if (insideBraces) {
    const afterBrace = clauseBeforeCursor.slice(openBrace + 1);
    const lastComma = afterBrace.lastIndexOf(",");
    const currentSpec = afterBrace.slice(lastComma + 1);
    if (
      /^\s*type\s+[A-Za-z_$][\w$]*(?:\s+as\s+[A-Za-z_$][\w$]*)?$/.test(currentSpec) ||
      /^\s*type\s+[A-Za-z_$]*$/.test(currentSpec)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Split a TypeScript quickinfo code block into logical top-level declaration segments
 * (keeping multi-line type/interface/function bodies attached to their header line).
 */
function splitTypeScriptDeclBlocks(code: string): string[] {
  const lines = code.replace(/\r\n/g, "\n").split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let braceDepth = 0;
  let parenDepth = 0;

  const updateDepth = (line: string) => {
    let inStr: string | null = null;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i]!;
      if (inStr !== null) {
        if (ch === "\\") {
          i += 1;
          continue;
        }
        if (ch === inStr) inStr = null;
        continue;
      }
      if (ch === '"' || ch === "'" || ch === "`") {
        inStr = ch;
        continue;
      }
      if (ch === "{") braceDepth += 1;
      else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
      else if (ch === "(") parenDepth += 1;
      else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    }
  };

  for (const line of lines) {
    const isTopLevelStart =
      current.length > 0 &&
      braceDepth === 0 &&
      parenDepth === 0 &&
      !/^\s/.test(line) &&
      TOP_LEVEL_DECL_START_RE.test(line);

    if (isTopLevelStart) {
      blocks.push(current.join("\n"));
      current = [line];
    } else {
      current.push(line);
    }
    updateDepth(line);
  }

  if (current.length > 0) {
    blocks.push(current.join("\n"));
  }
  return blocks;
}

/**
 * Strip pure value declarations (`(alias) function ...`, `(alias) const ...`, etc.)
 * from the leading TypeScript signature block when hovering a type-only import/export
 * of a merged value+type symbol.
 */
export function sanitizeTypeOnlyImportHover(
  markdown: string,
  sourceText: string,
  position: LspPosition,
): string {
  if (!isTypeOnlyImportExportAtPosition(sourceText, position)) {
    return markdown;
  }

  const fenceMatch = /^(\s*```(?:ts|tsx|typescript|typescriptreact)\s*\n)([\s\S]*?)(\n```)/i.exec(
    markdown,
  );
  if (fenceMatch === null) return markdown;

  const openFence = fenceMatch[1]!;
  const codeBody = fenceMatch[2]!;
  const closeFence = fenceMatch[3]!;
  const rest = markdown.slice(fenceMatch[0].length);

  const segments = splitTypeScriptDeclBlocks(codeBody);
  const hasTypeDecl = segments.some((seg) => TYPE_SPACE_DECL_RE.test(seg.trimStart()));
  const hasPureValueDecl = segments.some((seg) => PURE_VALUE_DECL_RE.test(seg.trimStart()));

  // Only filter when the symbol has BOTH a type-space declaration and a pure value declaration.
  // Preserves `import type { myFn }` (used for `typeof myFn`) where only a function exists.
  if (!hasTypeDecl || !hasPureValueDecl) {
    return markdown;
  }

  const kept = segments.filter((seg) => !PURE_VALUE_DECL_RE.test(seg.trimStart()));
  if (kept.length === 0) return markdown;

  return `${openFence}${kept.join("\n")}${closeFence}${rest}`;
}
