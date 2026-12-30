/**
 * Unified VS Code-style Quick Open & Symbol Palette:
 * - `Cmd/Ctrl + P`: Quick Open file by fuzzy path
 * - Prefix `@` (or `Cmd/Ctrl + Shift + O`): Go to Symbol in current file
 * - Prefix `#` (or `Cmd/Ctrl + T`): Go to Symbol in workspace
 * - Prefix `:` (or `Cmd/Ctrl + G`): Go to Line number
 */

import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  fuzzyScore,
  type BrowserDocumentSymbol,
  type BrowserFileSearchMatch,
  type BrowserWorkspaceSymbol,
  type LspRange,
} from "../shared.ts";
import { fetchFileSearch, postLspAction } from "./api.ts";
import { BrowserFileIcon, SymbolKindBadge } from "./icons.tsx";
import { movePickerSelection, visiblePickerItems } from "./keyboard.ts";
import type { CodeBrowserTranslate } from "./locales.ts";
import type { QuickPickerMode } from "./state.ts";

export interface QuickPickerProps {
  readonly mode: QuickPickerMode | null;
  readonly root: string | null;
  readonly activeFilePath: string | null;
  readonly activeLineCount: number;
  readonly documentSymbols: readonly BrowserDocumentSymbol[];
  readonly t: CodeBrowserTranslate;
  readonly onClose: () => void;
  readonly onOpenFile: (path: string) => void;
  readonly onJumpToLocation: (path: string, range: LspRange) => void;
  readonly onGoToLine: (zeroBasedLine: number) => void;
}

interface FlatDocSymbol {
  readonly symbol: BrowserDocumentSymbol;
  readonly container?: string;
}

function flattenDocSymbols(
  items: readonly BrowserDocumentSymbol[],
  container?: string,
): FlatDocSymbol[] {
  const out: FlatDocSymbol[] = [];
  for (const sym of items) {
    out.push({ symbol: sym, ...(container !== undefined ? { container } : {}) });
    if (sym.children.length > 0) {
      out.push(...flattenDocSymbols(sym.children, sym.name));
    }
  }
  return out;
}

function initialPrefixForMode(mode: QuickPickerMode): string {
  switch (mode) {
    case "doc-symbols":
      return "@";
    case "ws-symbols":
      return "#";
    case "goto-line":
      return ":";
    default:
      return "";
  }
}

