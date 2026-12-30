/**
 * Virtualized VS Code-style read-only code editor viewport.
 *
 * Features:
 * - O(1) row virtualization in nowrap mode (handles 50,000+ lines smoothly).
 * - Non-blocking visible-first Shiki highlighting via `DocumentHighlightController`.
 * - Accurate `(clientX, clientY) -> { line, character }` mapping using browser
 *   caret APIs across highlighted `<span>` runs.
 * - Debounced LSP Hover popover (`HoverCard`) that stays open when hovered.
 * - `Cmd/Ctrl + Hover` identifier underline & `Cmd/Ctrl + Click` Go to Definition.
 * - LSP Document Highlights (read/write/text occurrences) & jump-target flash.
 * - Built-in Find-in-File bar (`Cmd/Ctrl + F`) with match navigation & regex/case toggles.
 * - Right-click IDE context menu (Definition / TypeDef / Implementation / References / Copy).
 */

import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  languageForPath,
  useCodeHighlighter,
  type HighlightSpan,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { BrowserDocumentHighlight, LspPosition, LspRange } from "../shared.ts";
import { postLspAction } from "./api.ts";
import { commentLayout, type CommentRange } from "./comments.ts";
import { DocumentHighlightController } from "./highlight.ts";
import {
  HoverController,
  type HoverRect,
  type HoverStateSnapshot,
  type HoverTarget,
} from "./hover-controller.ts";
import { HoverCard } from "./HoverCard.tsx";
import { CloseIcon } from "./icons.tsx";
import type { CodeBrowserTranslate } from "./locales.ts";

export const CODE_ROW_HEIGHT = 21;
const OVERSCAN_ROWS = 28;

export interface CodeViewportHandle {
  openFind: () => void;
  scrollToLine: (zeroBasedLine: number) => void;
  focus: () => void;
}

export interface CodeViewportProps {
  readonly root: string;
  readonly filePath: string;
  readonly relativePath: string;
  readonly text: string;
  readonly initialScrollTop: number;
  readonly cursor: LspPosition;
  readonly wordWrap: boolean;
  readonly hoverDisabled?: boolean;
  readonly comment?:
    | {
        range: CommentRange | null;
        select: (line: number, extend: boolean) => void;
        editor: ReactNode;
      }
    | undefined;
  readonly docHighlights: readonly BrowserDocumentHighlight[];
  readonly t: CodeBrowserTranslate;
  readonly onScrollTopChange: (scrollTop: number) => void;
  readonly onCursorChange: (position: LspPosition, requestHighlights: boolean) => void;
  readonly onLspNavigate: (
    kind: "definition" | "typeDefinition" | "implementation" | "declaration" | "references",
    position: LspPosition,
    symbolLabel: string,
  ) => void;
  readonly onJumpToLocation?: ((path: string, range: LspRange) => void) | undefined;
  readonly onCopyText: (value: string) => void;
}

interface TokenSpan {
  readonly line: number;
  readonly start: number;
  readonly end: number;
  readonly word: string;
}

interface FindMatch {
  readonly line: number;
  readonly start: number;
  readonly end: number;
}

interface RangeOverlay {
  readonly start: number;
  readonly end: number;
  readonly className: string;
}

interface ContextMenuState {
  readonly x: number;
  readonly y: number;
  readonly position: LspPosition;
  readonly word: string;
}

const IDENT_CHAR_RE = /[\p{L}\p{N}_$]/u;

/** Find the identifier word covering `character` in `lineText`, or `null` if punctuation/whitespace. */
export function extractWordAt(
  lineText: string,
  lineIndex: number,
  character: number,
): TokenSpan | null {
  if (lineText.length === 0) return null;
  let idx = Math.max(0, Math.min(character, lineText.length - 1));
  if (!IDENT_CHAR_RE.test(lineText[idx] ?? "")) {
    if (idx > 0 && IDENT_CHAR_RE.test(lineText[idx - 1] ?? "")) {
      idx -= 1;
    } else {
      return null;
    }
  }
  let start = idx;
  let end = idx + 1;
  while (start > 0 && IDENT_CHAR_RE.test(lineText[start - 1] ?? "")) start -= 1;
  while (end < lineText.length && IDENT_CHAR_RE.test(lineText[end] ?? "")) end += 1;
  return { line: lineIndex, start, end, word: lineText.slice(start, end) };
}

