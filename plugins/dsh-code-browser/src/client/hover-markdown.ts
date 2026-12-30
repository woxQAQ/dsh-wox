/**
 * Structured Markdown + JSDoc parser for LSP hover content.
 *
 * Handles:
 * - Fenced code blocks (signatures, `@example` snippets)
 * - JSDoc tag entries emitted by `typescript-language-server` and other LSPs
 *   (`*@param* \`name\` — desc`, `*@returns* — desc`, `@deprecated`, `@throws`,
 *   `@template`, `@see`, `@default`, `@since`, `@example`, etc.)
 * - Headings, unordered/ordered lists, blockquotes, horizontal rules
 * - Inline Markdown: `{@link ...}`, backtick code, `***bold italic***`,
 *   `**bold**`, `*italic*`, `_italic_`, `~~strike~~`, `[label](url)` (both
 *   `http(s)://` and `file://...#Lline,col` jump links), and escaped chars.
 */

export type HoverBlock =
  | { readonly kind: "code"; readonly lang: string; readonly code: string }
  | { readonly kind: "hr" }
  | { readonly kind: "heading"; readonly level: number; readonly text: string }
  | { readonly kind: "blockquote"; readonly text: string }
  | { readonly kind: "list"; readonly ordered: boolean; readonly items: readonly string[] }
  | {
      readonly kind: "jsdoc";
      readonly tag: string;
      readonly name?: string | undefined;
      readonly body: string;
    }
  | { readonly kind: "paragraph"; readonly text: string };

export type HoverInlineToken =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "strong"; readonly children: readonly HoverInlineToken[] }
  | { readonly kind: "em"; readonly children: readonly HoverInlineToken[] }
  | { readonly kind: "strike"; readonly children: readonly HoverInlineToken[] }
  | { readonly kind: "link"; readonly label: string; readonly href: string }
  | {
      readonly kind: "file-link";
      readonly label: string;
      readonly path: string;
      readonly line: number;
      readonly character: number;
    };

const NAMED_JSDOC_TAGS = new Set([
  "@param",
  "@arg",
  "@argument",
  "@template",
  "@typeParam",
  "@typeparam",
  "@property",
  "@prop",
  "@typedef",
  "@callback",
]);

const JSDOC_LINE_RE = /^\s*(?:\*\*|\*|__|_)?(@[a-zA-Z][\w-]*)(?:\*\*|\*|__|_)?(?:\s+(.*))?$/;

function stripTrailingHardBreak(line: string): string {
  return line.replace(/\s{2,}$/, "").trimEnd();
}

