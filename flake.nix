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
          dsh-llm-agy-acp = pkgs.callPackage ./nix/packages/dsh-llm-agy-acp.nix {
            inherit dsh;
          };
          dsh-sidebar-enhance = pkgs.callPackage ./nix/packages/dsh-sidebar-enhance.nix {
            inherit dsh;
          };
          dsh-code-browser = pkgs.callPackage ./nix/packages/dsh-code-browser.nix {
            inherit dsh;
          };
          dsh-mermaid = pkgs.callPackage ./nix/packages/dsh-mermaid.nix {
            inherit dsh;
          };
          dsh-file-icons = pkgs.callPackage ./nix/packages/dsh-file-icons.nix {
            inherit dsh;
          };
          dsh-composer-markdown = pkgs.callPackage ./nix/packages/dsh-composer-markdown.nix {
            inherit dsh;
          };
          dsh-file-picker = pkgs.callPackage ./nix/packages/dsh-file-picker.nix {
            inherit dsh;
          };
          dsh-fonts = pkgs.callPackage ./nix/packages/dsh-fonts.nix {
            inherit dsh;
          };
          dsh-plugin-manager-fast = pkgs.callPackage ./nix/packages/dsh-plugin-manager-fast.nix {
            inherit dsh;
          };
          dsh-subprocess-fast = pkgs.callPackage ./nix/packages/dsh-subprocess-fast.nix {
            inherit dsh;
          };
          dsh-diff-fast = pkgs.callPackage ./nix/packages/dsh-diff-fast.nix {
            inherit dsh;
          };
          dsh-session-switch-fast = pkgs.callPackage ./nix/packages/dsh-session-switch-fast.nix {
            inherit dsh;
          };
          dsh-shell-viewer = pkgs.callPackage ./nix/packages/dsh-shell-viewer.nix { };
          dsh-shell = pkgs.callPackage ./nix/packages/dsh-shell.nix {
            inherit dsh dsh-shell-viewer;
          };
          dsh-desktop-entry = pkgs.callPackage ./nix/packages/dsh-desktop-entry.nix {
            inherit dsh;
          };
        in
        {
          inherit
            dsh
            dsh-shell
            dsh-shell-viewer
            dsh-desktop-entry
            dsh-llm-agy-acp
            dsh-sidebar-enhance
            dsh-code-browser
            dsh-mermaid
            dsh-file-icons
            dsh-file-picker
            dsh-composer-markdown
            dsh-fonts
            dsh-plugin-manager-fast
            dsh-subprocess-fast
            dsh-diff-fast
            dsh-session-switch-fast
            ;
          default = dsh-shell;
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
