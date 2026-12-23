# dsh-wox

Personal [DeepSeek Harness (`dsh`)](https://github.com/deepseek-ai/deepseek-harness) distribution following DSH's *everything is a plugin* architecture:

- `plugins/dsh-shell/` — Native desktop shell plugin built with [Native Shell (`nsh.dev`)](https://nsh.dev/) for **Linux** (GTK 4 + WebKitGTK 6.0) and **macOS** (AppKit + WKWebView)
- `plugins/dsh-llm-agy-acp/` — Local `agy acp` LLM provider plugin bundle
- `plugins/dsh-sidebar-enhance/` — Two-level extensible left sidebar plugin (fixed L1 activity icon rail + pluggable L2 section panels)
- `plugins/dsh-file-icons/` — Extensible custom file-type icon plugin (Nix & Justfile icons across file tree, preview tabs, deliverables, and attachments)
- `plugins/dsh-mermaid/` — Zero-dependency native Mermaid SVG renderer for Chat Markdown fences (`mermaid`/`mmd`) and standalone `.mmd`/`.mermaid` previews
- `nix/` & `flake.nix` — Reproducible Nix packaging pulling `dsh` directly from [`numtide/llm-agents.nix`](https://github.com/numtide/llm-agents.nix) and exporting `homeManagerModules.default`

## Usage

Once `dsh-shell` is installed in your profile (e.g. `web`), `dsh` itself is the single entry point:

```sh
dsh web              # boots dsh; dsh-shell opens the native desktop window
dsh web --no-open    # headless web server without launching a window
```

Build outputs:

```sh
nix build .#dsh-shell          # default: native shell DSH plugin bundle (references dsh-shell-viewer)
nix build .#dsh-shell-viewer   # packaged Native Shell (nsh) WebView runtime binary
nix build .#dsh-desktop-entry  # optional .desktop entry & `dsh-desktop` wrapper exec'ing `dsh web`
nix build .#dsh-llm-agy-acp    # local `agy acp` LLM provider plugin bundle
nix build .#dsh-sidebar-enhance # two-level extensible left sidebar plugin bundle
nix build .#dsh-file-icons      # Nix & Justfile file-type icon plugin bundle
nix build .#dsh-mermaid         # zero-dependency native Mermaid SVG renderer plugin bundle
nix build .#nsh                # Native Shell CLI & prebuilt desktop runtime
nix build .#dsh                # dsh re-exported from llm-agents
```

### Keyboard shortcuts (inside the native shell window)

| Shortcut | Action |
| --- | --- |
| `Cmd/Ctrl + ,` | Open / close `dsh` Settings |
| `Cmd/Ctrl + R` | Reload WebView |
| `Cmd/Ctrl + [` / `]` | Navigate back / forward |
| `Cmd/Ctrl + Shift + O` | Open current `dsh web` URL in default browser |

## Development

Local end-to-end development uses an isolated `.dev-dsh-home/` directory (gitignored) and installs local plugins via the real `dsh plugin add file:...` path so `~/.dsh` stays untouched while Settings, Plugin Manager, and model pickers behave identically to production:

```sh
nix develop
just dev        # build plugins -> install into .dev-dsh-home -> run `dsh --profile web`
just dev-web    # same isolated profile, headless `dsh --profile web --no-open`
just check      # typecheck + behavioral tests + nsh check/test
just dev-clean  # reset .dev-dsh-home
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
        dshWox.dsh-llm-agy-acp
        dshWox.dsh-sidebar-enhance
        dshWox.dsh-file-icons
        dshWox.dsh-mermaid
      ];
    };
  };
}
```
