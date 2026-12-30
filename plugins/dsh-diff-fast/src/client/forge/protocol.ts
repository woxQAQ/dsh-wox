/**
 * Pure Forge changes protocol types, address parser, and quote formatter.
 * Kept React-free so protocol logic stays decoupled from UI rendering.
 */

import type { SessionId } from "@deepseek-ai/dsh-session/types";
import type { RemoteResult } from "@deepseek-ai/dsh-typert-protocol";
import type { DiffHunkInput } from "../engine/diff-model.ts";

export const FORGE_CHANGES_TAB_KEY = "@deepseek-ai/dsh-experimental-client-ui-forge/changes";
const FORGE_ADDRESS_PREFIX = "dsh-resource://forge-changes/";

export type ForgeScopeKind = "branch" | "uncommitted" | "unstaged" | "staged";
export type ForgeFileLayer = "interface" | "implementation" | "test";
export type ForgeLayerFilter = "all" | ForgeFileLayer;

export interface ForgeCommit {
  readonly sha: string;
  readonly parent: string | null;
  readonly title: string;
  readonly author: string;
  readonly authoredAt: string;
}

export interface ForgeCommitRange {
  readonly from: string;
  readonly to: string;
}

export type ForgeLocalScope =
  | {
      readonly kind: "branch";
      readonly base: string | null;
      readonly commits: ForgeCommitRange | null;
    }
  | { readonly kind: "uncommitted" }
  | { readonly kind: "unstaged" }
  | { readonly kind: "staged" };

export interface ForgeDiffFile {
  readonly path: string;
  readonly previousPath: string | null;
  readonly status: "added" | "deleted" | "modified" | "renamed";
  readonly binary: boolean;
  readonly oversized: boolean;
  readonly untracked: boolean;
  readonly submodule: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly hunks: readonly DiffHunkInput[];
  readonly layer: ForgeFileLayer;
  readonly digest: string;
}

export interface ForgeLocalDiff {
  readonly base: string | null;
  readonly files: readonly ForgeDiffFile[];
  readonly omitted: number;
  readonly worktree?: string;
}

export interface ForgeChangeRequestDiff {
  readonly headSha: string;
  readonly files: readonly ForgeDiffFile[];
  readonly localAhead: number | null;
  readonly fileUrls: Readonly<Record<string, string>>;
}

export interface ForgeBaseBranch {
  readonly ref: string;
  readonly name: string;
  readonly worktree?: string;
}

export interface ForgeBaseBranches {
  readonly automatic: { readonly name: string; readonly worktree: boolean } | null;
  readonly remote: readonly ForgeBaseBranch[];
  readonly local: readonly ForgeBaseBranch[];
}

export interface ForgeLocalCommits {
  readonly headSha: string;
  readonly commits: readonly ForgeCommit[];
  readonly truncated: boolean;
}

export interface ForgeCommitList {
  readonly commits: readonly ForgeCommit[];
  readonly truncated: boolean;
}

export interface ForgeViewedFiles {
  readonly files: Readonly<Record<string, string>>;
}

export type ForgeLocalWrite =
  | {
      readonly kind: "stage";
      readonly files: readonly { readonly path: string; readonly digest: string }[];
    }
  | { readonly kind: "unstage"; readonly paths: readonly string[] }
  | {
      readonly kind: "restore";
      readonly files: readonly { readonly path: string; readonly digest: string }[];
    }
  | { readonly kind: "reindex"; readonly tree: string; readonly paths: readonly string[] };

export interface ForgeLocalWriteResult {
  readonly undo: string | null;
}

