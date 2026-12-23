# Plugins

Personal DeepSeek Harness (`dsh`) plugins live here:

- [`dsh-shell`](./dsh-shell) — Native desktop shell plugin built with [Native Shell (`nsh.dev`)](https://nsh.dev/) for **Linux** (GTK 4 + WebKitGTK 6.0) and **macOS** (AppKit + WKWebView). Mounted inside `dsh`, it suppresses default browser launch, resolves the authenticated URL in-process via `webserver/entry-url`, and manages the native WebView window lifecycle.
- [`dsh-llm-agy-acp`](./dsh-llm-agy-acp) — Minimal LLM provider driving the local `agy` CLI from `PATH` over ACP v1 (`agy acp --process-per-session`), preserving `agy` native tools while bridging non-overlapping DSH tools over loopback HTTP MCP.
- [`dsh-sidebar-enhance`](./dsh-sidebar-enhance) — Two-level extensible left sidebar replacing stock `ui-sidebar` with a fixed 56px L1 activity icon rail and pluggable L2 contextual section panels (zero-coupling slots + `ctx.leftSidebar` service).
