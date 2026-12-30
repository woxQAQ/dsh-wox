import type { SessionInput } from "@deepseek-ai/dsh-client-ui-conversation/client";

// The editor occupies real space between rows. Keep its DOM node mounted
// even when the anchor line is outside the virtual window.
export function commentLayout(afterLine: number, height: number, rowHeight: number) {
  const top = afterLine * rowHeight;
  return {
    codeOffset(scrollTop: number) {
      return scrollTop - Math.min(height, Math.max(0, scrollTop - top));
    },
    lineTop(index: number) {
      return index * rowHeight + (index >= afterLine ? height : 0);
    },
    segment(from: number, to: number, start: number, end: number) {
      const first = Math.max(from, Math.min(start, to));
      const last = Math.max(from, Math.min(end, to));
      return {
        before: (first - from) * rowHeight,
        after: (to - last) * rowHeight,
        start: Math.max(0, first - start),
        count: last - first,
      };
    },
  };
}

export interface CommentRange {
  readonly anchor: number;
  readonly start: number;
  readonly end: number;
}

export function selectCommentLine(
  previous: CommentRange | null,
  line: number,
  extend: boolean,
): CommentRange {
  const anchor = extend && previous ? previous.anchor : line;
  return { anchor, start: Math.min(anchor, line), end: Math.max(anchor, line) };
}

export function rangeLabel({ start, end }: CommentRange): string {
  return start === end ? `L${start}` : `L${start}-L${end}`;
}

export type ResolveInput = () =>
  | {
      readonly state: { getSnapshot(): { readonly draft: string } };
      readonly insertQuote: SessionInput["insertQuote"];
    }
  | undefined;

export function insertLineComment(
  resolveInput: ResolveInput,
  path: string,
  range: CommentRange,
  source: string,
  body: string,
): boolean {
  const comment = body.trim();
  if (!comment) return false;
  try {
    const input = resolveInput();
    if (!input) return false;
    let index = 1;
    for (const match of input.state
      .getSnapshot()
      .draft.matchAll(/^(?:> )?## User Comment ([0-9]+)/gm)) {
      index = Math.max(index, Number(match[1]) + 1);
    }
    const location = rangeLabel(range);
    const excerpt = source
      .split(/\r?\n/)
      .slice(range.start - 1, range.end)
      .join("\n");
    const markdown = [
      `## User Comment ${index}`,
      `File: \`${path}\` (${location})`,
      "",
      ...(excerpt && excerpt.length <= 2000 ? [excerpt.replace(/^/gm, "    "), ""] : []),
      comment,
    ].join("\n");
    return input.insertQuote(markdown, {
      label: `Comment ${index}`,
      title: `${path}:${location}`,
      detail: path,
      body: comment,
    });
  } catch {
    // A session can disappear between opening the comment and inserting it.
    return false;
  }
}