export interface ForgeReviewRpc {
  readonly changeRequestDiff: (
    url: string,
    commits: ForgeCommitRange | null,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<ForgeChangeRequestDiff>>;
  readonly changeRequestCommits: (
    url: string,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<ForgeCommitList | null>>;
  readonly changeRequestText: (
    url: string,
    commit: string,
    path: string,
  ) => Promise<RemoteResult<string>>;
  readonly changeRequestViewed: (
    url: string,
    headSha: string,
    fresh: boolean,
    signal?: AbortSignal,
  ) => Promise<RemoteResult<ForgeViewedFiles | null>>;
  readonly setFileViewed: (
    url: string,
    request: { readonly path: string; readonly viewed: boolean; readonly headSha: string },
  ) => Promise<RemoteResult<void>>;
  readonly submitReview: (url: string, request: unknown) => Promise<RemoteResult<unknown>>;
}

/** Structural contract of `ctx.remote.forgePanel` methods used by the diff tab. */
export interface ForgePanelRemote {
  localDiff(
    sessionId: SessionId,
    scope: ForgeLocalScope,
    signal?: AbortSignal,
  ): Promise<RemoteResult<ForgeLocalDiff>>;
  localWrite(
    sessionId: SessionId,
    write: ForgeLocalWrite,
  ): Promise<RemoteResult<ForgeLocalWriteResult>>;
  diffBases(
    sessionId: SessionId,
    head: string | null,
    query: string,
    signal?: AbortSignal,
  ): Promise<RemoteResult<ForgeBaseBranches>>;
  localText(
    sessionId: SessionId,
    scope: ForgeLocalScope,
    path: string,
  ): Promise<RemoteResult<string>>;
  localCommits(
    sessionId: SessionId,
    head: string | null,
    base: string | null,
    signal?: AbortSignal,
  ): Promise<RemoteResult<ForgeLocalCommits>>;
  changeRequestDiff(
    sessionId: SessionId,
    url: string,
    commits: ForgeCommitRange | null,
    signal?: AbortSignal,
  ): Promise<RemoteResult<ForgeChangeRequestDiff>>;
  changeRequestCommits(
    sessionId: SessionId,
    url: string,
    signal?: AbortSignal,
  ): Promise<RemoteResult<ForgeCommitList | null>>;
  changeRequestText(
    sessionId: SessionId,
    url: string,
    commit: string,
    path: string,
  ): Promise<RemoteResult<string>>;
  changeRequestViewed(
    sessionId: SessionId,
    url: string,
    headSha: string,
    fresh: boolean,
    signal?: AbortSignal,
  ): Promise<RemoteResult<ForgeViewedFiles | null>>;
  setFileViewed(
    sessionId: SessionId,
    url: string,
    request: { readonly path: string; readonly viewed: boolean; readonly headSha: string },
  ): Promise<RemoteResult<void>>;
  submitReview(sessionId: SessionId, url: string, request: unknown): Promise<RemoteResult<unknown>>;
}

export type ForgeChangesSource =
  | { readonly kind: "local" }
  | { readonly kind: "change"; readonly url: string };

export interface ForgeChangesTarget {
  readonly sessionId: SessionId;
  readonly source: ForgeChangesSource;
}

export interface ForgeLineSelection {
  readonly filePath: string;
  readonly side: "L" | "R";
  readonly startLine: number;
  readonly endLine: number;
}

export function parseForgeChangesAddress(address: string): ForgeChangesTarget | undefined {
  if (!address.startsWith(FORGE_ADDRESS_PREFIX)) return undefined;
  const parts = address.slice(FORGE_ADDRESS_PREFIX.length).split("/");
  const [rawSession = "", kind, rawUrl, ...rest] = parts;
  if (rawSession === "" || rest.length > 0) return undefined;
  try {
    const sessionId = decodeURIComponent(rawSession) as SessionId;
    if (kind === "local" && rawUrl === undefined) return { sessionId, source: { kind: "local" } };
    if (kind === "change" && rawUrl !== undefined && rawUrl !== "") {
      return { sessionId, source: { kind: "change", url: decodeURIComponent(rawUrl) } };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

export function formatQuoteMarkdown(sel: ForgeLineSelection, body: string, index: number): string {
  const range =
    sel.startLine === sel.endLine ? `L${sel.startLine}` : `L${sel.startLine}-L${sel.endLine}`;
  const sideLabel = sel.side === "L" ? "old" : "new";
  return `## User Comment ${index}\nFile: \`${sel.filePath}\` (${sideLabel} ${range})\n\n${body.trim()}`;
}