function parseJsdocLine(
  line: string,
): { readonly tag: string; readonly name?: string; readonly body: string } | null {
  const match = JSDOC_LINE_RE.exec(line);
  if (match === null) return null;
  const tag = match[1]!;
  const rawRest = stripTrailingHardBreak((match[2] ?? "").trim());

  if (NAMED_JSDOC_TAGS.has(tag) && rawRest.length > 0) {
    // Support `@param \`id\` — desc`, `@param id - desc`, `@param {string} id desc`, `@param [id]`
    const namedMatch =
      /^(?:\{[^}]+\}\s+)?(?:`([^`]+)`|(\[?[A-Za-z_$][\w$.=\]]*))(?:\s*(?:—|–|-|:)\s*|\s+|$)([\s\S]*)$/.exec(
        rawRest,
      );
    if (namedMatch !== null) {
      const name = namedMatch[1] ?? namedMatch[2];
      const body = (namedMatch[3] ?? "").trim();
      if (name !== undefined && name.length > 0) {
        return { tag, name, body };
      }
    }
  }

  const body = rawRest.replace(/^(?:—|–|-|:)\s*/, "").trim();
  return { tag, body };
}

/** Parse a `file:///path/to/file.ts#L13%2C1` or `#13,1` LSP link target. */
export function parseFileHref(
  href: string,
): { readonly path: string; readonly line: number; readonly character: number } | null {
  if (!href.startsWith("file://")) return null;
  const hashIdx = href.indexOf("#");
  const rawUri = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
  const rawFragment = hashIdx >= 0 ? decodeURIComponent(href.slice(hashIdx + 1)) : "";

  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(rawUri.replace(/^file:\/\//, ""));
  } catch {
    return null;
  }
  if (!decodedPath.startsWith("/")) return null;

  let line = 0;
  let character = 0;
  const locMatch = /^L?(\d+)(?:[,:](\d+))?/i.exec(rawFragment);
  if (locMatch !== null) {
    line = Math.max(0, Number.parseInt(locMatch[1]!, 10) - 1);
    if (locMatch[2] !== undefined) {
      character = Math.max(0, Number.parseInt(locMatch[2], 10) - 1);
    }
  }
  return { path: decodedPath, line, character };
}

export function parseHoverMarkdown(raw: string): HoverBlock[] {
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const blocks: HoverBlock[] = [];
  let para: string[] = [];
  let inFence = false;
  let fenceLang = "";
  let fenceLines: string[] = [];
  let listOrdered: boolean | null = null;
  let listItems: string[] = [];
  let quoteLines: string[] = [];
  let activeJsdoc: { tag: string; name?: string; bodyLines: string[] } | null = null;

  const flushPara = () => {
    if (para.length === 0) return;
    const joined = para.map(stripTrailingHardBreak).join("\n").trim();
    if (joined.length > 0) {
      blocks.push({ kind: "paragraph", text: joined });
    }
    para = [];
  };

  const flushList = () => {
    if (listItems.length === 0 || listOrdered === null) return;
    blocks.push({ kind: "list", ordered: listOrdered, items: listItems });
    listOrdered = null;
    listItems = [];
  };

  const flushQuote = () => {
    if (quoteLines.length === 0) return;
    blocks.push({ kind: "blockquote", text: quoteLines.join("\n").trim() });
    quoteLines = [];
  };

  const flushJsdoc = () => {
    if (activeJsdoc === null) return;
    blocks.push({
      kind: "jsdoc",
      tag: activeJsdoc.tag,
      ...(activeJsdoc.name !== undefined ? { name: activeJsdoc.name } : {}),
      body: activeJsdoc.bodyLines.join("\n").trim(),
    });
    activeJsdoc = null;
  };

  const flushAllText = () => {
    flushPara();
    flushList();
    flushQuote();
    flushJsdoc();
  };

  for (const line of lines) {
    const fenceMatch = /^\s*```([^\s`]*)\s*$/.exec(line);
    if (fenceMatch !== null) {
      if (!inFence) {
        flushAllText();
        inFence = true;
        fenceLang = fenceMatch[1] ?? "";
        fenceLines = [];
      } else {
        blocks.push({ kind: "code", lang: fenceLang, code: fenceLines.join("\n") });
        inFence = false;
        fenceLang = "";
        fenceLines = [];
      }
      continue;
    }

    if (inFence) {
      fenceLines.push(line);
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushAllText();
      blocks.push({ kind: "hr" });
      continue;
    }

    if (line.trim().length === 0) {
      flushAllText();
      continue;
    }

    // JSDoc tag line (e.g. `*@param* \`id\` — desc`, `*@returns* — desc`, `@deprecated ...`)
    const jsdoc = parseJsdocLine(line);
    if (jsdoc !== null) {
      flushAllText();
      activeJsdoc = {
        tag: jsdoc.tag,
        ...(jsdoc.name !== undefined ? { name: jsdoc.name } : {}),
        bodyLines: jsdoc.body.length > 0 ? [jsdoc.body] : [],
      };
      continue;
    }

    // Continuation line belonging to an active JSDoc entry before a blank line.
    if (activeJsdoc !== null) {
      activeJsdoc.bodyLines.push(stripTrailingHardBreak(line.trim()));
      continue;
    }

    // Markdown heading
    const headingMatch = /^\s*(#{1,6})\s+(.+)$/.exec(line);
    if (headingMatch !== null) {
      flushAllText();
      blocks.push({
        kind: "heading",
        level: headingMatch[1]!.length,
        text: headingMatch[2]!.trim(),
      });
      continue;
    }

    // Blockquote
    const quoteMatch = /^\s*>\s?(.*)$/.exec(line);
    if (quoteMatch !== null) {
      flushPara();
      flushList();
      quoteLines.push(stripTrailingHardBreak(quoteMatch[1]!));
      continue;
    }
    flushQuote();

    // Unordered / ordered list item
    const ulMatch = /^\s*[-*+]\s+(.+)$/.exec(line);
    const olMatch = /^\s*\d+\.\s+(.+)$/.exec(line);
    if (ulMatch !== null || olMatch !== null) {
      flushPara();
      const ordered = olMatch !== null;
      const itemText = stripTrailingHardBreak((ulMatch?.[1] ?? olMatch?.[1] ?? "").trim());
      if (listOrdered !== null && listOrdered !== ordered) {
        flushList();
      }
      listOrdered = ordered;
      listItems.push(itemText);
      continue;
    }
    flushList();

    para.push(line);
  }

  if (inFence && fenceLines.length > 0) {
    blocks.push({ kind: "code", lang: fenceLang, code: fenceLines.join("\n") });
  } else {
    flushAllText();
  }

  return blocks;
}

