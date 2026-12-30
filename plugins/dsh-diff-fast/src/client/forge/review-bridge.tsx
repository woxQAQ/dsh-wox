/**
 * Reversible Factory bridge for Forge Pull Request Review (`forge.review.detail`).
 *
 * Both the main Pull Request Review page (`main` key `forge-review`) and the
 * right-sidebar PR Review resource tab (`dsh-resource://forge-review/<url>`)
 * render the single `forge.review.detail` Factory (`ReviewDetailPane`).
 *
 * This bridge wraps `ReviewDetailPane` in place (preserving the exact
 * `StoredFactory` identity, store axis, and Forge's own disposer) and replaces
 * ONLY the `renderChanges` callback passed to `ReviewDetail` with our
 * virtualized `ForgeChangesView`:
 * - Keeps 100% of native PR Review UI: list column, PR header, state/merge/CI
 *   status, Summary description & activity timeline, and PR Chat tab.
 * - Wires header Refresh (`bindCommands`), Activity commit jump (`useStore` /
 *   `actions.committed`), and "Add to chat" quoting (`addReviewToInput`).
 * - Fully reversible: disposing `ctx.effect` restores the original
 *   `ReviewDetailPane` component and notifies mounted `FactoryOutlet`s.
 */

import {
  cloneElement,
  isValidElement,
  useCallback,
  useEffect,
  useMemo,
  type ReactElement,
  type ReactNode,
} from "react";
import type { RemoteResult } from "@deepseek-ai/dsh-typert-protocol";
import type { DiffFastConfig } from "../../types.ts";
import type { DiffTranslate } from "../engine/VirtualDiffView.tsx";
import {
  ForgeChangesView,
  type ForgeChangesTransport,
  type ForgeQuoteContext,
} from "./ForgeChangesView.tsx";
import type {
  ForgeChangeRequestDiff,
  ForgeCommitList,
  ForgeCommitRange,
  ForgeDiffFile,
  ForgeViewedFiles,
} from "./protocol.ts";

export const FORGE_REVIEW_DETAIL_FACTORY = "forge.review.detail";

interface ReviewDetailChangesFace {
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
  readonly addReviewToInput?: (selection: unknown) => boolean | Promise<boolean>;
  readonly openLink?: (url: string) => void;
  readonly copyPath?: (path: string) => void;
}

interface ReviewPageStoreSlice {
  readonly byTab?: Readonly<
    Record<string, { readonly commits?: ForgeCommitRange | null } | undefined>
  >;
}

interface ReviewPageStoreActions {
  readonly navigated?: (tabId: string, revision: number) => void;
  readonly committed?: (tabId: string, commits: ForgeCommitRange | null) => void;
}

interface ReviewChangesElementProps {
  readonly frame: { readonly url: string };
  readonly visible: boolean;
  readonly bindCommands: (commands: { readonly refresh: () => void }) => () => void;
  readonly changes: ReviewDetailChangesFace;
  readonly useStore: <R>(selector: (state: ReviewPageStoreSlice) => R) => R;
  readonly actions: ReviewPageStoreActions;
}

interface ReviewDetailBridgeDeps {
  readonly getConfig: () => DiffFastConfig;
  readonly subscribeConfig: (listener: () => void) => () => void;
  readonly translate: DiffTranslate;
}

function buildHunkMarkdown(
  file: ForgeDiffFile | undefined,
  side: "L" | "R",
  startLine: number,
  endLine: number,
): string {
  if (file === undefined) return "";
  const hunk = file.hunks.find((item) => {
    const start = side === "L" ? item.oldStart : item.newStart;
    const count = side === "L" ? item.oldLines : item.newLines;
    return startLine >= start && endLine < start + count;
  });
  if (hunk === undefined) return "";
  const oldStart = hunk.oldLines === 0 ? hunk.oldStart - 1 : hunk.oldStart;
  const newStart = hunk.newLines === 0 ? hunk.newStart - 1 : hunk.newStart;
  return [`@@ -${oldStart},${hunk.oldLines} +${newStart},${hunk.newLines} @@`, ...hunk.lines].join(
    "\n",
  );
}

