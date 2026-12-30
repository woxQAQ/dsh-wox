/**
 * VS Code-style Markdown preview surface reusing DSH's native `MarkdownText`
 * and `MarkdownDelegateProvider` (GFM tables, task lists, KaTeX math, Shiki
 * code blocks, footnotes, relative image previews, and clickable file links).
 */

import { memo, useCallback, useEffect, useMemo, useRef, type ReactNode } from "react";
import {
  MarkdownDelegateProvider,
  MarkdownText,
  type MarkdownLabels,
  type MarkdownPathImages,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { BrowserDocumentSymbol, LspRange } from "../shared.ts";
import type { CodeBrowserTranslate } from "./locales.ts";
import {
  findHeadingIndexForLine,
  resolveMarkdownImageUrl,
  resolveMarkdownLocalPath,
  splitMarkdownFrontmatter,
} from "./markdown-utils.ts";

export interface MarkdownPreviewProps {
  readonly root: string | null;
  readonly filePath: string;
  readonly text: string;
  readonly symbols: readonly BrowserDocumentSymbol[];
  readonly jumpTarget: {
    readonly path: string;
    readonly range: LspRange;
    readonly token: number;
  } | null;
  readonly compactPadding?: boolean;
  readonly t: CodeBrowserTranslate;
  readonly onOpenFile: (path: string, line?: number) => void;
}

export const MarkdownPreview = memo(function MarkdownPreview({
  root,
  filePath,
  text,
  symbols,
  jumpTarget,
  compactPadding = false,
  t,
  onOpenFile,
}: MarkdownPreviewProps): ReactNode {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const docRef = useRef<HTMLDivElement | null>(null);

  const parsed = useMemo(() => splitMarkdownFrontmatter(text), [text]);
  const totalLines = useMemo(() => Math.max(1, text.split(/\r?\n/).length), [text]);

  // Reference-stable Markdown chrome labels so MarkdownText preserves caches.
  const copyLabel = t("md.copyCode");
  const copiedLabel = t("md.copiedCode");
  const codeLabel = t("md.codeBlock");
  const wrapLabel = t("tabs.wrapOff");
  const unwrapLabel = t("tabs.wrapOn");
  const footnotes = t("md.footnotes");

  const labels = useMemo<MarkdownLabels>(
    () => ({
      code: {
        copyLabel,
        copiedLabel,
        toolbarLabels: { codeLabel, wrapLabel, unwrapLabel },
      },
      footnotes,
    }),
    [copyLabel, copiedLabel, codeLabel, wrapLabel, unwrapLabel, footnotes],
  );

  const pathImages = useMemo<MarkdownPathImages>(
    () => ({
      resolve: (dest: string) => resolveMarkdownImageUrl(filePath, dest, root),
    }),
    [filePath, root],
  );

  const handleOpenFile = useCallback(
    (linkPath: string, options?: { line?: number }) => {
      const resolved = resolveMarkdownLocalPath(filePath, linkPath, root);
      if (resolved === null) return;
      const zeroBasedLine = options?.line !== undefined ? Math.max(0, options.line - 1) : undefined;
      onOpenFile(resolved, zeroBasedLine);
    },
    [filePath, root, onOpenFile],
  );

  // Reset scroll to top when switching documents (unless an explicit jumpTarget targets this file).
  useEffect(() => {
    if (jumpTarget !== null && jumpTarget.path === filePath) return;
    if (scrollRef.current !== null) {
      scrollRef.current.scrollTop = 0;
    }
  }, [filePath]);

  // Scroll to the matching heading (or proportional position) when jumping from Outline / Search / Go to Line.
  useEffect(() => {
    if (jumpTarget === null || jumpTarget.path !== filePath) return;
    const container = scrollRef.current;
    const docEl = docRef.current;
    if (container === null || docEl === null) return;

    const targetLine = jumpTarget.range.start.line;
    const headingIndex = findHeadingIndexForLine(symbols, targetLine, parsed.bodyStartLine);
    if (headingIndex >= 0) {
      const headings = docEl.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6");
      const targetEl = headings[headingIndex];
      if (targetEl !== undefined) {
        targetEl.scrollIntoView({ block: "start", behavior: "smooth" });
        return;
      }
    }

    const ratio = Math.max(0, Math.min(1, targetLine / totalLines));
    container.scrollTo({
      top: Math.round(ratio * Math.max(0, container.scrollHeight - container.clientHeight)),
      behavior: "smooth",
    });
  }, [jumpTarget, filePath, symbols, parsed.bodyStartLine, totalLines]);

  return (
    <div
      ref={scrollRef}
      className={`dcb-md-preview${compactPadding ? " dcb-md-preview-compact" : ""}`}
      data-markdown-preview=""
    >
      <article ref={docRef} className="dcb-md-preview-doc">
        {parsed.frontmatter.length > 0 && (
          <dl className="dcb-md-frontmatter" aria-label={t("md.frontmatter")}>
            {parsed.frontmatter.map((entry, idx) => (
              <div key={`${entry.key}-${idx}`} className="dcb-md-fm-row">
                <dt className="dcb-md-fm-key">{entry.key}</dt>
                <dd className="dcb-md-fm-val">{entry.value || "—"}</dd>
              </div>
            ))}
          </dl>
        )}

        <MarkdownDelegateProvider openFile={handleOpenFile}>
          <MarkdownText text={parsed.body} labels={labels} pathImages={pathImages} omitHtml />
        </MarkdownDelegateProvider>
      </article>
    </div>
  );
});
