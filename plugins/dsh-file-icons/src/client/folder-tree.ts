/**
 * Non-invasive semantic folder icon presenter for DSH's workspace `FileTree`.
 *
 * `FileTree` (`@deepseek-ai/dsh-client-ui-sidebar-files`) renders every directory
 * row as:
 *   `<li data-files-entry="directory" data-files-path="...">`
 *     `<div><button aria-expanded="true|false"><svg /><span>name</span></button></div>`
 *
 * Rather than mutating React-owned child nodes, we inject a reversible stylesheet
 * that hides the monochrome `<svg>` and paints a `16px` `::before` pseudo-element
 * driven by `--dsh-lobe-folder-icon`. A narrow `MutationObserver` keeps each row's
 * CSS custom property synced with its semantic `@lobehub/assets-fileicon` folder
 * URL (both closed and `-open` variants, plus light-theme variants).
 */

import { DEFAULT_FOLDER_ICON, DEFAULT_FOLDER_OPEN_ICON } from "./lobe-map.ts";
import type { FileIconRegistry } from "./registry.ts";

const STYLE_ATTR = "data-dsh-file-icons-folders";
const FOLDER_VAR = "--dsh-lobe-folder-icon";
const DIRECTORY_SELECTOR = 'li[data-files-entry="directory"]';

function cssUrl(url: string): string {
  return `url("${url.replace(/["\\]/g, "\\$&")}")`;
}

function buildFolderStylesheet(closedFallbackUrl: string, openFallbackUrl: string): string {
  return [
    `${DIRECTORY_SELECTOR} > div > button[aria-expanded] > svg { display: none !important; }`,
    `${DIRECTORY_SELECTOR} > div > button[aria-expanded]::before {`,
    '  content: "";',
    "  display: block;",
    "  flex: 0 0 auto;",
    "  width: 16px;",
    "  height: 16px;",
    `  background-image: var(${FOLDER_VAR}, ${cssUrl(closedFallbackUrl)});`,
    "  background-size: contain;",
    "  background-repeat: no-repeat;",
    "  background-position: center;",
    "}",
    `${DIRECTORY_SELECTOR} > div > button[aria-expanded="true"]::before {`,
    `  background-image: var(${FOLDER_VAR}, ${cssUrl(openFallbackUrl)});`,
    "}",
  ].join("\n");
}

function syncDirectoryRow(row: HTMLElement, registry: FileIconRegistry): void {
  const path = row.getAttribute("data-files-path") ?? "";
  const button = row.querySelector<HTMLElement>(":scope > div > button[aria-expanded]");
  const expanded = button?.getAttribute("aria-expanded") === "true";
  const url = registry.resolveFolderUrl(path, expanded);
  const value = cssUrl(url);
  if (row.style.getPropertyValue(FOLDER_VAR) !== value) {
    row.style.setProperty(FOLDER_VAR, value);
  }
}

function clearDirectoryRows(doc: Document): void {
  for (const row of doc.querySelectorAll<HTMLElement>(DIRECTORY_SELECTOR)) {
    row.style.removeProperty(FOLDER_VAR);
  }
}

export function installFolderTreeIcons(
  registry: FileIconRegistry,
  doc: Document | undefined = typeof document !== "undefined" ? document : undefined,
): () => void {
  if (doc === undefined || doc.head === null || doc.body === null) {
    return () => {};
  }

  let styleEl: HTMLStyleElement | undefined;
  let observer: MutationObserver | undefined;

  const syncAll = () => {
    if (!registry.isFolderIconsEnabled()) {
      teardownActive();
      return;
    }
    const closedFallback = registry.resolveAssetUrl(DEFAULT_FOLDER_ICON);
    const openFallback = registry.resolveAssetUrl(DEFAULT_FOLDER_OPEN_ICON);
    if (styleEl === undefined) {
      styleEl = doc.createElement("style");
      styleEl.setAttribute(STYLE_ATTR, "1");
      doc.head.appendChild(styleEl);
    }
    const cssText = buildFolderStylesheet(closedFallback, openFallback);
    if (styleEl.textContent !== cssText) {
      styleEl.textContent = cssText;
    }
    for (const row of doc.querySelectorAll<HTMLElement>(DIRECTORY_SELECTOR)) {
      syncDirectoryRow(row, registry);
    }
    if (observer === undefined && typeof MutationObserver !== "undefined") {
      observer = new MutationObserver((records) => {
        if (!registry.isFolderIconsEnabled()) return;
        for (const record of records) {
          if (record.type === "attributes") {
            const target = record.target;
            if (!(target instanceof HTMLElement)) continue;
            if (target.matches(DIRECTORY_SELECTOR)) {
              syncDirectoryRow(target, registry);
            } else if (record.attributeName === "aria-expanded") {
              const row = target.closest<HTMLElement>(DIRECTORY_SELECTOR);
              if (row !== null) syncDirectoryRow(row, registry);
            }
          } else if (record.type === "childList") {
            for (const node of record.addedNodes) {
              if (!(node instanceof HTMLElement)) continue;
              if (node.matches(DIRECTORY_SELECTOR)) {
                syncDirectoryRow(node, registry);
              }
              for (const child of node.querySelectorAll<HTMLElement>(DIRECTORY_SELECTOR)) {
                syncDirectoryRow(child, registry);
              }
            }
          }
        }
      });
      observer.observe(doc.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["aria-expanded", "data-files-path"],
      });
    }
  };

  const teardownActive = () => {
    observer?.disconnect();
    observer = undefined;
    styleEl?.remove();
    styleEl = undefined;
    clearDirectoryRows(doc);
  };

  syncAll();
  const unsubscribe = registry.subscribe(syncAll);

  let disposed = false;
  return () => {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    teardownActive();
  };
}