function FastReviewChanges({
  frame,
  visible,
  bindCommands,
  changes,
  useStore,
  actions,
  deps,
}: ReviewChangesElementProps & { readonly deps: ReviewDetailBridgeDeps }): ReactNode {
  const { url } = frame;
  const tabId = `review:${url}`;

  // Seed `byTab[tabId]` just like stock `ChangesView` so Activity's `onOpenCommit`
  // (`actions.openedCommit` -> `changesActions.committed`) always finds its bucket.
  useEffect(() => {
    actions.navigated?.(tabId, 1);
  }, [actions, tabId]);

  const storeCommits = useStore((state) => state.byTab?.[tabId]?.commits ?? null);
  const handleCommitsChange = useCallback(
    (next: ForgeCommitRange | null) => {
      actions.navigated?.(tabId, 1);
      actions.committed?.(tabId, next);
    },
    [actions, tabId],
  );

  const source = useMemo(() => ({ kind: "change" as const, url }), [url]);

  const transport = useMemo<ForgeChangesTransport>(
    () => ({
      changeRequestDiff: (u, commits, signal) => changes.changeRequestDiff(u, commits, signal),
      changeRequestCommits: (u, signal) => changes.changeRequestCommits(u, signal),
      changeRequestText: (u, commit, path) => changes.changeRequestText(u, commit, path),
      changeRequestViewed: (u, headSha, fresh, signal) =>
        changes.changeRequestViewed(u, headSha, fresh, signal),
      setFileViewed: (u, request) => changes.setFileViewed(u, request),
      submitReview: (u, request) => changes.submitReview(u, request),
      quoteComment: async ({ file, selection, body, headSha, commits }: ForgeQuoteContext) => {
        if (changes.addReviewToInput === undefined) return false;
        const hunk = buildHunkMarkdown(
          file,
          selection.side,
          selection.startLine,
          selection.endLine,
        );
        const reviewSelection = {
          source: {
            kind: "change" as const,
            url,
            headSha: headSha ?? "",
            commits,
          },
          comment: {
            path: selection.filePath,
            side: selection.side,
            startLine: selection.startLine,
            endLine: selection.endLine,
            hunk,
            body: body.trim(),
          },
        };
        return await changes.addReviewToInput(reviewSelection);
      },
      openLink: (targetUrl) => {
        if (changes.openLink !== undefined) changes.openLink(targetUrl);
        else window.open(targetUrl, "_blank", "noopener,noreferrer");
      },
      copyPath: changes.copyPath,
    }),
    [changes, url],
  );

  return (
    <ForgeChangesView
      source={source}
      transport={transport}
      storageKey={`dsh.diff-fast.viewed.v1.review.${url}`}
      dataVariant="forge-review"
      visible={visible}
      toolbarRefresh={false}
      controlledCommits={storeCommits}
      onControlledCommitsChange={handleCommitsChange}
      bindCommands={bindCommands}
      getConfig={deps.getConfig}
      subscribeConfig={deps.subscribeConfig}
      translate={deps.translate}
    />
  );
}

type AnyFnComponent = (props: Record<string, unknown>) => ReactNode;

function isRenderChangesFn(value: unknown): value is (frame: unknown) => ReactNode {
  return typeof value === "function";
}

/**
 * Wrap stock `ReviewDetailPane` so both `placement: 'page'` and `placement: 'tab'`
 * keep every native hook, header, Summary, Status, Activity, and Chat subtree
 * while swapping `ReviewDetail`'s `renderChanges` prop for `FastReviewChanges`.
 */
