# dsh-diff-fast

High-performance virtualized diff viewer bundle for DeepSeek Harness (`dsh`), replacing both native right-sidebar diff surfaces via keyed-slot priority shadowing (`priority: -10`):

- **Deliverables turn review** (`changes-review` / `@deepseek-ai/dsh-client-ui-deliverables`)
- **Forge changes** (`forge-changes` / `@deepseek-ai/dsh-experimental-client-ui-forge/changes`, activated conditionally when `remote.forgePanel` is mounted)

Removing or disabling this bundle immediately restores the stock diff viewers with zero host-side state loss.

## What it fixes

Both stock diff viewers mount full DOM trees with nested CSS Grid `minmax(max-content, 100%)` tracks and invoke Shiki's pure-JS regex engine synchronously inside React render:

- **Windowed virtualization (`FlatDiffModel` + `HeightIndex`)**: Projects single-file and multi-file diffs (including headers, hunks, gaps, and notices) into a single flat row array with O(log N) prefix-sum offset indexing and O(log F) pinned active-file tracking. Only visible rows (+ overscan) exist in the DOM, removing Deliverables' 5,000-line truncation cap and Forge's mount-never-unmount DOM growth.
- **Flat Flexbox rows with precomputed widths**: Replaces nested `display: grid` + `minmax(max-content, 100%)` with flat Flexbox rows and precomputed `maxLineChars` scroll width, plus single-container synchronized horizontal scrolling for split nowrap mode.
- **Non-blocking visible-first syntax highlighting (`AsyncHighlightController`)**: Never calls Shiki during React render. Visible uncached rows paint immediately in plain monospace and upgrade asynchronously in <= 4 ms frame slices, deduplicating context lines across split sides, merging adjacent same-color tokens, interning style objects, and bounding memory with an LRU cache.
- **Full-diff search (`Ctrl/Cmd+F`)**: Searches the entire flat model—including off-screen virtualized rows—with live match counts and instant jump.
