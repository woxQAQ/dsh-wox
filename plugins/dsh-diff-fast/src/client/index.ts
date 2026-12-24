/**
 * Browser client entry for `dsh-diff-fast`.
 *
 * Replaces both native right-sidebar diff viewers via keyed-slot priority shadowing
 * (`priority: -10` over stock `priority: 0`):
 * 1. Deliverables `changes-review` (`@deepseek-ai/dsh-client-ui-deliverables`)
 * 2. Forge `forge-changes` (`@deepseek-ai/dsh-experimental-client-ui-forge/changes`),
 *    mounted conditionally whenever `remote.forgePanel` is present in the profile.
 *
 * Disabling or uninstalling this bundle cleanly restores both stock diff viewers.
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import type {} from '@deepseek-ai/dsh-client-connection/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { DEFAULT_DIFF_FAST_CONFIG, type DiffFastConfig } from '../types.ts'
import {
  DELIVERABLES_TAB_KEY,
  DIFF_FAST_SLOT_PRIORITY,
  DeliverablesDataCache,
} from './deliverables/data.ts'
import { createDeliverablesReviewTab } from './deliverables/DeliverablesReviewTab.tsx'
import {
  FORGE_CHANGES_TAB_KEY,
  formatQuoteMarkdown,
  type ForgePanelRemote,
} from './forge/protocol.ts'
import { createForgeChangesTab } from './forge/ForgeChangesTab.tsx'
import {
  FORGE_REVIEW_DETAIL_FACTORY,
  createWrappedReviewDetailPane,
  installForgeReviewBridge,
} from './forge/review-bridge.tsx'
import type { LineRangeSelection } from './engine/VirtualDiffView.tsx'
import { DIFF_FAST_NS, de, en, es, fr, ja, pt, ru, zh, type DiffFastLocaleKey } from './locales.ts'

export { buildFlatDiffModel, findFileAnchorAtItem, searchFlatDiffModel, revealGap, hunkRows, splitRows } from './engine/diff-model.ts'
export { buildFileTree, filesInTreeOrder, filterFileTree, collectViewedTreePaths } from './engine/file-tree.ts'
export { HeightIndex, estimateItemHeight } from './engine/virtualizer.ts'
export { AsyncHighlightController, compactSpans, internColorStyle } from './engine/highlighter.ts'
export { DELIVERABLES_TAB_KEY, DIFF_FAST_SLOT_PRIORITY, DeliverablesDataCache, parseChangesReviewAddress } from './deliverables/data.ts'
export { FORGE_CHANGES_TAB_KEY, parseForgeChangesAddress, formatQuoteMarkdown } from './forge/protocol.ts'
export { FORGE_REVIEW_DETAIL_FACTORY, createWrappedReviewDetailPane, installForgeReviewBridge }

export const inject = ['slots', 'locale', 'sidebarRight']

function createConfigTracker(
  ctx: ClientContext,
  config?: SyncedConfig<DiffFastConfig>,
): {
  readonly get: () => DiffFastConfig
  readonly subscribe: (listener: () => void) => () => void
} {
  const read = (): DiffFastConfig => ({
    overscanRows: config?.overscanRows?.get() ?? DEFAULT_DIFF_FAST_CONFIG.overscanRows,
    highlightBudgetMs: config?.highlightBudgetMs?.get() ?? DEFAULT_DIFF_FAST_CONFIG.highlightBudgetMs,
    highlightCacheSize: config?.highlightCacheSize?.get() ?? DEFAULT_DIFF_FAST_CONFIG.highlightCacheSize,
  })

  let current = read()
  const listeners = new Set<() => void>()

  const refresh = () => {
    const next = read()
    if (
      next.overscanRows === current.overscanRows &&
      next.highlightBudgetMs === current.highlightBudgetMs &&
      next.highlightCacheSize === current.highlightCacheSize
    ) {
      return
    }
    current = next
    for (const listener of listeners) listener()
  }

  const refs = [config?.overscanRows, config?.highlightBudgetMs, config?.highlightCacheSize]
  for (const ref of refs) {
    if (ref !== undefined) {
      ctx.effect(() => ref.subscribe(refresh), 'dsh-diff-fast: watch config')
    }
  }

  return {
    get: () => current,
    subscribe: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
}

function quoteToSessionInput(
  ctx: ClientContext,
  sessionId: SessionId,
  sel: LineRangeSelection,
  body: string,
): boolean {
  const sessions = ctx.get('sessions') as
    | {
      scope?: (id: SessionId) => {
        get?: (key: string) => {
          input?: {
            for: (scope: unknown) => {
              state: { getSnapshot: () => { draft: string } }
              insertQuote: (text: string, summary: { label: string; title: string; detail: string; body: string }) => boolean
              focus: () => void
            }
          }
        } | undefined
      } | undefined
    }
    | undefined
  const scope = sessions?.scope?.(sessionId)
  const conversation = scope?.get?.('conversation')
  if (scope === undefined || conversation?.input === undefined) return false
  const input = conversation.input.for(scope)
  const draft = input.state.getSnapshot().draft
  const numbers = Array.from(draft.matchAll(/(?:^|\n)(?:> )?## User Comment (\d+)/g), m => Number(m[1]))
  const nextIndex = Math.max(0, ...numbers) + 1
  const markdown = formatQuoteMarkdown(sel, body, nextIndex)
  const rangeText = sel.startLine === sel.endLine ? `${sel.side}${sel.startLine}` : `${sel.side}${sel.startLine}-${sel.endLine}`
  const ok = input.insertQuote(markdown, {
    label: `Comment ${nextIndex}`,
    title: `${sel.filePath}:${rangeText}`,
    detail: sel.filePath,
    body: body.trim(),
  })
  if (ok) input.focus()
  return ok
}

export function apply(ctx: ClientContext, config?: SyncedConfig<DiffFastConfig>): void {
  const dictionaries = { zh, en, ja, es, fr, de, ru, pt }
  ctx.effect(() => ctx.locale.register(DIFF_FAST_NS, dictionaries), 'dsh-diff-fast: locale')

  const rawTranslate = ctx.locale.bind(DIFF_FAST_NS)
  const translate = (key: DiffFastLocaleKey, params?: Record<string, unknown>): string =>
    rawTranslate(key as never, params)

  const configTracker = createConfigTracker(ctx, config)

  // 1. Shadow Deliverables turn-review diff tab (`changes-review`).
  const deliverablesCache = new DeliverablesDataCache()
  ctx.effect(() => () => { deliverablesCache.dispose() }, 'dsh-diff-fast: deliverables cache')
  ctx.on('connection/reset', () => { deliverablesCache.reset() })

  const DeliverablesReviewTab = createDeliverablesReviewTab({
    cache: deliverablesCache,
    getConfig: configTracker.get,
    subscribeConfig: configTracker.subscribe,
    translate,
  })

  ctx.effect(
    () =>
      ctx.slots.inject('sidebar.right.pane.tab', () =>
        ctx.slots.register(
          {
            name: 'sidebar.right.pane.tab',
            key: DELIVERABLES_TAB_KEY,
            priority: DIFF_FAST_SLOT_PRIORITY,
          },
          DeliverablesReviewTab,
        ),
      ),
    'dsh-diff-fast: shadow deliverables changes-review tab',
  )

  // 2. Shadow Forge changes diff tab (`forge-changes`) when Forge bundle is mounted.
  ctx.inject(['remote.forgePanel'], (subCtx) => {
    const remote = (subCtx.get('remote') as { forgePanel?: ForgePanelRemote } | undefined)?.forgePanel
    if (remote === undefined) return

    const ForgeChangesTab = createForgeChangesTab({
      remote,
      quoteToSessionInput: (sid, sel, body) => quoteToSessionInput(subCtx, sid, sel, body),
      getConfig: configTracker.get,
      subscribeConfig: configTracker.subscribe,
      translate,
    })

    subCtx.effect(
      () =>
        subCtx.slots.inject('sidebar.right.pane.tab', () =>
          subCtx.slots.register(
            {
              name: 'sidebar.right.pane.tab',
              key: FORGE_CHANGES_TAB_KEY,
              priority: DIFF_FAST_SLOT_PRIORITY,
            },
            ForgeChangesTab,
          ),
        ),
      'dsh-diff-fast: shadow forge changes tab',
    )
  })

  // 3. Bridge Forge Pull Request Review detail (`forge.review.detail` Factory) so
  // both the PR Review main page (`forge-review`) and right-sidebar PR review tabs
  // (`dsh-resource://forge-review/<url>`) render their Changes tab via `ForgeChangesView`.
  ctx.effect(
    () =>
      installForgeReviewBridge(ctx.slots, {
        getConfig: configTracker.get,
        subscribeConfig: configTracker.subscribe,
        translate,
      }),
    'dsh-diff-fast: bridge forge review detail changes view',
  )
}
