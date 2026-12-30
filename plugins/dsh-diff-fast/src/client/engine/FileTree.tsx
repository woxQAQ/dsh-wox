/**
 * Collapsible, filterable directory-organized file tree for multi-file diffs.
 */

import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  FileTypeIcon,
  IconChevronDownOutlineRegular,
  IconFolderCloseRegular,
  IconFolderOpenOutlineRegular,
} from "@deepseek-ai/dsh-client-ui-primitives/client";
import type { DiffTranslate } from "./VirtualDiffView.tsx";
import {
  collectViewedTreePaths,
  filterFileTree,
  type FileTreeEntry,
  type FileTreeNode,
} from "./file-tree.ts";

export interface FileTreeProps<T extends FileTreeEntry> {
  /** Pre-built compacted directory-first tree. */
  readonly tree: readonly FileTreeNode<T>[];
  /** Currently active (scrolled-to) file path. */
  readonly activeFilePath: string | undefined;
  /** Set of file paths marked as viewed. */
  readonly viewedPaths: ReadonlySet<string>;
  /** Filter text. */
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  /** Jump the diff viewport to a file. */
  readonly onSelectFile: (path: string) => void;
  readonly t: DiffTranslate;
}

function revealRow(container: HTMLElement, row: HTMLElement): void {
  const top = container.getBoundingClientRect().top + container.clientTop;
  const bottom = top + container.clientHeight;
  const box = row.getBoundingClientRect();
  if (box.top >= top && box.bottom <= bottom) return;
  container.scrollTop += box.top < top ? box.top - top : box.bottom - bottom;
}

export function FileTree<T extends FileTreeEntry>({
  tree,
  activeFilePath,
  viewedPaths,
  query,
  onQueryChange,
  onSelectFile,
  t,
}: FileTreeProps<T>): ReactNode {
  const [collapsedDirs, setCollapsedDirs] = useState<ReadonlySet<string>>(() => new Set());
  const listRef = useRef<HTMLDivElement>(null);
  const prevQueryRef = useRef(query);

  const filtered = useMemo(() => filterFileTree(tree, query), [tree, query]);
  const donePaths = useMemo(() => collectViewedTreePaths(tree, viewedPaths), [tree, viewedPaths]);
  const filtering = query.trim() !== "";

  const toggleDir = useCallback((dirPath: string) => {
    setCollapsedDirs((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  }, []);

  // Reset scroll to top when filter query changes.
  useLayoutEffect(() => {
    if (prevQueryRef.current === query) return;
    prevQueryRef.current = query;
    if (listRef.current !== null) listRef.current.scrollTop = 0;
  }, [query]);

  // Keep the active file visible inside the tree container without scrolling outer panes.
  useLayoutEffect(() => {
    const container = listRef.current;
    if (container === null || activeFilePath === undefined) return;
    const activeRow = container.querySelector<HTMLElement>("[data-active]");
    if (activeRow !== null) revealRow(container, activeRow);
  }, [activeFilePath]);

  const handleDirKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>, dirPath: string, expanded: boolean) => {
      if (event.key === "ArrowLeft" && expanded) {
        event.preventDefault();
        toggleDir(dirPath);
      } else if (event.key === "ArrowRight" && !expanded) {
        event.preventDefault();
        toggleDir(dirPath);
      }
    },
    [toggleDir],
  );

  const renderNodes = (nodes: readonly FileTreeNode<T>[], depth: number): ReactNode =>
    nodes.map((node) => {
      const indentStyle = { paddingInlineStart: `${8 + depth * 14}px` };
      const isViewed = donePaths.has(node.path);

      if (node.kind === "directory") {
        const expanded = filtering || !collapsedDirs.has(node.path);
        return (
          <div key={`dir:${node.path}`} className="dsh-diff-tree-branch" data-tree-dir={node.path}>
            <button
              type="button"
              className="dsh-diff-tree-row dsh-diff-tree-dir-row"
              style={indentStyle}
              aria-expanded={expanded}
              data-viewed={isViewed ? "" : undefined}
              title={node.path}
              onClick={() => {
                toggleDir(node.path);
              }}
              onKeyDown={(e) => {
                handleDirKeyDown(e, node.path, expanded);
              }}
            >
              <span className="dsh-diff-tree-chevron" aria-hidden="true">
                <IconChevronDownOutlineRegular
                  size={12}
                  className={expanded ? undefined : "dsh-diff-chevron-collapsed"}
                />
              </span>
              <span className="dsh-diff-tree-folder" aria-hidden="true">
                {expanded ? (
                  <IconFolderOpenOutlineRegular size={14} />
                ) : (
                  <IconFolderCloseRegular size={14} />
                )}
              </span>
              <span className="dsh-diff-tree-name">{node.name}</span>
            </button>
            {expanded && renderNodes(node.children, depth + 1)}
          </div>
        );
      }

      const file = node.file;
      const isActive = activeFilePath === file.path;
      const tooltip =
        file.previousPath !== null ? `${file.previousPath} → ${file.path}` : file.path;

      return (
        <button
          key={`file:${file.path}`}
          type="button"
          className="dsh-diff-tree-row dsh-diff-tree-file-row"
          style={indentStyle}
          data-active={isActive ? "" : undefined}
          data-viewed={isViewed ? "" : undefined}
          data-tree-file={file.path}
          aria-current={isActive ? "true" : undefined}
          title={tooltip}
          onClick={() => {
            onSelectFile(file.path);
          }}
        >
          <span className="dsh-diff-tree-chevron" aria-hidden="true" />
          <FileTypeIcon path={file.path} size={14} />
          <span className="dsh-diff-tree-name">{node.name}</span>
          {!file.binary && (
            <span className="dsh-diff-counts">
              <span className="dsh-diff-added">+{file.additions}</span>
              <span className="dsh-diff-deleted">−{file.deletions}</span>
            </span>
          )}
        </button>
      );
    });

  return (
    <aside className="dsh-diff-tree" aria-label={t("toolbar.toggleTree")} data-diff-fast-tree="">
      <div className="dsh-diff-tree-filter">
        <input
          type="text"
          className="dsh-diff-tree-input"
          value={query}
          placeholder={t("file.filterPlaceholder")}
          onChange={(e) => {
            onQueryChange(e.target.value);
          }}
          onKeyDown={(e) => {
            if (["Home", "End", "ArrowLeft", "ArrowRight"].includes(e.key)) e.stopPropagation();
          }}
        />
      </div>
      <div ref={listRef} className="dsh-diff-tree-list">
        {filtered.length === 0 ? (
          <div className="dsh-diff-tree-empty">{t("file.noMatchingFiles")}</div>
        ) : (
          renderNodes(filtered, 0)
        )}
      </div>
    </aside>
  );
}
