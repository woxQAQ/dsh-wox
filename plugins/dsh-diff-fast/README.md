# dsh-diff-fast

High-performance virtualized diff viewer bundle for DeepSeek Harness (`dsh`), replacing both right-sidebar and in-session diff surfaces reversibly:

- **Deliverables turn review** (`changes-review` / `@deepseek-ai/dsh-client-ui-deliverables`) via keyed-slot priority shadowing (`priority: -10`)
- **Forge changes & PR review** (`forge-changes` & `forge.review.detail` / `@deepseek-ai/dsh-experimental-client-ui-forge`, activated conditionally when Forge is mounted)
- **In-session tool-call diffs** (`edit`, `write`, `apply_patch`, `str_replace_editor`) via reversible `DiffBlock` bridge on `@deepseek-ai/dsh-client-ui-primitives/client`
- **In-session Markdown `diff`/`patch` fences** via `hoc` slot priority shadowing on `conversation.chat.markdown.fence` (`priority: -10`)

With Forge and `dsh-workbench` enabled, open a session in the workspace and choose **+ → Local changes**. The main tab starts with uncommitted changes. Git operations and comments remain bound to the session that opened the tab, even after you focus another chat. Open a changed file in a file tab with `dsh-code-browser` enabled.

Click a line number in Forge to comment below that row. Shift-click to extend the range. The editor follows the last selected line in unified and split views. `Ctrl/Cmd + Enter` adds the comment to the chat draft. `Esc` cancels it.

Removing or disabling this bundle immediately restores every stock diff viewer with zero host-side state loss.

## What it fixes

Both stock diff viewers mount full DOM trees with nested CSS Grid `minmax(max-content, 100%)` tracks and invoke Shiki's pure-JS regex engine synchronously inside React render:

- **Windowed virtualization (`FlatDiffModel` + `HeightIndex`)**: Projects single-file and multi-file diffs (including headers, hunks, gaps, and notices) into a single flat row array with O(log N) prefix-sum offset indexing and O(log F) pinned active-file tracking. Only visible rows (+ overscan) exist in the DOM, removing Deliverables' 5,000-line truncation cap and Forge's mount-never-unmount DOM growth.
- **Flat Flexbox rows with precomputed widths**: Replaces nested `display: grid` + `minmax(max-content, 100%)` with flat Flexbox rows and precomputed `maxLineChars` scroll width, plus single-container synchronized horizontal scrolling for split nowrap mode.
- **Non-blocking visible-first syntax highlighting (`AsyncHighlightController`)**: Never calls Shiki during React render. Visible uncached rows paint immediately in plain monospace and upgrade asynchronously in <= 4 ms frame slices, deduplicating context lines across split sides, merging adjacent same-color tokens, interning style objects, and bounding memory with an LRU cache.
- **Full-diff search (`Ctrl/Cmd+F`)**: Searches the entire flat model—including off-screen virtualized rows—with live match counts and instant jump.