export const QuickPicker = memo(function QuickPicker({
  mode,
  root,
  activeFilePath,
  activeLineCount,
  documentSymbols,
  t,
  onClose,
  onOpenFile,
  onJumpToLocation,
  onGoToLine,
}: QuickPickerProps): ReactNode {
  const [input, setInput] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [fileMatches, setFileMatches] = useState<readonly BrowserFileSearchMatch[]>([]);
  const [wsMatches, setWsMatches] = useState<readonly BrowserWorkspaceSymbol[]>([]);
  const [loading, setLoading] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (mode === null) return;
    const prefix = initialPrefixForMode(mode);
    setInput(prefix);
    setSelectedIndex(0);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el !== null) {
        el.focus();
        el.setSelectionRange(prefix.length, prefix.length);
      }
    });
  }, [mode]);

  // Derive effective mode from leading prefix so user can type `@`, `#`, `:` seamlessly.
  const effective = useMemo<{ mode: QuickPickerMode; query: string }>(() => {
    if (input.startsWith("@")) return { mode: "doc-symbols", query: input.slice(1).trim() };
    if (input.startsWith("#")) return { mode: "ws-symbols", query: input.slice(1).trim() };
    if (input.startsWith(":")) return { mode: "goto-line", query: input.slice(1).trim() };
    return { mode: "files", query: input.trim() };
  }, [input]);

  // Fetch file matches when in `files` mode.
  useEffect(() => {
    if (mode === null || root === null || effective.mode !== "files") return;
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      void fetchFileSearch(root, effective.query, {
        includeHidden: true,
        signal: controller.signal,
      })
        .then((res) => {
          if (controller.signal.aborted) return;
          setFileMatches(visiblePickerItems("files", res.matches));
          setSelectedIndex(0);
          setLoading(false);
        })
        .catch(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 80);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [mode, root, effective.mode, effective.query]);

  // Fetch workspace symbols when in `ws-symbols` mode.
  useEffect(() => {
    if (mode === null || root === null || effective.mode !== "ws-symbols") return;
    const controller = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      void postLspAction(
        { action: "workspaceSymbols", root, query: effective.query },
        controller.signal,
      )
        .then((res) => {
          if (controller.signal.aborted) return;
          if (res.action === "workspaceSymbols") {
            setWsMatches(visiblePickerItems("ws-symbols", res.symbols));
            setSelectedIndex(0);
          }
          setLoading(false);
        })
        .catch(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 140);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [mode, root, effective.mode, effective.query]);

  const filteredDocSymbols = useMemo(() => {
    if (effective.mode !== "doc-symbols") return [];
    const flat = flattenDocSymbols(documentSymbols);
    if (effective.query.length === 0) return visiblePickerItems("doc-symbols", flat);
    const matches = flat
      .map((item) => ({ item, score: fuzzyScore(effective.query, item.symbol.name) }))
      .filter((entry) => entry.score >= 0)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.item);
    return visiblePickerItems("doc-symbols", matches);
  }, [effective.mode, effective.query, documentSymbols]);

  const parsedLineNumber = useMemo(() => {
    if (effective.mode !== "goto-line") return null;
    const n = Number.parseInt(effective.query, 10);
    if (!Number.isSafeInteger(n) || n < 1) return null;
    return Math.min(Math.max(1, n), Math.max(1, activeLineCount));
  }, [effective.mode, effective.query, activeLineCount]);

  if (mode === null) return null;

  const itemCount =
    effective.mode === "files"
      ? fileMatches.length
      : effective.mode === "doc-symbols"
        ? filteredDocSymbols.length
        : effective.mode === "ws-symbols"
          ? wsMatches.length
          : parsedLineNumber !== null
            ? 1
            : 0;

  const safeSelected = itemCount > 0 ? Math.min(selectedIndex, itemCount - 1) : 0;

  const commitSelection = (index: number) => {
    if (effective.mode === "goto-line") {
      if (parsedLineNumber !== null) {
        onGoToLine(parsedLineNumber - 1);
        onClose();
      }
      return;
    }
    if (effective.mode === "files") {
      const hit = fileMatches[index];
      if (hit !== undefined) {
        onOpenFile(hit.path);
        onClose();
      }
      return;
    }
    if (effective.mode === "doc-symbols") {
      const hit = filteredDocSymbols[index];
      if (hit !== undefined && activeFilePath !== null) {
        onJumpToLocation(activeFilePath, hit.symbol.selectionRange);
        onClose();
      }
      return;
    }
    if (effective.mode === "ws-symbols") {
      const hit = wsMatches[index];
      if (hit !== undefined) {
        onJumpToLocation(hit.path, hit.range);
        onClose();
      }
    }
  };

  const placeholder =
    effective.mode === "doc-symbols"
      ? t("picker.docSymbolsPlaceholder")
      : effective.mode === "ws-symbols"
        ? t("picker.wsSymbolsPlaceholder")
        : effective.mode === "goto-line"
          ? t("picker.gotoLinePlaceholder")
          : t("picker.filesPlaceholder");

  const pickerNode = (
    <div className="dcb-picker-backdrop" onMouseDown={onClose}>
      <div
        className="dcb-picker-dialog"
        role="dialog"
        aria-modal="true"
        onMouseDown={(e) => {
          e.stopPropagation();
        }}
      >
        <div className="dcb-picker-input-row">
          <input
            ref={inputRef}
            type="text"
            className="dcb-picker-input"
            value={input}
            placeholder={placeholder}
            onChange={(e) => {
              setInput(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIndex(
                  movePickerSelection(safeSelected, itemCount, e.key === "ArrowDown" ? 1 : -1),
                );
              } else if (e.key === "Enter") {
                e.preventDefault();
                commitSelection(safeSelected);
              }
            }}
          />
        </div>

        <div className="dcb-picker-list" role="listbox">
          {effective.mode === "goto-line" && (
            <button
              type="button"
              className="dcb-picker-item active"
              disabled={parsedLineNumber === null}
              onClick={() => {
                commitSelection(0);
              }}
            >
              <span>
                {parsedLineNumber !== null
                  ? `${t("status.goToLine")} ${parsedLineNumber} / ${activeLineCount}`
                  : `${t("picker.gotoLinePlaceholder")} (1–${activeLineCount})`}
              </span>
            </button>
          )}

          {effective.mode === "files" &&
            (loading && fileMatches.length === 0 ? (
              <div className="dcb-picker-empty">{t("tree.loading")}</div>
            ) : fileMatches.length === 0 ? (
              <div className="dcb-picker-empty">{t("picker.noResults")}</div>
            ) : (
              fileMatches.map((match, idx) => (
                <button
                  key={match.path}
                  type="button"
                  role="option"
                  aria-selected={idx === safeSelected}
                  className={`dcb-picker-item${idx === safeSelected ? " active" : ""}`}
                  onMouseEnter={() => {
                    setSelectedIndex(idx);
                  }}
                  onClick={() => {
                    commitSelection(idx);
                  }}
                >
                  <BrowserFileIcon path={match.path} size={15} />
                  <span className="dcb-picker-primary">{match.name}</span>
                  <span className="dcb-picker-secondary">{match.relativePath}</span>
                </button>
              ))
            ))}

          {effective.mode === "doc-symbols" &&
            (filteredDocSymbols.length === 0 ? (
              <div className="dcb-picker-empty">{t("outline.empty")}</div>
            ) : (
              filteredDocSymbols.map((entry, idx) => (
                <button
                  key={`${entry.symbol.name}:${entry.symbol.selectionRange.start.line}:${idx}`}
                  type="button"
                  role="option"
                  aria-selected={idx === safeSelected}
                  className={`dcb-picker-item${idx === safeSelected ? " active" : ""}`}
                  onMouseEnter={() => {
                    setSelectedIndex(idx);
                  }}
                  onClick={() => {
                    commitSelection(idx);
                  }}
                >
                  <SymbolKindBadge kind={entry.symbol.kind} />
                  <span className="dcb-picker-primary">{entry.symbol.name}</span>
                  {entry.container !== undefined && (
                    <span className="dcb-picker-secondary">{entry.container}</span>
                  )}
                  <span className="dcb-picker-lineno">
                    :{entry.symbol.selectionRange.start.line + 1}
                  </span>
                </button>
              ))
            ))}

          {effective.mode === "ws-symbols" &&
            (loading && wsMatches.length === 0 ? (
              <div className="dcb-picker-empty">{t("symbols.searching")}</div>
            ) : wsMatches.length === 0 ? (
              <div className="dcb-picker-empty">{t("symbols.noResults")}</div>
            ) : (
              wsMatches.map((sym, idx) => (
                <button
                  key={`${sym.path}:${sym.name}:${sym.range.start.line}:${idx}`}
                  type="button"
                  role="option"
                  aria-selected={idx === safeSelected}
                  className={`dcb-picker-item${idx === safeSelected ? " active" : ""}`}
                  onMouseEnter={() => {
                    setSelectedIndex(idx);
                  }}
                  onClick={() => {
                    commitSelection(idx);
                  }}
                >
                  <SymbolKindBadge kind={sym.kind} />
                  <span className="dcb-picker-primary">{sym.name}</span>
                  {sym.containerName !== undefined && (
                    <span className="dcb-picker-container">{sym.containerName}</span>
                  )}
                  <span className="dcb-picker-secondary">
                    {sym.relativePath}:{sym.range.start.line + 1}
                  </span>
                </button>
              ))
            ))}
        </div>
      </div>
    </div>
  );

  return typeof document !== "undefined" && document.body !== null
    ? createPortal(pickerNode, document.body)
    : pickerNode;
});
