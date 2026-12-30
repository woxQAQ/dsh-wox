/**
 * Collapsible VS Code-style bottom panel drawer displaying:
 * - References (file-grouped location list with line snippets)
 * - Workspace Symbols (symbol index results)
 * - Language Servers (status, open docs, stderr diagnostics, Restart actions)
 */

import { memo, useMemo, type ReactNode } from "react";
import {
  basenameOfPath,
  type BrowserLocation,
  type LspRange,
  type LspServerStatusInfo,
} from "../shared.ts";
import { BrowserFileIcon, CloseIcon, RefreshIcon } from "./icons.tsx";
import type { CodeBrowserTranslate } from "./locales.ts";
import type { DrawerTab } from "./state.ts";

export interface BottomDrawerProps {
  readonly open: boolean;
  readonly activeTab: DrawerTab;
  readonly referencesQueryLabel: string;
  readonly references: readonly BrowserLocation[];
  readonly referencesLoading: boolean;
  readonly lspServers: readonly LspServerStatusInfo[];
  readonly lspStatusLoading: boolean;
  readonly t: CodeBrowserTranslate;
  readonly onSelectTab: (tab: DrawerTab) => void;
  readonly onClose: () => void;
  readonly onJumpToLocation: (path: string, range: LspRange) => void;
  readonly onRefreshLsp: () => void;
  readonly onRestartLsp: (serverId?: string) => void;
}

function statusLabelFor(state: LspServerStatusInfo["state"], t: CodeBrowserTranslate): string {
  switch (state) {
    case "ready":
      return t("drawer.lspReady");
    case "starting":
      return t("drawer.lspStarting");
    case "error":
      return t("drawer.lspError");
    case "available":
      return t("drawer.lspAvailable");
    case "unavailable":
      return t("drawer.lspUnavailable");
  }
}

export const BottomDrawer = memo(function BottomDrawer({
  open,
  activeTab,
  referencesQueryLabel,
  references,
  referencesLoading,
  lspServers,
  lspStatusLoading,
  t,
  onSelectTab,
  onClose,
  onJumpToLocation,
  onRefreshLsp,
  onRestartLsp,
}: BottomDrawerProps): ReactNode {
  const groupedReferences = useMemo(() => {
    const groups = new Map<
      string,
      { path: string; relativePath: string; external: boolean; items: BrowserLocation[] }
    >();
    for (const loc of references) {
      let group = groups.get(loc.path);
      if (group === undefined) {
        group = {
          path: loc.path,
          relativePath: loc.relativePath,
          external: loc.external,
          items: [],
        };
        groups.set(loc.path, group);
      }
      group.items.push(loc);
    }
    return [...groups.values()];
  }, [references]);

  if (!open) return null;

  return (
    <section className="dcb-drawer" aria-label="IDE Panel">
      <header className="dcb-drawer-header">
        <div className="dcb-drawer-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "references"}
            className={`dcb-drawer-tab${activeTab === "references" ? " active" : ""}`}
            onClick={() => {
              onSelectTab("references");
            }}
          >
            <span>{t("drawer.references")}</span>
            {references.length > 0 && <span className="dcb-badge-count">{references.length}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "lsp"}
            className={`dcb-drawer-tab${activeTab === "lsp" ? " active" : ""}`}
            onClick={() => {
              onSelectTab("lsp");
            }}
          >
            <span>{t("drawer.lsp")}</span>
            <span className="dcb-badge-count">
              {lspServers.filter((s) => s.state === "ready").length}/
              {lspServers.filter((s) => s.available).length}
            </span>
          </button>
        </div>

        <div className="dcb-drawer-actions">
          {activeTab === "references" && referencesQueryLabel.length > 0 && (
            <span className="dcb-drawer-subtitle">{referencesQueryLabel}</span>
          )}
          {activeTab === "lsp" && (
            <>
              <button
                type="button"
                className="dcb-mini-btn"
                title={t("tree.refresh")}
                onClick={onRefreshLsp}
              >
                <RefreshIcon size={13} />
              </button>
              <button
                type="button"
                className="dcb-text-btn"
                onClick={() => {
                  onRestartLsp(undefined);
                }}
              >
                {t("drawer.lspRestartAll")}
              </button>
            </>
          )}
          <button
            type="button"
            className="dcb-mini-btn"
            title={t("drawer.close")}
            aria-label={t("drawer.close")}
            onClick={onClose}
          >
            <CloseIcon size={13} />
          </button>
        </div>
      </header>

      <div className="dcb-drawer-body">
        {activeTab === "references" &&
          (referencesLoading ? (
            <div className="dcb-drawer-empty">{t("tree.loading")}</div>
          ) : groupedReferences.length === 0 ? (
            <div className="dcb-drawer-empty">{t("drawer.noReferences")}</div>
          ) : (
            <div className="dcb-ref-list">
              {groupedReferences.map((group) => (
                <div key={group.path} className="dcb-ref-group">
                  <div className="dcb-ref-file-header">
                    <BrowserFileIcon path={group.path} size={14} />
                    <span className="dcb-ref-file-name">{basenameOfPath(group.path)}</span>
                    <span className="dcb-ref-file-path">{group.relativePath}</span>
                    {group.external && <span className="dcb-pill-ext">{t("tabs.external")}</span>}
                    <span className="dcb-badge-count">{group.items.length}</span>
                  </div>
                  {group.items.map((loc, idx) => (
                    <button
                      key={`${loc.range.start.line}:${loc.range.start.character}:${idx}`}
                      type="button"
                      className="dcb-ref-row"
                      onClick={() => {
                        onJumpToLocation(loc.path, loc.range);
                      }}
                    >
                      <span className="dcb-ref-lineno">
                        {loc.range.start.line + 1}:{loc.range.start.character + 1}
                      </span>
                      <span className="dcb-ref-preview">{loc.preview ?? loc.relativePath}</span>
                    </button>
                  ))}
                </div>
              ))}
            </div>
          ))}

        {activeTab === "lsp" &&
          (lspStatusLoading && lspServers.length === 0 ? (
            <div className="dcb-drawer-empty">{t("tree.loading")}</div>
          ) : (
            <div className="dcb-lsp-list">
              {lspServers.map((srv) => (
                <div key={srv.id} className="dcb-lsp-row">
                  <span className={`dcb-lsp-dot dcb-lsp-dot-${srv.state}`} />
                  <div className="dcb-lsp-main">
                    <div className="dcb-lsp-title-row">
                      <span className="dcb-lsp-label">{srv.label}</span>
                      <code className="dcb-lsp-cmd">{srv.command}</code>
                      <span className={`dcb-lsp-state dcb-lsp-state-${srv.state}`}>
                        {statusLabelFor(srv.state, t)}
                      </span>
                      {srv.openDocuments > 0 && (
                        <span className="dcb-lsp-meta">
                          {srv.openDocuments} {t("drawer.lspDocs")}
                        </span>
                      )}
                    </div>
                    <div className="dcb-lsp-exts">{srv.extensions.join("  ")}</div>
                    {srv.lastError !== undefined && (
                      <div className="dcb-lsp-error">{srv.lastError}</div>
                    )}
                    {srv.stderrTail !== undefined && srv.state === "error" && (
                      <pre className="dcb-lsp-stderr">{srv.stderrTail}</pre>
                    )}
                  </div>
                  {srv.state === "ready" || srv.state === "error" || srv.state === "starting" ? (
                    <button
                      type="button"
                      className="dcb-text-btn"
                      onClick={() => {
                        onRestartLsp(srv.id);
                      }}
                    >
                      {t("drawer.lspRestart")}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          ))}
      </div>
    </section>
  );
});
