/**
 * High-performance drop-in replacement for `@deepseek-ai/dsh-experimental-client-ui-forge`
 * `forge-changes` right-sidebar tab, mounted at `priority: -10` when `remote.forgePanel`
 * is available.
 *
 * Thin Session-bound adapter over `ForgeChangesView`.
 */

import { useMemo, type ReactNode } from "react";
import type { PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import type { DiffFastConfig } from "../../types.ts";
import { fileAddressFor, resolveWorkspacePath, selectSessionDirectory } from "../paths.ts";
import type { DiffTranslate, LineRangeSelection } from "../engine/VirtualDiffView.tsx";
import { ForgeChangesView, type ForgeChangesTransport } from "./ForgeChangesView.tsx";
import {
  FORGE_CHANGES_TAB_KEY,
  formatQuoteMarkdown,
  parseForgeChangesAddress,
  type ForgeChangesSource,
  type ForgePanelRemote,
} from "./protocol.ts";

export {
  FORGE_CHANGES_TAB_KEY,
  formatQuoteMarkdown,
  parseForgeChangesAddress,
  type ForgePanelRemote,
};

function viewedStorageKey(sessionId: SessionId, source: ForgeChangesSource): string {
  return source.kind === "local"
    ? `dsh.diff-fast.viewed.v1.local.${sessionId}`
    : `dsh.diff-fast.viewed.v1.change.${source.url}`;
}

export interface ForgeChangesTabDeps {
  readonly remote: ForgePanelRemote;
  readonly quoteToSessionInput: (
    sessionId: SessionId,
    sel: LineRangeSelection,
    body: string,
  ) => boolean;
  readonly getConfig: () => DiffFastConfig;
  readonly subscribeConfig: (listener: () => void) => () => void;
  readonly translate: DiffTranslate;
}

export function createForgeChangesTab(deps: ForgeChangesTabDeps) {
  return function ForgeChangesTab({
    useTabInfo,
    sessionId,
    useSessions,
  }: PropsRuntime<"sidebar.right.pane.tab">): ReactNode {
    const { tab } = useTabInfo();
    const target = useMemo(() => parseForgeChangesAddress(tab.contentId), [tab.contentId]);
    const cwd = useSessions((sessions) => selectSessionDirectory(sessions, sessionId));

    const transport = useMemo<ForgeChangesTransport>(
      () => ({
        localDiff: (scope, signal) => deps.remote.localDiff(sessionId, scope, signal),
        localWrite: (write) => deps.remote.localWrite(sessionId, write),
        diffBases: (head, query, signal) => deps.remote.diffBases(sessionId, head, query, signal),
        localText: (scope, path) => deps.remote.localText(sessionId, scope, path),
        localCommits: (head, base, signal) =>
          deps.remote.localCommits(sessionId, head, base, signal),
        openLocalFile: (path, worktree) => {
          const baseRoot = worktree !== null ? worktree : cwd;
          tab.actions.openResource(
            fileAddressFor(sessionId, baseRoot, resolveWorkspacePath(baseRoot, path)),
          );
        },
        changeRequestDiff: (url, commits, signal) =>
          deps.remote.changeRequestDiff(sessionId, url, commits, signal),
        changeRequestCommits: (url, signal) =>
          deps.remote.changeRequestCommits(sessionId, url, signal),
        changeRequestText: (url, commit, path) =>
          deps.remote.changeRequestText(sessionId, url, commit, path),
        changeRequestViewed: (url, headSha, fresh, signal) =>
          deps.remote.changeRequestViewed(sessionId, url, headSha, fresh, signal),
        setFileViewed: (url, request) => deps.remote.setFileViewed(sessionId, url, request),
        submitReview: (url, request) => deps.remote.submitReview(sessionId, url, request),
        quoteComment: ({ selection, body }) => deps.quoteToSessionInput(sessionId, selection, body),
        openLink: (url) => {
          window.open(url, "_blank", "noopener,noreferrer");
        },
      }),
      [sessionId, cwd, tab.actions],
    );

    if (target === undefined) {
      return (
        <div className="dsh-diff-root">
          <div className="dsh-diff-status">{deps.translate("status.missing")}</div>
        </div>
      );
    }

    const rawParams = tab.navigation.params as { readonly path?: unknown } | undefined;
    const navPath = typeof rawParams?.path === "string" ? rawParams.path : undefined;

    return (
      <ForgeChangesView
        source={target.source}
        transport={transport}
        storageKey={viewedStorageKey(sessionId, target.source)}
        dataVariant="forge"
        visible={tab.visible}
        navPath={navPath}
        navRevision={tab.navigation.revision}
        getConfig={deps.getConfig}
        subscribeConfig={deps.subscribeConfig}
        translate={deps.translate}
      />
    );
  };
}
