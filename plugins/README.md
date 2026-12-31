# Plugins

Personal DeepSeek Harness (`dsh`) plugins live here:

- [`dsh-plugin-manager-fast`](./dsh-plugin-manager-fast) — Loads and caches installed plugin metadata asynchronously.
- [`dsh-subprocess-fast`](./dsh-subprocess-fast) — Runs local subprocesses with cached environment lookups and Linux process containment.
- [`dsh-shell`](./dsh-shell) — Electron desktop shell plugin for **Linux** (native Wayland fractional scaling / X11) and **macOS**. Mounted inside `dsh`, it suppresses default browser launch, resolves the authenticated URL in-process via `webserver/entry-url`, and manages the Electron window lifecycle.
- [`dsh-acp`](./dsh-acp) — Generic Agent Client Protocol (ACP) runtime driver and `ctx.acp` plugin registry separating external ACP agents from DSH LLM providers (`dsh-llm`), with v2/v1 negotiation, multi-driver routing, dynamic composer controls, and native permission prompts.
- [`dsh-acp-agy`](./dsh-acp-agy) — Thin Antigravity (`agy acp`) adapter plugin registering onto `ctx.acp` with isolated Antigravity dialect hooks.
- [`dsh-sidebar-enhance`](./dsh-sidebar-enhance) — Two-level extensible left sidebar replacing stock `ui-sidebar` with a fixed 56px L1 activity icon rail and pluggable L2 contextual section panels (zero-coupling slots + `ctx.leftSidebar` service).
- [`dsh-code-browser`](./dsh-code-browser) — VS Code-style read-only IDE file browser mounted as an L1 section in `dsh-sidebar-enhance`, providing a virtualized Shiki code viewer, Explorer + Outline + Search + Workspace Symbols, line and range comments for chat drafts, pooled stdio LSP navigation (hover, definition, typeDefinition, implementation, declaration, references, highlights, symbols), and automatic DSH `ctx.lsp` provider registration.
- [`dsh-file-icons`](./dsh-file-icons) — File and folder icons for `@` suggestions, file trees, preview tabs, deliverables, and attachments.
- [`dsh-file-picker`](./dsh-file-picker) — Browse files in the composer and attach images or insert file and folder references.
- [`dsh-composer-markdown`](./dsh-composer-markdown) — Style Markdown directly in the composer and continue lists on Enter.
- [`dsh-fonts`](./dsh-fonts) — Searchable system font picker in General Settings, monospace-only filtering for code and terminal roles, and independent UI chrome font configuration separated from conversation prose.
- [`dsh-mermaid`](./dsh-mermaid) — Zero-dependency native Mermaid SVG renderer ported from Winc (9 diagram families: flowchart, state, sequence, pie, class, ER, mindmap, gitGraph, gantt), hooked into `conversation.chat.markdown.fence` (`mermaid`/`mmd`) and optional `.mmd`/`.mermaid` right-sidebar document preview.
- [`dsh-diff-fast`](./dsh-diff-fast) — Virtualized, non-blocking diff viewer replacing Deliverables (`changes-review`), Forge (`forge-changes` / `forge.review.detail`), and in-session tool-call (`DiffBlock`) & Markdown `diff`/`patch` fence views, with O(log N) windowed rendering, visible-first time-sliced Shiki highlighting, and full-diff search.
- [`dsh-session-switch-fast`](./dsh-session-switch-fast) — Non-invasive session-switch optimizer that synchronously pre-aligns `ctx.layout` right-sidebar tracks before React renders the incoming session and suppresses `AppFrame`'s 240ms `grid-template-columns` reflow transition across session/panel switches without affecting manual sidebar toggles.
