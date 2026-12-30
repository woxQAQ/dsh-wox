# dsh-code-browser

VS Code-style **read-only IDE file browser** for DeepSeek Harness (`dsh`), mounted as an L1 activity-rail section in [`dsh-sidebar-enhance`](../dsh-sidebar-enhance).

## Architecture

```mermaid
flowchart LR
  subgraph L1["L1 Rail (dsh-sidebar-enhance)"]
    Rail["Code Explorer Icon (sidebar.sections)"]
  end

  subgraph L2["L2 Sidebar (sidebar.section.panel)"]
    WS["Workspace Selector"]
    Tree["File Tree + Outline"]
    Search["Full-Text Search (rg)"]
    Syms["Workspace Symbol Index"]
  end

  subgraph Main["Main Panel (main: code-browser)"]
    Tabs["Editor Tabs + Back/Forward + Breadcrumbs"]
    View["Virtualized Read-Only Code Viewer (Shiki)"]
    Hover["LSP Hover Card + Cmd/Ctrl+Click + Context Menu"]
    Drawer["Bottom Drawer: References / Symbols / LSP"]
    Status["Status Bar: Workspace · Ln/Col · Language · LSP"]
  end

  subgraph Host["Host Half (Read-Only)"]
    FS["/api/code-browser.{tree,file,raw,search-*}"]
    LSP["Pooled Stdio LspManager (/api/code-browser.lsp)"]
    Bridge["DSH ctx.lsp Provider Bridge"]
  end

  Rail --> L2
  Rail --> Main
  L2 <--> FS
  Main <--> FS
  Main <--> LSP
  LSP --> Bridge
```

## Capabilities

- **Strictly Read-Only IDE Experience**: Multi-tab viewing (preview vs pinned tabs), breadcrumbs with active enclosing symbol chain, virtualized line rendering with non-blocking Shiki syntax highlighting, image preview, and external file indicator for definitions outside the workspace.
- **Comment mode**: In a text or Markdown source view, toggle the speech bubble and click a line number. Shift-click another line number to extend the range. The editor follows the last selected line as you scroll. Write a comment and choose **Add to composer** or press `Cmd/Ctrl + Enter`. This adds a quote to the current session draft without sending it. The quote includes the absolute file path, line range and selected code when it fits within 2,000 characters. `Esc` cancels the comment.
- **Pooled Stdio LSP Manager**:
  - Auto-discovers installed language servers on `PATH`: `typescript-language-server` / `vtsls`, `rust-analyzer`, `gopls`, `basedpyright-langserver` / `pyright-langserver` / `pylsp`, `nixd` / `nil`, `lua-language-server`, `clangd`, `zls`, `bash-language-server`.
  - Supports **Hover**, **Go to Definition**, **Go to Type Definition**, **Go to Implementation**, **Go to Declaration**, **Find All References**, **Document Highlight**, **Document Symbols (Outline)**, and **Workspace Symbols**.
  - Falls back to a structural outline & symbol extractor for languages without an installed LSP server.
- **DSH `ctx.lsp` Bridge**: Automatically registers detected non-conflicting servers into DSH's native `ctx.lsp` service (`registerWithDshLsp: true`) so Agent sessions gain semantic navigation too.
- **VS Code Shortcuts**:
  - `Cmd/Ctrl + Click` or `F12`: Go to Definition
  - `Shift + F12`: Find All References
  - `Cmd/Ctrl + F12`: Go to Implementation
  - `Cmd/Ctrl + P`: Quick Open File (prefix `@` outline, `#` workspace symbols, `:` go to line)
  - `Cmd/Ctrl + Shift + O`: Go to Symbol in File
  - `Cmd/Ctrl + T`: Go to Symbol in Workspace
  - `Cmd/Ctrl + F`: Find in File
  - `Alt + ← / →`: Navigate Back / Forward

## Configuration (`cordis.patch.yml`)

| Option                | Type                        | Default   | Description                                        |
| --------------------- | --------------------------- | --------- | -------------------------------------------------- |
| `maxTreeEntries`      | `number`                    | `2000`    | Maximum entries returned per directory level.      |
| `maxFileBytes`        | `number`                    | `2097152` | Maximum text file size read in bytes.              |
| `maxSearchResults`    | `number`                    | `200`     | Maximum matches returned by file/text search.      |
| `lspIdleTimeoutMs`    | `number`                    | `600000`  | Idle eviction timeout for pooled language servers. |
| `lspRequestTimeoutMs` | `number`                    | `15000`   | Per-request timeout for LSP JSON-RPC calls.        |
| `registerWithDshLsp`  | `boolean`                   | `true`    | Bridge detected stdio servers into DSH `ctx.lsp`.  |
| `servers`             | `LspServerOverrideConfig[]` | `[]`      | Custom or overridden stdio language servers.       |

## Development

```sh
bun run typecheck
bun run build
bun run test
```
