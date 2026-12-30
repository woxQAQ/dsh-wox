/**
 * VS Code-style floating LSP Hover popover.
 *
 * Parses standard LSP Markdown & JSDoc hover content (fenced signature code
 * blocks with automatic line wrapping, `@param`/`@returns`/`@deprecated`/etc.
 * tags, `{@link ...}`, inline code, emphasis, lists, headings, and `file://`
 * symbol links) and highlights fenced code blocks using DSH's shared
 * `useCodeHighlighter`.
 */

import {
  forwardRef,
  memo,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  useCodeHighlighter,
  type HighlightSpan,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { BrowserHoverResult, LspRange } from "../shared.ts";
import type { HoverRect } from "./hover-controller.ts";
import { parseHoverMarkdown, parseInlineTokens, type HoverInlineToken } from "./hover-markdown.ts";
import type { CodeBrowserTranslate } from "./locales.ts";

export interface HoverCardProps {
  readonly hover: BrowserHoverResult;
  readonly x: number;
  readonly anchorRect: HoverRect;
  readonly defaultLang: string;
  readonly t: CodeBrowserTranslate;
  readonly onFindReferences: () => void;
  readonly onJumpToLocation?: ((path: string, range: LspRange) => void) | undefined;
}

function renderTokens(
  tokens: readonly HoverInlineToken[],
  onJumpToLocation?: (path: string, range: LspRange) => void,
  keyPrefix: string = "t",
): ReactNode[] {
  return tokens.map((token, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (token.kind) {
      case "text":
        return token.text;
      case "code":
        return (
          <code key={key} className="dcb-hover-inline-code">
            {token.text}
          </code>
        );
      case "strong":
        return <strong key={key}>{renderTokens(token.children, onJumpToLocation, key)}</strong>;
      case "em":
        return <em key={key}>{renderTokens(token.children, onJumpToLocation, key)}</em>;
      case "strike":
        return <del key={key}>{renderTokens(token.children, onJumpToLocation, key)}</del>;
      case "link":
        return (
          <a
            key={key}
            href={token.href}
            target="_blank"
            rel="noreferrer"
            className="dcb-hover-link"
          >
            {token.label}
          </a>
        );
      case "file-link":
        if (onJumpToLocation !== undefined) {
          return (
            <button
              key={key}
              type="button"
              className="dcb-hover-file-link"
              title={`${token.path}:${token.line + 1}`}
              onClick={() => {
                onJumpToLocation(token.path, {
                  start: { line: token.line, character: token.character },
                  end: { line: token.line, character: token.character + 1 },
                });
              }}
            >
              {token.label}
            </button>
          );
        }
        return (
          <code key={key} className="dcb-hover-inline-code">
            {token.label}
          </code>
        );
    }
  });
}

function renderInline(
  text: string,
  onJumpToLocation?: (path: string, range: LspRange) => void,
): ReactNode[] {
  return renderTokens(parseInlineTokens(text), onJumpToLocation);
}

const HoverCodeBlock = memo(function HoverCodeBlock({
  code,
  lang,
}: {
  readonly code: string;
  readonly lang: string;
}) {
  const highlighter = useCodeHighlighter(lang);
  const highlighted: readonly (readonly HighlightSpan[])[] | undefined = useMemo(
    () => highlighter(code),
    [highlighter, code],
  );

  if (highlighted === undefined) {
    return (
      <pre className="dcb-hover-code">
        <code>{code}</code>
      </pre>
    );
  }

  return (
    <pre className="dcb-hover-code">
      <code>
        {highlighted.map((lineSpans, idx) => (
          <span key={idx} className="dcb-hover-code-line">
            {lineSpans.length === 0
              ? "\n"
              : lineSpans.map((span, sIdx) => (
                  <span key={sIdx} style={span.style}>
                    {span.text}
                  </span>
                ))}
            {idx < highlighted.length - 1 ? "\n" : ""}
          </span>
        ))}
      </code>
    </pre>
  );
});

interface HoverLayout {
  readonly left: number;
  readonly placement: "above" | "below";
  readonly offset: number;
  readonly maxHeight: number;
  readonly ready: boolean;
}

const HOVER_GAP_PX = 4;
const VIEWPORT_MARGIN_PX = 8;
const MAX_HOVER_HEIGHT_PX = 360;

export const HoverCard = memo(
  forwardRef<HTMLDivElement, HoverCardProps>(function HoverCard(
    { hover, x, anchorRect, defaultLang, t, onFindReferences, onJumpToLocation },
    forwardedRef,
  ) {
    const blocks = useMemo(() => parseHoverMarkdown(hover.markdown), [hover]);
    const localRef = useRef<HTMLDivElement | null>(null);
    const setCardRef = useCallback(
      (node: HTMLDivElement | null) => {
        localRef.current = node;
        if (typeof forwardedRef === "function") {
          forwardedRef(node);
        } else if (forwardedRef !== null) {
          forwardedRef.current = node;
        }
      },
      [forwardedRef],
    );

    const [layout, setLayout] = useState<HoverLayout>(() => ({
      left: Math.max(VIEWPORT_MARGIN_PX, x - 12),
      placement: "above",
      offset: VIEWPORT_MARGIN_PX,
      maxHeight: MAX_HOVER_HEIGHT_PX,
      ready: false,
    }));

    useLayoutEffect(() => {
      const el = localRef.current;
      if (el === null) return;

      const measure = () => {
        const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
        const vh = typeof window !== "undefined" ? window.innerHeight : 800;
        const rect = el.getBoundingClientRect();
        const spaceAbove = Math.max(0, anchorRect.top - HOVER_GAP_PX - VIEWPORT_MARGIN_PX);
        const spaceBelow = Math.max(0, vh - anchorRect.bottom - HOVER_GAP_PX - VIEWPORT_MARGIN_PX);

        const neededHeight = Math.min(rect.height, MAX_HOVER_HEIGHT_PX);
        const placement: "above" | "below" =
          spaceAbove >= Math.min(neededHeight, 200) || spaceAbove >= spaceBelow ? "above" : "below";

        const availableSpace = placement === "above" ? spaceAbove : spaceBelow;
        const maxHeight = Math.max(80, Math.min(MAX_HOVER_HEIGHT_PX, Math.floor(availableSpace)));
        const offset =
          placement === "above"
            ? Math.max(VIEWPORT_MARGIN_PX, Math.round(vh - anchorRect.top + HOVER_GAP_PX))
            : Math.max(VIEWPORT_MARGIN_PX, Math.round(anchorRect.bottom + HOVER_GAP_PX));
        const left = Math.round(
          Math.max(VIEWPORT_MARGIN_PX, Math.min(x - 12, vw - rect.width - VIEWPORT_MARGIN_PX)),
        );

        setLayout((prev) =>
          prev.ready &&
          prev.left === left &&
          prev.placement === placement &&
          prev.offset === offset &&
          prev.maxHeight === maxHeight
            ? prev
            : { left, placement, offset, maxHeight, ready: true },
        );
      };

      measure();
      if (typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      return () => {
        observer.disconnect();
      };
    }, [x, anchorRect.top, anchorRect.bottom, hover]);

    const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
    const maxWidth = Math.min(540, vw - VIEWPORT_MARGIN_PX * 2);

    const cardNode = (
      <div
        ref={setCardRef}
        className="dcb-hover-card"
        style={{
          left: layout.left,
          top: layout.placement === "below" ? layout.offset : undefined,
          bottom: layout.placement === "above" ? layout.offset : undefined,
          maxWidth,
          maxHeight: layout.maxHeight,
          visibility: layout.ready ? "visible" : "hidden",
        }}
        role="tooltip"
        onMouseDown={(e) => {
          e.stopPropagation();
        }}
      >
        <div className="dcb-hover-body">
          {blocks.map((block, index) => {
            switch (block.kind) {
              case "hr":
                return <hr key={index} className="dcb-hover-hr" />;
              case "code":
                return (
                  <HoverCodeBlock
                    key={index}
                    code={block.code}
                    lang={block.lang.length > 0 ? block.lang : defaultLang}
                  />
                );
              case "heading":
                return (
                  <div
                    key={index}
                    className={`dcb-hover-heading dcb-hover-h${Math.min(block.level, 3)}`}
                  >
                    {renderInline(block.text, onJumpToLocation)}
                  </div>
                );
              case "blockquote":
                return (
                  <blockquote key={index} className="dcb-hover-quote">
                    {renderInline(block.text, onJumpToLocation)}
                  </blockquote>
                );
              case "list": {
                const ListTag = block.ordered ? "ol" : "ul";
                return (
                  <ListTag key={index} className="dcb-hover-list">
                    {block.items.map((item, itemIdx) => (
                      <li key={itemIdx}>{renderInline(item, onJumpToLocation)}</li>
                    ))}
                  </ListTag>
                );
              }
              case "jsdoc": {
                const isDeprecated = block.tag.toLowerCase() === "@deprecated";
                return (
                  <div
                    key={index}
                    className={`dcb-hover-jsdoc${isDeprecated ? " dcb-hover-jsdoc-deprecated" : ""}`}
                  >
                    <span className="dcb-hover-jsdoc-tag">{block.tag}</span>
                    {block.name !== undefined && (
                      <code className="dcb-hover-jsdoc-name">{block.name}</code>
                    )}
                    {block.body.length > 0 && (
                      <>
                        <span className="dcb-hover-jsdoc-sep">—</span>
                        <span className="dcb-hover-jsdoc-desc">
                          {renderInline(block.body, onJumpToLocation)}
                        </span>
                      </>
                    )}
                  </div>
                );
              }
              case "paragraph":
                return (
                  <p key={index} className="dcb-hover-para">
                    {renderInline(block.text, onJumpToLocation)}
                  </p>
                );
            }
          })}
        </div>

        <div className="dcb-hover-footer">
          <button type="button" className="dcb-hover-action" onClick={onFindReferences}>
            {t("hover.findReferences")}
          </button>
        </div>
      </div>
    );

    return typeof document !== "undefined" && document.body !== null
      ? createPortal(cardNode, document.body)
      : cardNode;
  }),
);