function unescapeMarkdown(text: string): string {
  return text.replace(/\\([\\`*_{}[\]()#+\-.!<>|])/g, "$1");
}

const INLINE_PATTERN =
  /(`[^`\n]+`|\{@link(?:code|plain)?\s+([^}\s|]+)(?:\s*[|\s]\s*([^}]+))?\}|\[([^\]]+)\]\(([^)]+)\)|\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|\*([^*\n]+)\*|(?<![A-Za-z0-9_])_([^_\n]+)_(?![A-Za-z0-9_]))/g;

export function parseInlineTokens(text: string): HoverInlineToken[] {
  const tokens: HoverInlineToken[] = [];
  let cursor = 0;
  let match: RegExpExecArray | null;
  const pattern = new RegExp(INLINE_PATTERN.source, "g");

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > cursor) {
      tokens.push({ kind: "text", text: unescapeMarkdown(text.slice(cursor, match.index)) });
    }

    const full = match[0];
    if (match[1] !== undefined && full.startsWith("`") && full.endsWith("`")) {
      tokens.push({ kind: "code", text: full.slice(1, -1) });
    } else if (match[2] !== undefined) {
      // `{@link Target}` or `{@link Target | label}`
      const target = match[2];
      const label = (match[3] ?? target).trim();
      if (/^https?:\/\//i.test(target)) {
        tokens.push({ kind: "link", label, href: target });
      } else {
        tokens.push({ kind: "code", text: label });
      }
    } else if (match[4] !== undefined && match[5] !== undefined) {
      const label = unescapeMarkdown(match[4]);
      const href = match[5].trim();
      if (/^https?:\/\//i.test(href)) {
        tokens.push({ kind: "link", label, href });
      } else {
        const fileTarget = parseFileHref(href);
        if (fileTarget !== null) {
          tokens.push({ kind: "file-link", label, ...fileTarget });
        } else {
          tokens.push({ kind: "code", text: label });
        }
      }
    } else if (match[6] !== undefined) {
      tokens.push({
        kind: "strong",
        children: [{ kind: "em", children: parseInlineTokens(match[6]) }],
      });
    } else if (match[7] !== undefined || match[8] !== undefined) {
      tokens.push({ kind: "strong", children: parseInlineTokens(match[7] ?? match[8]!) });
    } else if (match[9] !== undefined) {
      tokens.push({ kind: "strike", children: parseInlineTokens(match[9]) });
    } else if (match[10] !== undefined || match[11] !== undefined) {
      tokens.push({ kind: "em", children: parseInlineTokens(match[10] ?? match[11]!) });
    }

    cursor = match.index + full.length;
  }

  if (cursor < text.length) {
    tokens.push({ kind: "text", text: unescapeMarkdown(text.slice(cursor)) });
  }
  return tokens;
}