export function createWrappedReviewDetailPane(
  OriginalReviewDetailPane: AnyFnComponent,
  deps: ReviewDetailBridgeDeps,
): AnyFnComponent {
  function WrappedReviewDetailView({
    origType,
    origProps,
  }: {
    readonly origType: AnyFnComponent;
    readonly origProps: Record<string, unknown>;
  }): ReactNode {
    // Execute stock `ReviewDetailView` hooks unconditionally in this fiber.
    const detailEl = origType(origProps);
    const detailProps = isValidElement(detailEl)
      ? (detailEl.props as Record<string, unknown>)
      : undefined;
    const origRenderChanges =
      detailProps !== undefined && isRenderChangesFn(detailProps.renderChanges)
        ? detailProps.renderChanges
        : undefined;

    const fastRenderChanges = useCallback(
      (frame: unknown): ReactNode => {
        if (origRenderChanges === undefined) return null;
        // `showChangesTab` is a pure element creator returning `<ReviewChanges ... />`
        // with pre-wired `changes`, `bindCommands`, `visible`, `useStore`, and `actions`.
        const origChangesEl = origRenderChanges(frame);
        if (!isValidElement(origChangesEl)) return origChangesEl;
        const p = origChangesEl.props as Partial<ReviewChangesElementProps> | undefined;
        if (
          p === undefined ||
          p.frame === undefined ||
          typeof p.frame.url !== "string" ||
          p.changes === undefined ||
          typeof p.changes.changeRequestDiff !== "function" ||
          typeof p.bindCommands !== "function" ||
          typeof p.useStore !== "function" ||
          p.actions === undefined
        ) {
          return origChangesEl;
        }
        return (
          <FastReviewChanges
            frame={p.frame}
            visible={Boolean(p.visible)}
            bindCommands={p.bindCommands}
            changes={p.changes}
            useStore={p.useStore}
            actions={p.actions}
            deps={deps}
          />
        );
      },
      [origRenderChanges],
    );

    if (!isValidElement(detailEl) || origRenderChanges === undefined) {
      return detailEl;
    }

    return cloneElement(detailEl as ReactElement<Record<string, unknown>>, {
      renderChanges: fastRenderChanges,
    });
  }

  function WrappedReviewTabDetail({
    origType,
    origProps,
  }: {
    readonly origType: AnyFnComponent;
    readonly origProps: Record<string, unknown>;
  }): ReactNode {
    // Execute stock `ReviewTabDetail` hooks unconditionally in this fiber.
    const viewEl = origType(origProps);
    if (!isValidElement(viewEl) || typeof viewEl.type !== "function") {
      return viewEl;
    }
    return (
      <WrappedReviewDetailView
        key={viewEl.key}
        origType={viewEl.type as AnyFnComponent}
        origProps={viewEl.props as Record<string, unknown>}
      />
    );
  }

  return function WrappedReviewDetailPane(props: Record<string, unknown>): ReactNode {
    const el = OriginalReviewDetailPane(props);
    if (!isValidElement(el) || typeof el.type !== "function") {
      return el;
    }
    if (props.placement === "tab") {
      return (
        <WrappedReviewTabDetail
          key={el.key}
          origType={el.type as AnyFnComponent}
          origProps={el.props as Record<string, unknown>}
        />
      );
    }
    return (
      <WrappedReviewDetailView
        key={el.key}
        origType={el.type as AnyFnComponent}
        origProps={el.props as Record<string, unknown>}
      />
    );
  };
}

interface MutableFactoryDefinition {
  component: unknown;
}

interface SlotCoreFactoryBridge {
  factory?: (name: string) => MutableFactoryDefinition | undefined;
  subscribeFactory?: (name: string, listener: () => void) => () => void;
  factoryRecord?: (name: string) => unknown;
  markFactoryDirty?: (record: unknown) => void;
}

function resolveSlotCore(slots: unknown): SlotCoreFactoryBridge | undefined {
  if (typeof slots !== "object" || slots === null) return undefined;
  const core = (slots as { _core?: unknown })._core;
  if (typeof core !== "object" || core === null) return undefined;
  const candidate = core as SlotCoreFactoryBridge;
  if (typeof candidate.factory !== "function" || typeof candidate.subscribeFactory !== "function") {
    return undefined;
  }
  return candidate;
}

function notifyFactoryUpdated(core: SlotCoreFactoryBridge): void {
  if (typeof core.factoryRecord === "function" && typeof core.markFactoryDirty === "function") {
    core.markFactoryDirty(core.factoryRecord(FORGE_REVIEW_DETAIL_FACTORY));
  }
}

/**
 * Install a reversible wrapper on `forge.review.detail` inside `ctx.slots`.
 * Works regardless of whether `dsh-diff-fast` loads before or after `forge-panel`.
 */
export function installForgeReviewBridge(slots: unknown, deps: ReviewDetailBridgeDeps): () => void {
  const core = resolveSlotCore(slots);
  if (core === undefined) return () => {};

  let patchedDef: MutableFactoryDefinition | undefined;
  let originalComp: AnyFnComponent | undefined;
  let wrappedComp: AnyFnComponent | undefined;

  const attach = (): void => {
    const def = core.factory?.(FORGE_REVIEW_DETAIL_FACTORY);
    if (def === undefined) {
      patchedDef = undefined;
      originalComp = undefined;
      wrappedComp = undefined;
      return;
    }
    if (def === patchedDef && def.component === wrappedComp) return;
    if (typeof def.component !== "function") return;

    originalComp = def.component as AnyFnComponent;
    wrappedComp = createWrappedReviewDetailPane(originalComp, deps);
    patchedDef = def;
    def.component = wrappedComp;
    notifyFactoryUpdated(core);
  };

  attach();
  const unsubscribe = core.subscribeFactory!(FORGE_REVIEW_DETAIL_FACTORY, attach);

  return () => {
    unsubscribe();
    if (
      patchedDef !== undefined &&
      originalComp !== undefined &&
      patchedDef.component === wrappedComp
    ) {
      patchedDef.component = originalComp;
      notifyFactoryUpdated(core);
    }
    patchedDef = undefined;
    originalComp = undefined;
    wrappedComp = undefined;
  };
}