/** Resolve exact UTF-16 character offset within a `.dcb-code-text` line element from pointer coords. */
function resolveCharacterOffset(
  lineTextEl: HTMLElement,
  lineText: string,
  clientX: number,
  clientY: number,
): number {
  const doc = lineTextEl.ownerDocument;
  let targetNode: Node | null = null;
  let targetOffset = 0;

  const docAny = doc as unknown as {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };

  if (typeof docAny.caretRangeFromPoint === "function") {
    const range = docAny.caretRangeFromPoint(clientX, clientY);
    if (range !== null && lineTextEl.contains(range.startContainer)) {
      targetNode = range.startContainer;
      targetOffset = range.startOffset;
    }
  } else if (typeof docAny.caretPositionFromPoint === "function") {
    const pos = docAny.caretPositionFromPoint(clientX, clientY);
    if (pos !== null && lineTextEl.contains(pos.offsetNode)) {
      targetNode = pos.offsetNode;
      targetOffset = pos.offset;
    }
  }

  if (targetNode !== null) {
    if (targetNode.nodeType === Node.TEXT_NODE) {
      const walker = doc.createTreeWalker(lineTextEl, NodeFilter.SHOW_TEXT);
      let acc = 0;
      let node = walker.nextNode();
      while (node !== null) {
        if (node === targetNode) {
          return Math.max(0, Math.min(lineText.length, acc + targetOffset));
        }
        acc += node.textContent?.length ?? 0;
        node = walker.nextNode();
      }
    }
  }

  // Fallback: approximate monospace cell width from the line element's bounding rect.
  const rect = lineTextEl.getBoundingClientRect();
  const approxCharWidth = 7.8;
  const raw = Math.floor((clientX - rect.left) / approxCharWidth);
  return Math.max(0, Math.min(lineText.length, raw));
}

/** Measure the exact client bounding rect of UTF-16 range `[start, end)` inside `.dcb-code-text`. */
function measureTokenRect(codeTextEl: HTMLElement, start: number, end: number): HoverRect | null {
  const doc = codeTextEl.ownerDocument;
  if (typeof doc.createRange !== "function") return null;

  const walker = doc.createTreeWalker(codeTextEl, NodeFilter.SHOW_TEXT);
  let acc = 0;
  let startNode: Node | null = null;
  let startOffset = 0;
  let endNode: Node | null = null;
  let endOffset = 0;

  let node = walker.nextNode();
  while (node !== null) {
    const len = node.textContent?.length ?? 0;
    if (startNode === null && acc + len > start) {
      startNode = node;
      startOffset = Math.max(0, start - acc);
    }
    if (acc + len >= end) {
      endNode = node;
      endOffset = Math.max(0, end - acc);
      break;
    }
    acc += len;
    node = walker.nextNode();
  }

  if (startNode === null || endNode === null) return null;

  const range = doc.createRange();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  const rect = range.getBoundingClientRect();
  if (rect.width <= 0 && rect.height <= 0) return null;
  return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom };
}

/** Split highlighted Shiki spans cleanly at overlay boundaries (search, highlights, cmd-link). */
function renderLineWithOverlays(
  lineText: string,
  spans: readonly HighlightSpan[] | undefined,
  overlays: readonly RangeOverlay[],
): ReactNode {
  if (lineText.length === 0) return "\u00a0";

  const baseSpans: readonly HighlightSpan[] =
    spans !== undefined && spans.length > 0 ? spans : [{ text: lineText, style: {} }];

  if (overlays.length === 0) {
    return baseSpans.map((span, idx) => (
      <span key={idx} style={span.style}>
        {span.text}
      </span>
    ));
  }

  // Collect split boundaries across both Shiki tokens and overlay intervals.
  const cuts = new Set<number>([0, lineText.length]);
  let offset = 0;
  const tokenRanges: Array<{ start: number; end: number; style: HighlightSpan["style"] }> = [];
  for (const span of baseSpans) {
    const start = offset;
    const end = Math.min(lineText.length, offset + span.text.length);
    tokenRanges.push({ start, end, style: span.style });
    cuts.add(start);
    cuts.add(end);
    offset = end;
  }
  for (const ov of overlays) {
    cuts.add(Math.max(0, Math.min(lineText.length, ov.start)));
    cuts.add(Math.max(0, Math.min(lineText.length, ov.end)));
  }

  const sortedCuts = [...cuts].sort((a, b) => a - b);
  const nodes: ReactNode[] = [];
  let tokIdx = 0;

  for (let i = 0; i < sortedCuts.length - 1; i += 1) {
    const segStart = sortedCuts[i]!;
    const segEnd = sortedCuts[i + 1]!;
    if (segEnd <= segStart) continue;

    while (tokIdx < tokenRanges.length - 1 && tokenRanges[tokIdx]!.end <= segStart) {
      tokIdx += 1;
    }
    const token = tokenRanges[tokIdx];
    const classes: string[] = [];
    for (const ov of overlays) {
      if (ov.start <= segStart && ov.end >= segEnd) {
        classes.push(ov.className);
      }
    }

    const slice = lineText.slice(segStart, segEnd);
    if (classes.length === 0) {
      nodes.push(
        <span key={segStart} style={token?.style}>
          {slice}
        </span>,
      );
    } else {
      nodes.push(
        <span key={segStart} style={token?.style} className={classes.join(" ")}>
          {slice}
        </span>,
      );
    }
  }

  return nodes;
}

