/**
 * Shared configuration types for `dsh-diff-fast` (Host + Client).
 */

export interface DiffFastConfig {
  /** Number of extra rows kept mounted above and below the viewport. */
  readonly overscanRows: number;
  /** Millisecond budget per animation frame for incremental syntax highlighting. */
  readonly highlightBudgetMs: number;
  /** Maximum number of cached highlighted line entries across viewed diffs. */
  readonly highlightCacheSize: number;
}

export const DEFAULT_DIFF_FAST_CONFIG: DiffFastConfig = {
  overscanRows: 18,
  highlightBudgetMs: 4,
  highlightCacheSize: 8000,
};
