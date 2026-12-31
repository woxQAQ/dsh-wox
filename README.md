# dsh-wox

Personal [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) distribution following DSH's _everything is a plugin_ architecture:

- `plugins/dsh-shell/` — Electron desktop shell plugin for **Linux** (native Wayland / X11) and **macOS**
- `plugins/dsh-acp/` — Generic Agent Client Protocol (ACP) runtime driver and `ctx.acp` plugin registry
- `plugins/dsh-acp-agy/` — Thin Antigravity (`agy acp`) adapter plugin for `dsh-acp`
- [dsh-workbench](plugins/dsh-workbench/) — Workspace tabs for conversations, files, local changes and native terminal access, with a shared launcher for DSH and ACP agents
- `plugins/dsh-sidebar-enhance/` — Two-level extensible left sidebar plugin (fixed L1 activity icon rail + pluggable L2 section panels)
- `plugins/dsh-code-browser/` — VS Code-style read-only IDE file browser mounted as an L1 section in `dsh-sidebar-enhance` with pooled stdio LSP hover, definition/reference jumps, line and range comments for chat drafts, document/workspace symbol indexing, and native `ctx.lsp` bridging
- `plugins/dsh-file-icons/` — File and folder icons for `@` suggestions, file trees, preview tabs, deliverables, and attachments
- `plugins/dsh-composer-markdown/` — Style Markdown directly in the composer and continue lists on Enter
- `plugins/dsh-file-picker/` — In-app Miller-column composer file picker replacing the OS system file chooser with image attachment uploads and `@path` file/folder reference chips
- `plugins/dsh-fonts/` — System font picker, monospace-only code/terminal filtering, and independent UI font configuration in General Settings
- `plugins/dsh-mermaid/` — Zero-dependency native Mermaid SVG renderer for Chat Markdown fences (`mermaid`/`mmd`) and standalone `.mmd`/`.mermaid` previews
- `plugins/dsh-plugin-manager-fast/` — Async, cached drop-in replacement for `@deepseek-ai/dsh-plugin-manager` eliminating `listBundles()` event-loop stalls
- `plugins/dsh-subprocess-fast/` — Non-blocking, cached drop-in replacement for `@deepseek-ai/dsh-subprocess-local` eliminating Linux `systemctl kill` `spawnSync` stalls and redundant `/proc/net/unix` + `process.env` scans
- `plugins/dsh-diff-fast/` — Virtualized, non-blocking diff viewer replacing Deliverables (`changes-review`), Forge (`forge-changes` / `forge.review.detail`), and in-session tool-call & Markdown `diff`/`patch` views
- `plugins/dsh-session-switch-fast/` — Zero-jank session switching plugin that pre-aligns right-sidebar layout tracks before React renders and suppresses 240ms `grid-template-columns` reflow transitions across session switches
- `nix/` & `flake.nix` — Reproducible Nix packaging pulling `dsh` directly from [`numtide/llm-agents.nix`](https://github.com/numtide/llm-agents.nix) and exporting `homeManagerModules.default`

## Usage

Once `dsh-shell` is installed in your profile (e.g. `web`), `dsh` itself is the single entry point:

```sh
dsh web              # boots dsh; dsh-shell opens the native desktop window
dsh web --no-open    # headless web server without launching a window
```

Build outputs:

```sh
nix build .#dsh-shell          # default: Electron desktop shell DSH plugin bundle (references dsh-shell-viewer)
nix build .#dsh-shell-viewer   # packaged Electron desktop viewer binary
nix build .#dsh-desktop-entry  # optional .desktop entry & `dsh-desktop` wrapper exec'ing `dsh web`
nix build .#dsh-acp            # generic ACP runtime driver & plugin registry bundle
nix build .#dsh-acp-agy        # thin Antigravity (`agy acp`) adapter plugin bundle
nix build .#dsh-workbench      # workspace tabs and agent launcher
nix build .#dsh-sidebar-enhance # two-level extensible left sidebar plugin bundle
nix build .#dsh-code-browser    # VS Code-style read-only IDE file browser & LSP bundle
nix build .#dsh-file-icons      # file and folder icons
nix build .#dsh-composer-markdown # inline Markdown editing
nix build .#dsh-file-picker     # in-app Miller-column composer file picker bundle
nix build .#dsh-fonts           # system font picker & independent UI font plugin bundle
nix build .#dsh-mermaid         # zero-dependency native Mermaid SVG renderer plugin bundle
nix build .#dsh-plugin-manager-fast # async, cached drop-in PluginManager bundle
nix build .#dsh-subprocess-fast # non-blocking, cached Linux-scope LocalSubprocessRuntime bundle
nix build .#dsh-diff-fast       # virtualized, non-blocking Deliverables + Forge diff viewer bundle
nix build .#dsh-session-switch-fast # zero-jank rightbar pre-alignment & session-switch transition guard bundle
nix build .#dsh                # dsh re-exported from llm-agents
```

### Keyboard shortcuts (inside the native shell window)

| Shortcut               | Action                                        |
| ---------------------- | --------------------------------------------- |
| `Cmd/Ctrl + ,`         | Open / close `dsh` Settings                   |
| `Cmd/Ctrl + R`         | Reload WebView                                |
| `Cmd/Ctrl + [` / `]`   | Navigate back / forward                       |
| `Cmd/Ctrl + Shift + O` | Open current `dsh web` URL in default browser |

## Development

Local end-to-end development uses an isolated `.dev-dsh-home/` directory (gitignored) and installs local plugins via the real `dsh plugin add file:...` path so `~/.dsh` stays untouched while Settings, Plugin Manager, and model pickers behave identically to production:

```sh
nix develop
bun install        # install devDependencies (@types/react, etc.) and link DSH host peers
bun run dev        # build plugins -> install into .dev-dsh-home -> run `dsh --profile web`
bun run dev:web    # same isolated profile, headless `dsh --profile web --no-open`
bun run check      # typecheck + build + behavioral tests for all plugins and the Electron viewer
bun run dev:clean  # reset .dev-dsh-home
```

Run Nix flake checks:

```sh
nix flake check
```

## Declarative Assembly (`homeManagerModules.default`)

All plugins—including `dsh-shell`—are packaged as independent derivations and declaratively synced into each profile's Layer 1 (`dsh.profile.bundles`) via `dsh plugin add` during Home Manager activation. Only plugins declared under `programs.dsh-wox.profiles.<name>.plugins` are tracked (in `.dsh-wox-managed.json`), so manually installed plugins and user Settings (`cordis.patch.yml`, `settings.yaml`) remain untouched:

```nix
{ inputs, pkgs, ... }:
let
  dshWox = inputs.dsh-wox.packages.${pkgs.stdenv.hostPlatform.system};
in
{
  imports = [ inputs.dsh-wox.homeManagerModules.default ];

  programs.dsh-wox = {
    enable = true;
    # Set dsh.enable = false if `dsh` is already installed by another module.
    dsh.enable = true;
    # Optional: install a `.desktop` entry / `dsh-desktop` wrapper that execs `dsh --profile web`.
    desktopEntry.enable = true;

    profiles.web = {
      pruneRemoved = true;
      plugins = [
        dshWox.dsh-shell
        dshWox.dsh-acp
        dshWox.dsh-acp-agy
        dshWox.dsh-sidebar-enhance
        dshWox.dsh-code-browser
        dshWox.dsh-file-icons
        dshWox.dsh-file-picker
        dshWox.dsh-composer-markdown
        dshWox.dsh-fonts
        dshWox.dsh-mermaid
        dshWox.dsh-plugin-manager-fast
        dshWox.dsh-subprocess-fast
        dshWox.dsh-diff-fast
        dshWox.dsh-session-switch-fast
      ];
    };
  };
}
```