export const CodeViewport = memo(
  forwardRef<CodeViewportHandle, CodeViewportProps>(function CodeViewport(
    {
      root,
      filePath,
      relativePath,
      text,
      initialScrollTop,
      cursor,
      wordWrap,
      hoverDisabled = false,
      comment,
      docHighlights,
      t,
      onScrollTopChange,
      onCursorChange,
      onLspNavigate,
      onJumpToLocation,
      onCopyText,
    },
    ref,
  ) {
    const lines = useMemo(() => (text.length === 0 ? [""] : text.split(/\r?\n/)), [text]);
    const language = useMemo(() => languageForPath(filePath), [filePath]);
    const shikiHighlighter = useCodeHighlighter(language);

    const [hlController] = useState(() => new DocumentHighlightController());
    useEffect(
      () => () => {
        hlController.dispose();
      },
      [hlController],
    );
    useEffect(() => {
      hlController.setDocument(`${filePath}:${text.length}`, lines, shikiHighlighter);
    }, [hlController, filePath, text.length, lines, shikiHighlighter]);

    const hlVersion = useSyncExternalStore(
      hlController.subscribe,
      hlController.getVersion,
      hlController.getVersion,
    );

    const scrollRef = useRef<HTMLDivElement | null>(null);
    const hoverCardElRef = useRef<HTMLDivElement | null>(null);
    const hoverParamsRef = useRef({ root, filePath });
    hoverParamsRef.current = { root, filePath };

    const [scrollTop, setScrollTop] = useState(initialScrollTop);
    const [viewportHeight, setViewportHeight] = useState(640);
    const [cmdHeld, setCmdHeld] = useState(false);
    const [linkToken, setLinkToken] = useState<TokenSpan | null>(null);
    const [hoverState, setHoverState] = useState<HoverStateSnapshot | null>(null);
    const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

    // Find-in-file state
    const [findOpen, setFindOpen] = useState(false);
    const [findQuery, setFindQuery] = useState("");
    const [findCase, setFindCase] = useState(false);
    const [findRegex, setFindRegex] = useState(false);
    const [findIndex, setFindIndex] = useState(0);
    const findInputRef = useRef<HTMLInputElement | null>(null);

    const [hoverController] = useState(
      () =>
        new HoverController({
          fetchHover: async (target, signal) => {
            const { root: curRoot, filePath: curPath } = hoverParamsRef.current;
            const res = await postLspAction(
              {
                action: "hover",
                root: curRoot,
                path: curPath,
                line: target.line,
                character: target.character,
              },
              signal,
            );
            return res.action === "hover" ? res.hover : null;
          },
          getCardRect: () => {
            const el = hoverCardElRef.current;
            if (el === null) return null;
            const r = el.getBoundingClientRect();
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
          },
          onChange: (snapshot) => {
            setHoverState(snapshot);
          },
        }),
    );

    useEffect(
      () => () => {
        hoverController.dispose();
      },
      [hoverController],
    );

    // Reset transient overlays and hover cache when switching or reloading a file.
    useEffect(() => {
      hoverController.resetDocument();
      setLinkToken(null);
      setContextMenu(null);
    }, [filePath, text, hoverController]);

    // Dismiss hover whenever an overlaying modal/menu/find bar takes focus.
    useEffect(() => {
      if (hoverDisabled || contextMenu !== null || findOpen) {
        hoverController.dismiss(false);
      }
    }, [hoverDisabled, contextMenu, findOpen, hoverController]);

    // Global pointer / keyboard / blur hooks that keep HoverController synced across portals.
    useEffect(() => {
      const onPointerMove = (e: PointerEvent) => {
        if (!hoverController.isActive) return;
        const target = e.target instanceof Node ? e.target : null;
        if (target !== null && scrollRef.current?.contains(target)) {
          return;
        }
        hoverController.handleOutsideEditorMove(e.clientX, e.clientY, e.buttons);
      };
      const onPointerDown = (e: PointerEvent) => {
        if (!hoverController.isActive) return;
        const target = e.target instanceof Node ? e.target : null;
        const insideCard = target !== null && hoverCardElRef.current?.contains(target) === true;
        hoverController.handlePointerDown(insideCard);
      };
      const onPointerUp = () => {
        hoverController.handlePointerUp();
      };
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape" && hoverController.isActive) {
          hoverController.dismiss(true);
        }
      };
      const onWindowBlur = () => {
        if (hoverController.isActive) {
          hoverController.dismiss(false);
        }
      };
      const onDocumentLeave = () => {
        if (hoverController.isActive) {
          hoverController.dismiss(false);
        }
      };

      window.addEventListener("pointermove", onPointerMove, { passive: true });
      window.addEventListener("pointerdown", onPointerDown, true);
      window.addEventListener("pointerup", onPointerUp, true);
      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("blur", onWindowBlur);
      document.documentElement.addEventListener("mouseleave", onDocumentLeave);
      return () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerdown", onPointerDown, true);
        window.removeEventListener("pointerup", onPointerUp, true);
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("blur", onWindowBlur);
        document.documentElement.removeEventListener("mouseleave", onDocumentLeave);
      };
    }, [hoverController]);

    // Restore saved scroll position when switching tabs.
    useLayoutEffect(() => {
      const el = scrollRef.current;
      if (el === null) return;
      el.scrollTop = initialScrollTop;
      setScrollTop(initialScrollTop);
    }, [filePath]);

    // Measure viewport height via ResizeObserver.
    useEffect(() => {
      const el = scrollRef.current;
      if (el === null) return;
      const update = () => {
        setViewportHeight(el.clientHeight || 640);
      };
      update();
      if (typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(update);
      observer.observe(el);
      return () => {
        observer.disconnect();
      };
    }, []);

    // Track Cmd/Ctrl modifier for VS Code link underline mode.
    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.metaKey || e.ctrlKey) setCmdHeld(true);
      };
      const onKeyUp = (e: KeyboardEvent) => {
        if (!e.metaKey && !e.ctrlKey) {
          setCmdHeld(false);
          setLinkToken(null);
        }
      };
      const onBlur = () => {
        setCmdHeld(false);
        setLinkToken(null);
      };
      window.addEventListener("keydown", onKeyDown);
      window.addEventListener("keyup", onKeyUp);
      window.addEventListener("blur", onBlur);
      return () => {
        window.removeEventListener("keydown", onKeyDown);
        window.removeEventListener("keyup", onKeyUp);
        window.removeEventListener("blur", onBlur);
      };
    }, []);

    // Close context menu on outside click / Escape.
    useEffect(() => {
      if (contextMenu === null) return;
      const dismiss = () => {
        setContextMenu(null);
      };
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "Escape") setContextMenu(null);
      };
      window.addEventListener("mousedown", dismiss);
      window.addEventListener("keydown", onKey);
      return () => {
        window.removeEventListener("mousedown", dismiss);
        window.removeEventListener("keydown", onKey);
      };
    }, [contextMenu]);

    const editorRef = useRef<HTMLDivElement>(null);
    const range = comment?.range;
    const split = Math.min(range?.end ?? lines.length, lines.length);
    const [editorHeight, setEditorHeight] = useState(0);
    const layout = useMemo(
      () => commentLayout(split, range ? editorHeight : 0, CODE_ROW_HEIGHT),
      [split, range, editorHeight],
    );

    useLayoutEffect(() => {
      const editor = editorRef.current;
      const scroller = scrollRef.current;
      if (!editor || !scroller || !range) return;
      const measure = () => setEditorHeight(editor.offsetHeight);
      measure();
      // Reveal only on a new selection, never on each keystroke or scroll.
      editor.querySelector("textarea")?.focus({ preventScroll: true });
      const bounds = editor.getBoundingClientRect();
      const offset = bounds.top - scroller.getBoundingClientRect().top;
      const overflow = offset + bounds.height - scroller.clientHeight;
      if (offset < CODE_ROW_HEIGHT || overflow > 0) {
        scroller.scrollTop += Math.min(offset - CODE_ROW_HEIGHT, Math.max(0, overflow));
      }
      if (typeof ResizeObserver === "undefined") return;
      const observer = new ResizeObserver(measure);
      observer.observe(editor);
      return () => observer.disconnect();
    }, [range]);

    const scrollToLine = useCallback(
      (zeroBasedLine: number) => {
        const clamped = Math.max(0, Math.min(lines.length - 1, zeroBasedLine));
        const el = scrollRef.current;
        if (el !== null) {
          if (wordWrap) {
            const row = el.querySelector<HTMLElement>(`[data-line="${clamped}"]`);
            row?.scrollIntoView({ block: "center" });
          } else {
            const targetTop = Math.max(
              0,
              layout.lineTop(clamped) - Math.floor(el.clientHeight / 3),
            );
            el.scrollTop = targetTop;
            // The browser clamps the requested offset near the end of the file.
            setScrollTop(el.scrollTop);
            onScrollTopChange(el.scrollTop);
          }
        }
      },
      [lines.length, wordWrap, onScrollTopChange, layout],
    );

    useImperativeHandle(
      ref,
      () => ({
        openFind: () => {
          setFindOpen(true);
          requestAnimationFrame(() => {
            findInputRef.current?.focus();
            findInputRef.current?.select();
          });
        },
        scrollToLine,
        focus: () => {
          scrollRef.current?.focus();
        },
      }),
      [scrollToLine],
    );

    // Compute Find-in-File matches across all lines.
    const findMatches = useMemo<readonly FindMatch[]>(() => {
      if (!findOpen || findQuery.length === 0) return [];
      const out: FindMatch[] = [];
      const cap = 5_000;
      if (findRegex) {
        let re: RegExp;
        try {
          re = new RegExp(findQuery, findCase ? "g" : "gi");
        } catch {
          return [];
        }
        for (let i = 0; i < lines.length && out.length < cap; i += 1) {
          const line = lines[i]!;
          re.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = re.exec(line)) !== null) {
            if (m[0].length === 0) {
              re.lastIndex += 1;
              continue;
            }
            out.push({ line: i, start: m.index, end: m.index + m[0].length });
            if (out.length >= cap) break;
          }
        }
        return out;
      }
      const needle = findCase ? findQuery : findQuery.toLowerCase();
      for (let i = 0; i < lines.length && out.length < cap; i += 1) {
        const hay = findCase ? lines[i]! : lines[i]!.toLowerCase();
        let pos = 0;
        while ((pos = hay.indexOf(needle, pos)) >= 0) {
          out.push({ line: i, start: pos, end: pos + needle.length });
          pos += needle.length;
          if (out.length >= cap) break;
        }
      }
      return out;
    }, [findOpen, findQuery, findCase, findRegex, lines]);

    const safeFindIndex = findMatches.length > 0 ? Math.min(findIndex, findMatches.length - 1) : 0;

    const stepFind = useCallback(
      (delta: number) => {
        if (findMatches.length === 0) return;
        const next = (safeFindIndex + delta + findMatches.length) % findMatches.length;
        setFindIndex(next);
        scrollToLine(findMatches[next]!.line);
      },
      [findMatches, safeFindIndex, scrollToLine],
    );

    // Group overlays by line for O(1) lookup per rendered row.
    const overlaysByLine = useMemo(() => {
      const map = new Map<number, RangeOverlay[]>();
      const push = (line: number, ov: RangeOverlay) => {
        const list = map.get(line);
        if (list === undefined) map.set(line, [ov]);
        else list.push(ov);
      };

      for (const hl of docHighlights) {
        if (hl.range.start.line === hl.range.end.line) {
          push(hl.range.start.line, {
            start: hl.range.start.character,
            end: hl.range.end.character,
            className: hl.kind === "write" ? "dcb-hl-write" : "dcb-hl-read",
          });
        }
      }

      for (let i = 0; i < findMatches.length; i += 1) {
        const m = findMatches[i]!;
        push(m.line, {
          start: m.start,
          end: m.end,
          className: i === safeFindIndex ? "dcb-find-current" : "dcb-find-match",
        });
      }

      if (cmdHeld && linkToken !== null) {
        push(linkToken.line, {
          start: linkToken.start,
          end: linkToken.end,
          className: "dcb-lsp-link",
        });
      }

      return map;
    }, [docHighlights, findMatches, safeFindIndex, cmdHeld, linkToken]);

    // Virtualized window computation (nowrap mode) vs full slice (wrap mode).
    const startLine = wordWrap
      ? 0
      : Math.max(0, Math.floor(layout.codeOffset(scrollTop) / CODE_ROW_HEIGHT) - OVERSCAN_ROWS);
    const visibleCount = wordWrap
      ? lines.length
      : Math.ceil(viewportHeight / CODE_ROW_HEIGHT) + OVERSCAN_ROWS * 2;
    const endLine = Math.min(lines.length, startLine + visibleCount);

    // Request Shiki highlighting for the visible window.
    useEffect(() => {
      hlController.requestVisible(startLine, endLine);
    }, [hlController, startLine, endLine, hlVersion, shikiHighlighter]);

    // Compute gutter width from total line count digits.
    const gutterDigits = Math.max(3, String(lines.length).length);
    const gutterWidthPx = gutterDigits * 8 + 26;

    const resolveEventPosition = useCallback(
      (
        event: ReactMouseEvent<HTMLDivElement>,
      ): {
        position: LspPosition;
        token: TokenSpan | null;
        anchorRect: HoverRect | null;
      } | null => {
        const target = event.target instanceof HTMLElement ? event.target : null;
        const rowEl = target?.closest<HTMLElement>("[data-line]");
        if (rowEl === null || rowEl === undefined) return null;
        const lineNum = Number.parseInt(rowEl.dataset.line ?? "", 10);
        if (!Number.isSafeInteger(lineNum) || lineNum < 0 || lineNum >= lines.length) return null;
        const codeTextEl = rowEl.querySelector<HTMLElement>(".dcb-code-text");
        if (codeTextEl === null) return null;

        const onCodeText = target !== null && codeTextEl.contains(target);
        const lineText = lines[lineNum]!;
        if (!onCodeText) {
          return {
            position: { line: lineNum, character: 0 },
            token: null,
            anchorRect: null,
          };
        }

        const character = resolveCharacterOffset(
          codeTextEl,
          lineText,
          event.clientX,
          event.clientY,
        );
        const candidate = extractWordAt(lineText, lineNum, character);
        if (candidate === null) {
          return {
            position: { line: lineNum, character },
            token: null,
            anchorRect: null,
          };
        }

        const rowRect = rowEl.getBoundingClientRect();
        const measured = measureTokenRect(codeTextEl, candidate.start, candidate.end);
        if (measured !== null) {
          const hitX =
            event.clientX >= measured.left - 1.5 && event.clientX <= measured.right + 1.5;
          const hitY = event.clientY >= measured.top - 3 && event.clientY <= measured.bottom + 3;
          if (!hitX || !hitY) {
            return {
              position: { line: lineNum, character },
              token: null,
              anchorRect: null,
            };
          }
          return {
            position: { line: lineNum, character },
            token: candidate,
            anchorRect: {
              left: measured.left,
              right: measured.right,
              top: wordWrap ? measured.top - 2 : Math.min(measured.top, rowRect.top),
              bottom: wordWrap ? measured.bottom + 2 : Math.max(measured.bottom, rowRect.bottom),
            },
          };
        }

        // Fallback when Range layout measurement is unavailable (e.g. headless DOM).
        const textRect = codeTextEl.getBoundingClientRect();
        if (event.clientX < textRect.left) {
          return { position: { line: lineNum, character }, token: null, anchorRect: null };
        }
        return {
          position: { line: lineNum, character },
          token: candidate,
          anchorRect: {
            left: textRect.left,
            right: textRect.right,
            top: rowRect.top,
            bottom: rowRect.bottom,
          },
        };
      },
      [lines, wordWrap],
    );

    const handleMouseMove = useCallback(
      (event: ReactMouseEvent<HTMLDivElement>) => {
        const isMod = event.metaKey || event.ctrlKey;
        if (isMod !== cmdHeld) setCmdHeld(isMod);

        const resolved = resolveEventPosition(event);
        const token = resolved?.token ?? null;

        if (isMod && token !== null) {
          if (
            linkToken === null ||
            linkToken.line !== token.line ||
            linkToken.start !== token.start
          ) {
            setLinkToken(token);
          }
        } else if (linkToken !== null) {
          setLinkToken(null);
        }

        if (hoverDisabled || contextMenu !== null) {
          hoverController.dismiss(false);
          return;
        }

        const hoverTarget: HoverTarget | null =
          token !== null && resolved?.anchorRect != null
            ? {
                key: `${token.line}:${token.start}:${token.end}:${token.word}`,
                line: token.line,
                character: token.start,
                word: token.word,
                pointerX: event.clientX,
                anchorRect: resolved.anchorRect,
              }
            : null;

        hoverController.handleEditorMove(event.clientX, event.clientY, event.buttons, hoverTarget);
      },
      [cmdHeld, linkToken, hoverDisabled, contextMenu, resolveEventPosition, hoverController],
    );

    const handleMouseLeave = useCallback(
      (event: ReactMouseEvent<HTMLDivElement>) => {
        setLinkToken(null);
        hoverController.handleOutsideEditorMove(event.clientX, event.clientY, event.buttons);
      },
      [hoverController],
    );

    const handleClick = useCallback(
      (event: ReactMouseEvent<HTMLDivElement>) => {
        setContextMenu(null);
        const resolved = resolveEventPosition(event);
        if (resolved === null) return;

        const { position, token } = resolved;
        onCursorChange(position, token !== null);

        if ((event.metaKey || event.ctrlKey) && token !== null) {
          event.preventDefault();
          hoverController.dismiss(true);
          onLspNavigate("definition", { line: token.line, character: token.start }, token.word);
        }
      },
      [resolveEventPosition, onCursorChange, onLspNavigate, hoverController],
    );

    const handleContextMenu = useCallback(
      (event: ReactMouseEvent<HTMLDivElement>) => {
        const resolved = resolveEventPosition(event);
        if (resolved === null) return;
        event.preventDefault();
        hoverController.dismiss(true);
        const { position, token } = resolved;
        onCursorChange(position, token !== null);
        const vw = typeof window !== "undefined" ? window.innerWidth : 1200;
        const vh = typeof window !== "undefined" ? window.innerHeight : 800;
        setContextMenu({
          x: Math.min(event.clientX, vw - 220),
          y: Math.min(event.clientY, vh - 260),
          position: token !== null ? { line: token.line, character: token.start } : position,
          word: token?.word ?? `${relativePath}:${position.line + 1}`,
        });
      },
      [resolveEventPosition, onCursorChange, relativePath, hoverController],
    );

    const handleScroll = useCallback(() => {
      const el = scrollRef.current;
      if (el === null) return;
      const nextTop = el.scrollTop;
      setScrollTop(nextTop);
      onScrollTopChange(nextTop);
      hoverController.dismiss(false);
    }, [onScrollTopChange, hoverController]);

    const renderedRows: ReactNode[] = [];
    for (let i = startLine; i < endLine; i += 1) {
      const lineText = lines[i]!;
      const spans = hlController.getLineSpans(i);
      const overlays = overlaysByLine.get(i) ?? [];
      const isActive = cursor.line === i;
      const selected = comment?.range && i + 1 >= comment.range.start && i + 1 <= comment.range.end;

      renderedRows.push(
        <div
          key={i}
          data-line={i}
          className={`dcb-code-row${isActive ? " dcb-code-row-active" : ""}${selected ? " dcb-comment-selected" : ""}`}
          style={wordWrap ? undefined : { height: CODE_ROW_HEIGHT }}
        >
          {comment ? (
            <button
              type="button"
              className="dcb-gutter dcb-comment-line"
              style={{ width: gutterWidthPx, minWidth: gutterWidthPx }}
              title={t("comment.hint")}
              aria-label={`${t("comment.mode")} L${i + 1}`}
              aria-pressed={!!selected}
              onClick={(event) => {
                event.stopPropagation();
                comment.select(i + 1, event.shiftKey);
              }}
            >
              {i + 1}
            </button>
          ) : (
            <span
              className="dcb-gutter"
              style={{ width: gutterWidthPx, minWidth: gutterWidthPx }}
              aria-hidden="true"
            >
              {i + 1}
            </span>
          )}
          <span className="dcb-code-text">{renderLineWithOverlays(lineText, spans, overlays)}</span>
        </div>,
      );
    }

    const renderSegment = (from: number, to: number) => {
      const part = layout.segment(from, to, startLine, endLine);
      return (
        <>
          {part.before > 0 && <div style={{ height: part.before }} aria-hidden="true" />}
          {renderedRows.slice(part.start, part.start + part.count)}
          {part.after > 0 && <div style={{ height: part.after }} aria-hidden="true" />}
        </>
      );
    };

    return (
      <div className="dcb-viewport-wrap" data-code-viewport="">
        {/* Floating Find-in-File bar */}
        {findOpen && (
          <div
            className="dcb-find-bar"
            role="search"
            onMouseDown={(e) => {
              e.stopPropagation();
            }}
          >
            <input
              ref={findInputRef}
              type="text"
              className="dcb-find-input"
              value={findQuery}
              placeholder={t("editor.findPlaceholder")}
              onChange={(e) => {
                setFindQuery(e.target.value);
                setFindIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setFindOpen(false);
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  stepFind(e.shiftKey ? -1 : 1);
                }
              }}
            />
            <button
              type="button"
              className={`dcb-find-toggle${findCase ? " active" : ""}`}
              title={t("search.caseSensitive")}
              onClick={() => {
                setFindCase((v) => !v);
              }}
            >
              Aa
            </button>
            <button
              type="button"
              className={`dcb-find-toggle${findRegex ? " active" : ""}`}
              title={t("search.regex")}
              onClick={() => {
                setFindRegex((v) => !v);
              }}
            >
              .*
            </button>
            <span className="dcb-find-count">
              {findQuery.length === 0
                ? ""
                : findMatches.length === 0
                  ? t("editor.noMatches")
                  : `${safeFindIndex + 1}/${findMatches.length}`}
            </span>
            <button
              type="button"
              className="dcb-find-btn"
              title={t("editor.findPrev")}
              disabled={findMatches.length === 0}
              onClick={() => {
                stepFind(-1);
              }}
            >
              ↑
            </button>
            <button
              type="button"
              className="dcb-find-btn"
              title={t("editor.findNext")}
              disabled={findMatches.length === 0}
              onClick={() => {
                stepFind(1);
              }}
            >
              ↓
            </button>
            <button
              type="button"
              className="dcb-find-btn"
              title={t("editor.findClose")}
              onClick={() => {
                setFindOpen(false);
              }}
            >
              <CloseIcon size={12} />
            </button>
          </div>
        )}

        {/* Virtualized scroll surface */}
        <div
          ref={scrollRef}
          className={`dcb-code-scroll${wordWrap ? " dcb-wrap" : " dcb-nowrap"}${cmdHeld ? " dcb-cmd-mode" : ""}`}
          tabIndex={0}
          onScroll={handleScroll}
          onMouseMove={handleMouseMove}
          onMouseLeave={handleMouseLeave}
          onClick={handleClick}
          onContextMenu={handleContextMenu}
        >
          <div className="dcb-code-canvas">
            {renderSegment(0, split)}
            {range && (
              <div ref={editorRef} className="dcb-inline-comment">
                {comment?.editor}
              </div>
            )}
            {range && renderSegment(split, lines.length)}
          </div>
        </div>

        {/* Floating LSP Hover card */}
        {hoverState !== null && (
          <HoverCard
            key={hoverState.target.key}
            ref={hoverCardElRef}
            hover={hoverState.result}
            x={hoverState.target.pointerX}
            anchorRect={hoverState.target.anchorRect}
            defaultLang={language ?? ""}
            t={t}
            onFindReferences={() => {
              const target = hoverState.target;
              hoverController.dismiss(false);
              onLspNavigate(
                "references",
                { line: target.line, character: target.character },
                target.word,
              );
            }}
            onJumpToLocation={
              onJumpToLocation !== undefined
                ? (targetPath, targetRange) => {
                    hoverController.dismiss(false);
                    onJumpToLocation(targetPath, targetRange);
                  }
                : undefined
            }
          />
        )}

        {/* Right-click IDE context menu */}
        {contextMenu !== null &&
          (() => {
            const menuNode = (
              <div
                className="dcb-context-menu"
                style={{ left: contextMenu.x, top: contextMenu.y }}
                role="menu"
                onMouseDown={(e) => {
                  e.stopPropagation();
                }}
              >
                <button
                  type="button"
                  className="dcb-ctx-item"
                  role="menuitem"
                  onClick={() => {
                    const ctx = contextMenu;
                    setContextMenu(null);
                    onLspNavigate("definition", ctx.position, ctx.word);
                  }}
                >
                  <span>{t("context.definition")}</span>
                  <kbd className="dcb-ctx-kbd">F12</kbd>
                </button>
                <button
                  type="button"
                  className="dcb-ctx-item"
                  role="menuitem"
                  onClick={() => {
                    const ctx = contextMenu;
                    setContextMenu(null);
                    onLspNavigate("typeDefinition", ctx.position, ctx.word);
                  }}
                >
                  <span>{t("context.typeDefinition")}</span>
                </button>
                <button
                  type="button"
                  className="dcb-ctx-item"
                  role="menuitem"
                  onClick={() => {
                    const ctx = contextMenu;
                    setContextMenu(null);
                    onLspNavigate("implementation", ctx.position, ctx.word);
                  }}
                >
                  <span>{t("context.implementation")}</span>
                  <kbd className="dcb-ctx-kbd">⌘F12</kbd>
                </button>
                <button
                  type="button"
                  className="dcb-ctx-item"
                  role="menuitem"
                  onClick={() => {
                    const ctx = contextMenu;
                    setContextMenu(null);
                    onLspNavigate("declaration", ctx.position, ctx.word);
                  }}
                >
                  <span>{t("context.declaration")}</span>
                </button>
                <button
                  type="button"
                  className="dcb-ctx-item"
                  role="menuitem"
                  onClick={() => {
                    const ctx = contextMenu;
                    setContextMenu(null);
                    onLspNavigate("references", ctx.position, ctx.word);
                  }}
                >
                  <span>{t("context.references")}</span>
                  <kbd className="dcb-ctx-kbd">⇧F12</kbd>
                </button>
                <div className="dcb-ctx-sep" role="separator" />
                <button
                  type="button"
                  className="dcb-ctx-item"
                  role="menuitem"
                  onClick={() => {
                    setContextMenu(null);
                    onCopyText(filePath);
                  }}
                >
                  <span>{t("context.copyPath")}</span>
                </button>
                <button
                  type="button"
                  className="dcb-ctx-item"
                  role="menuitem"
                  onClick={() => {
                    setContextMenu(null);
                    onCopyText(relativePath);
                  }}
                >
                  <span>{t("context.copyRelPath")}</span>
                </button>
                <button
                  type="button"
                  className="dcb-ctx-item"
                  role="menuitem"
                  onClick={() => {
                    const line = contextMenu.position.line + 1;
                    setContextMenu(null);
                    onCopyText(`${relativePath}:${line}`);
                  }}
                >
                  <span>{t("context.copyLineRef")}</span>
                </button>
              </div>
            );
            return typeof document !== "undefined" && document.body !== null
              ? createPortal(menuNode, document.body)
              : menuNode;
          })()}
      </div>
    );
  }),
);
