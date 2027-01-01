{
  description = "woxQAQ's personal DeepSeek Harness (dsh) distribution — plugins & Electron desktop shell";

  inputs = {
    nixpkgs.url = "github:nixos/nixpkgs/nixpkgs-unstable";

    # Do not add nixpkgs.follows so llm-agents hits numtide's binary cache
    # and stays compatible with its own nixpkgs hooks.
    llm-agents.url = "github:numtide/llm-agents.nix";
  };

  outputs =
    {
      self,
      nixpkgs,
      llm-agents,
    }:
    let
      supportedSystems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];

      forAllSystems =
        f:
        nixpkgs.lib.genAttrs supportedSystems (
          system:
          f {
            inherit system;
            pkgs = nixpkgs.legacyPackages.${system};
            dsh = llm-agents.packages.${system}.dsh;
          }
        );
    in
    {
      homeManagerModules = rec {
        dsh-wox = import ./nix/modules/home-manager.nix { inherit self; };
        default = dsh-wox;
      };

      packages = forAllSystems (
        {
          pkgs,
          dsh,
          ...
        }:
        let
          mkDshPlugin = pkgs.callPackage ./nix/packages/mk-dsh-plugin.nix { inherit dsh supportedSystems; };
          workbenchDsh = pkgs.callPackage ./nix/packages/dsh-layout.nix { upstream = dsh; };
          dsh-shell-viewer = pkgs.callPackage ./nix/packages/dsh-shell-viewer.nix { };
          lobeFileiconAssets = pkgs.callPackage ./nix/packages/lobe-fileicon-assets.nix { };
          plugins = pkgs.lib.mapAttrs mkDshPlugin {
            dsh-acp = {
              extraFiles = [ ./plugins/_shared/workbench.ts ];
              description = "Generic Agent Client Protocol (ACP) runtime driver and plugin registry for DeepSeek Harness (dsh)";
            };
            dsh-acp-agy = {
              extraFiles = [
                ./plugins/dsh-acp/src/types.ts
                ./plugins/dsh-acp/src/shared.ts
              ];
              description = "Antigravity (agy acp) adapter plugin for dsh-acp";
            };
            dsh-code-browser = {
              extraFiles = [
                ./plugins/_shared/fs.ts
                ./plugins/_shared/workbench.ts
              ];
              description = "VS Code-style read-only IDE file browser with stdio LSP navigation for DeepSeek Harness (dsh)";
            };
            dsh-composer-markdown = {
              description = "Inline Markdown editing for DeepSeek Harness (dsh)";
            };
            dsh-diff-fast = {
              extraFiles = [ ./plugins/_shared/workbench.ts ];
              description = "Virtualized, non-blocking diff viewer plugin bundle for DeepSeek Harness (dsh)";
            };
            dsh-file-icons = {
              description = "Unified @lobehub/assets-fileicon file and folder icon bundle for DeepSeek Harness (dsh)";
              extraLibFiles = [ "assets" ];
              setup = ''
                mkdir -p node_modules/@lobehub
                ln -s "${lobeFileiconAssets}" node_modules/@lobehub/assets-fileicon
              '';
            };
            dsh-file-picker = {
              extraFiles = [ ./plugins/_shared/fs.ts ];
              description = "In-app Miller-column composer file picker for DeepSeek Harness (dsh)";
            };
            dsh-fonts = {
              description = "System font picker, monospace-only code/terminal filtering, and independent UI font settings for DeepSeek Harness (dsh)";
            };
            dsh-mermaid = {
              description = "Zero-dependency native Mermaid SVG renderer plugin bundle for DeepSeek Harness (dsh)";
            };
            dsh-plugin-manager-fast = {
              description = "Async, cached drop-in PluginManager bundle for DeepSeek Harness (dsh)";
              extraBuildInputs = [ pkgs.typescript ];
            };
            dsh-session-switch-fast = {
              description = "Zero-jank session switching plugin bundle for DeepSeek Harness (dsh)";
            };
            dsh-shell = {
              description = "Electron desktop window plugin bundle for DeepSeek Harness (dsh)";
              extraFiles = [ ./plugins/dsh-shell/app/assets/LICENSE ];
              extraLibFiles = [ "runtime.json" ];
              setup = ''
                export DSH_SHELL_VIEWER_BIN="${dsh-shell-viewer}/bin/dsh-shell-viewer"
              '';
              extraInstall = ''
                install -Dm644 plugins/dsh-shell/app/assets/LICENSE "$out/app/assets/LICENSE"
              '';
            };
            dsh-sidebar-enhance = {
              extraFiles = [ ./plugins/_shared/workbench.ts ];
              description = "Two-level extensible left sidebar plugin bundle for DeepSeek Harness (dsh)";
            };
            dsh-subprocess-fast = {
              description = "Non-blocking, cached Linux-scope LocalSubprocessRuntime bundle for DeepSeek Harness (dsh)";
            };
            dsh-workbench = {
              extraFiles = [ ./plugins/_shared/workbench.ts ];
              description = "Per-workspace session and file tabs for DeepSeek Harness (dsh)";
            };
          };
        in
        plugins
        // {
          inherit dsh-shell-viewer;
          dsh = workbenchDsh;
          dsh-stock = dsh;
          dsh-desktop-entry = pkgs.callPackage ./nix/packages/dsh-desktop-entry.nix { dsh = workbenchDsh; };
          default = plugins.dsh-shell;
        }
      );

      apps = forAllSystems (
        {
          system,
          ...
        }:
        let
          desktopEntryPkg = self.packages.${system}.dsh-desktop-entry;
        in
        {
          default = {
            type = "app";
            program = "${desktopEntryPkg}/bin/dsh-desktop";
            meta = desktopEntryPkg.meta;
          };
          dsh-desktop = {
            type = "app";
            program = "${desktopEntryPkg}/bin/dsh-desktop";
            meta = desktopEntryPkg.meta;
          };
        }
      );

      checks = forAllSystems (import ./nix/checks { inherit self; });

      devShells = forAllSystems (
        {
          pkgs,
          system,
          ...
        }:
        let
          selfPkgs = self.packages.${system};
          lobeFileiconAssets = pkgs.callPackage ./nix/packages/lobe-fileicon-assets.nix { };
        in
        {
          default = pkgs.mkShell {
            packages = [
              selfPkgs.dsh
              pkgs.electron
              pkgs.bun
              pkgs.nodejs
              pkgs.typescript
              pkgs.git
            ];
            LOBE_FILEICON_PACKAGE = "${lobeFileiconAssets}";
          };
        }
      );
    };
}
