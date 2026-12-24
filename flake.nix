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
          dsh-mermaid = pkgs.callPackage ./nix/packages/dsh-mermaid.nix {
            inherit dsh;
          };
          dsh-file-icons = pkgs.callPackage ./nix/packages/dsh-file-icons.nix {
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
            dsh-mermaid
            dsh-file-icons
            dsh-plugin-manager-fast
            dsh-subprocess-fast
            dsh-diff-fast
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

      checks = forAllSystems (
        {
          pkgs,
          system,
          ...
        }:
        let
          dsh = self.packages.${system}.dsh;
          shellPluginSrc = pkgs.lib.fileset.toSource {
            root = ./plugins/dsh-shell;
            fileset = pkgs.lib.fileset.unions [
              ./plugins/dsh-shell/package.json
              ./plugins/dsh-shell/cordis.patch.yml
              ./plugins/dsh-shell/tsconfig.json
              ./plugins/dsh-shell/icon.svg
              ./plugins/dsh-shell/README.md
              ./plugins/dsh-shell/locale
              ./plugins/dsh-shell/scripts
              ./plugins/dsh-shell/src
              ./plugins/dsh-shell/tests
              ./plugins/dsh-shell/app/package.json
              ./plugins/dsh-shell/app/tsconfig.json
              ./plugins/dsh-shell/app/assets
              ./plugins/dsh-shell/app/src
            ];
          };
          agyAcpSrc = pkgs.lib.fileset.toSource {
            root = ./plugins/dsh-llm-agy-acp;
            fileset = pkgs.lib.fileset.unions [
              ./plugins/dsh-llm-agy-acp/package.json
              ./plugins/dsh-llm-agy-acp/cordis.patch.yml
              ./plugins/dsh-llm-agy-acp/tsconfig.json
              ./plugins/dsh-llm-agy-acp/README.md
              ./plugins/dsh-llm-agy-acp/scripts
              ./plugins/dsh-llm-agy-acp/src
              ./plugins/dsh-llm-agy-acp/tests
            ];
          };
          sidebarEnhanceSrc = pkgs.lib.fileset.toSource {
            root = ./plugins/dsh-sidebar-enhance;
            fileset = pkgs.lib.fileset.unions [
              ./plugins/dsh-sidebar-enhance/package.json
              ./plugins/dsh-sidebar-enhance/cordis.patch.yml
              ./plugins/dsh-sidebar-enhance/tsconfig.json
              ./plugins/dsh-sidebar-enhance/icon.svg
              ./plugins/dsh-sidebar-enhance/README.md
              ./plugins/dsh-sidebar-enhance/locale
              ./plugins/dsh-sidebar-enhance/scripts
              ./plugins/dsh-sidebar-enhance/src
              ./plugins/dsh-sidebar-enhance/tests
            ];
          };
          mermaidSrc = pkgs.lib.fileset.toSource {
            root = ./plugins/dsh-mermaid;
            fileset = pkgs.lib.fileset.unions [
              ./plugins/dsh-mermaid/package.json
              ./plugins/dsh-mermaid/cordis.patch.yml
              ./plugins/dsh-mermaid/tsconfig.json
              ./plugins/dsh-mermaid/icon.svg
              ./plugins/dsh-mermaid/README.md
              ./plugins/dsh-mermaid/locale
              ./plugins/dsh-mermaid/scripts
              ./plugins/dsh-mermaid/src
              ./plugins/dsh-mermaid/tests
            ];
          };
          fileIconsSrc = pkgs.lib.fileset.toSource {
            root = ./plugins/dsh-file-icons;
            fileset = pkgs.lib.fileset.unions [
              ./plugins/dsh-file-icons/package.json
              ./plugins/dsh-file-icons/cordis.patch.yml
              ./plugins/dsh-file-icons/tsconfig.json
              ./plugins/dsh-file-icons/icon.svg
              ./plugins/dsh-file-icons/README.md
              ./plugins/dsh-file-icons/locale
              ./plugins/dsh-file-icons/scripts
              ./plugins/dsh-file-icons/src
              ./plugins/dsh-file-icons/tests
            ];
          };
          pluginManagerFastSrc = pkgs.lib.fileset.toSource {
            root = ./plugins/dsh-plugin-manager-fast;
            fileset = pkgs.lib.fileset.unions [
              ./plugins/dsh-plugin-manager-fast/package.json
              ./plugins/dsh-plugin-manager-fast/cordis.patch.yml
              ./plugins/dsh-plugin-manager-fast/tsconfig.json
              ./plugins/dsh-plugin-manager-fast/README.md
              ./plugins/dsh-plugin-manager-fast/locale
              ./plugins/dsh-plugin-manager-fast/scripts
              ./plugins/dsh-plugin-manager-fast/src
              ./plugins/dsh-plugin-manager-fast/tests
            ];
          };
          subprocessFastSrc = pkgs.lib.fileset.toSource {
            root = ./plugins/dsh-subprocess-fast;
            fileset = pkgs.lib.fileset.unions [
              ./plugins/dsh-subprocess-fast/package.json
              ./plugins/dsh-subprocess-fast/cordis.patch.yml
              ./plugins/dsh-subprocess-fast/tsconfig.json
              ./plugins/dsh-subprocess-fast/README.md
              ./plugins/dsh-subprocess-fast/locale
              ./plugins/dsh-subprocess-fast/scripts
              ./plugins/dsh-subprocess-fast/src
              ./plugins/dsh-subprocess-fast/tests
            ];
          };
          diffFastSrc = pkgs.lib.fileset.toSource {
            root = ./plugins/dsh-diff-fast;
            fileset = pkgs.lib.fileset.unions [
              ./plugins/dsh-diff-fast/package.json
              ./plugins/dsh-diff-fast/cordis.patch.yml
              ./plugins/dsh-diff-fast/tsconfig.json
              ./plugins/dsh-diff-fast/icon.svg
              ./plugins/dsh-diff-fast/README.md
              ./plugins/dsh-diff-fast/locale
              ./plugins/dsh-diff-fast/scripts
              ./plugins/dsh-diff-fast/src
              ./plugins/dsh-diff-fast/tests
            ];
          };
        in
        {
          dsh-shell-test = pkgs.runCommand "dsh-shell-plugin-test" {
            nativeBuildInputs = [
              pkgs.bun
              pkgs.typescript
              pkgs.nodejs
            ];
          } ''
            export HOME="$(mktemp -d)"
            export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
            cp -r "${shellPluginSrc}" ./plugin
            chmod -R u+w ./plugin
            cd ./plugin
            bun scripts/build.ts --check
            bun scripts/build.ts
            bun scripts/test.ts
            test -x "${self.packages.${system}.dsh-shell-viewer}/bin/dsh-shell-viewer"
            test -f "${self.packages.${system}.dsh-shell-viewer}/share/dsh-shell-viewer/dist/main.cjs"
            test -f "${self.packages.${system}.dsh-shell-viewer}/share/dsh-shell-viewer/dist/preload.cjs"
            touch "$out"
          '';

          agy-acp-test = pkgs.runCommand "dsh-llm-agy-acp-test" {
            nativeBuildInputs = [
              pkgs.bun
              pkgs.typescript
            ];
          } ''
            export HOME="$(mktemp -d)"
            export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
            cp -r "${agyAcpSrc}" ./plugin
            chmod -R u+w ./plugin
            cd ./plugin
            bun scripts/build.ts --check
            bun scripts/test.ts
            bun scripts/build.ts
            touch "$out"
          '';

          sidebar-enhance-test = pkgs.runCommand "dsh-sidebar-enhance-test" {
            nativeBuildInputs = [
              pkgs.bun
              pkgs.typescript
              dsh
              pkgs.pnpm
              pkgs.nodejs
            ];
          } ''
            export HOME="$(mktemp -d)"
            export DSH_HOME="$HOME/.dsh"
            export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
            cp -r "${sidebarEnhanceSrc}" ./plugin
            chmod -R u+w ./plugin
            cd ./plugin
            bun scripts/build.ts --check
            bun scripts/build.ts
            bun scripts/test.ts

            # Verify real dsh profile composition disables stock ui-sidebar and mounts sidebar-enhance.
            dsh plugin --profile web add "file:${self.packages.${system}.dsh-sidebar-enhance}"
            dumped="$(dsh --profile web --dump-config)"
            echo "$dumped" | grep -Fq "name: dsh-sidebar-enhance"
            echo "$dumped" | grep -A3 "id: ui-sidebar" | grep -Fq "disabled: true"
            touch "$out"
          '';

          mermaid-test = pkgs.runCommand "dsh-mermaid-test" {
            nativeBuildInputs = [
              pkgs.bun
              pkgs.typescript
              dsh
              pkgs.pnpm
              pkgs.nodejs
            ];
          } ''
            export HOME="$(mktemp -d)"
            export DSH_HOME="$HOME/.dsh"
            export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
            cp -r "${mermaidSrc}" ./plugin
            chmod -R u+w ./plugin
            cd ./plugin
            bun scripts/build.ts --check
            bun scripts/build.ts
            bun scripts/test.ts

            # Verify real dsh profile composition mounts dsh-mermaid cleanly.
            dsh plugin --profile web add "file:${self.packages.${system}.dsh-mermaid}"
            dumped="$(dsh --profile web --dump-config)"
            echo "$dumped" | grep -Fq "name: dsh-mermaid"
            touch "$out"
          '';

          file-icons-test = pkgs.runCommand "dsh-file-icons-test" {
            nativeBuildInputs = [
              pkgs.bun
              pkgs.typescript
              dsh
              pkgs.pnpm
              pkgs.nodejs
            ];
          } ''
            export HOME="$(mktemp -d)"
            export DSH_HOME="$HOME/.dsh"
            export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
            cp -r "${fileIconsSrc}" ./plugin
            chmod -R u+w ./plugin
            cd ./plugin
            bun scripts/build.ts --check
            bun scripts/build.ts
            bun scripts/test.ts

            # Verify real dsh profile composition mounts dsh-file-icons cleanly.
            dsh plugin --profile web add "file:${self.packages.${system}.dsh-file-icons}"
            dumped="$(dsh --profile web --dump-config)"
            echo "$dumped" | grep -Fq "name: dsh-file-icons"
            touch "$out"
          '';

          plugin-manager-fast-test = pkgs.runCommand "dsh-plugin-manager-fast-test" {
            nativeBuildInputs = [
              pkgs.bun
              pkgs.typescript
              dsh
              pkgs.pnpm
              pkgs.nodejs
            ];
          } ''
            export HOME="$(mktemp -d)"
            export DSH_HOME="$HOME/.dsh"
            export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
            cp -r "${pluginManagerFastSrc}" ./plugin
            chmod -R u+w ./plugin
            cd ./plugin
            bun scripts/build.ts --check
            bun scripts/build.ts
            bun scripts/test.ts

            # Verify real dsh profile composition disables stock plugin-manager and mounts dsh-plugin-manager-fast.
            dsh plugin --profile web add "file:${self.packages.${system}.dsh-plugin-manager-fast}"
            dumped="$(dsh --profile web --dump-config)"
            echo "$dumped" | grep -Fq "name: dsh-plugin-manager-fast"
            echo "$dumped" | grep -A3 "id: plugin-manager$" | grep -Fq "disabled: true"
            touch "$out"
          '';

          subprocess-fast-test = pkgs.runCommand "dsh-subprocess-fast-test" {
            nativeBuildInputs = [
              pkgs.bun
              pkgs.typescript
              dsh
              pkgs.pnpm
              pkgs.nodejs
            ];
          } ''
            export HOME="$(mktemp -d)"
            export DSH_HOME="$HOME/.dsh"
            export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
            cp -r "${subprocessFastSrc}" ./plugin
            chmod -R u+w ./plugin
            cd ./plugin
            bun scripts/build.ts --check
            bun scripts/build.ts
            bun scripts/test.ts

            # Verify real dsh profile composition disables stock subprocess and mounts dsh-subprocess-fast.
            dsh plugin --profile web add "file:${self.packages.${system}.dsh-subprocess-fast}"
            dumped="$(dsh --profile web --dump-config)"
            echo "$dumped" | grep -Fq "name: dsh-subprocess-fast"
            echo "$dumped" | grep -A3 "id: subprocess$" | grep -Fq "disabled: true"
            touch "$out"
          '';

          diff-fast-test = pkgs.runCommand "dsh-diff-fast-test" {
            nativeBuildInputs = [
              pkgs.bun
              pkgs.typescript
              dsh
              pkgs.pnpm
              pkgs.nodejs
            ];
          } ''
            export HOME="$(mktemp -d)"
            export DSH_HOME="$HOME/.dsh"
            export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
            cp -r "${diffFastSrc}" ./plugin
            chmod -R u+w ./plugin
            cd ./plugin
            bun scripts/build.ts --check
            bun scripts/build.ts
            bun scripts/test.ts

            # Verify real dsh profile composition mounts dsh-diff-fast cleanly.
            dsh plugin --profile web add "file:${self.packages.${system}.dsh-diff-fast}"
            dumped="$(dsh --profile web --dump-config)"
            echo "$dumped" | grep -Fq "name: dsh-diff-fast"
            touch "$out"
          '';

          hm-module-test =
            let
              hmLib = pkgs.lib.extend (
                _: _: {
                  hm.dag.entryAfter = after: data: { inherit after data; };
                }
              );
              evalResult = hmLib.evalModules {
                specialArgs = { inherit pkgs; };
                modules = [
                  (
                    { lib, ... }:
                    {
                      options.home = {
                        homeDirectory = lib.mkOption {
                          type = lib.types.str;
                          default = "/tmp/test-home";
                        };
                        packages = lib.mkOption {
                          type = lib.types.listOf lib.types.package;
                          default = [ ];
                        };
                        sessionVariables = lib.mkOption {
                          type = lib.types.attrsOf lib.types.str;
                          default = { };
                        };
                        activation = lib.mkOption {
                          type = lib.types.attrsOf lib.types.anything;
                          default = { };
                        };
                      };
                    }
                  )
                  self.homeManagerModules.default
                  {
                    programs.dsh-wox = {
                      enable = true;
                      desktopEntry.enable = true;
                      profiles.web.plugins = [
                        self.packages.${system}.dsh-shell
                        self.packages.${system}.dsh-llm-agy-acp
                      ];
                    };
                  }
                ];
              };
              evaluatedPkgCount = builtins.length evalResult.config.home.packages;
              hasActivation = builtins.hasAttr "dshWoxPlugins" evalResult.config.home.activation;
            in
            assert evaluatedPkgCount == 2;
            assert hasActivation;
            pkgs.runCommand "dsh-wox-hm-module-test" {
              nativeBuildInputs = [
                dsh
                pkgs.pnpm
                pkgs.nodejs
              ];
            } ''
              export HOME="$(mktemp -d)"
              export DSH_HOME="$HOME/.dsh"
              shell_plugin="${self.packages.${system}.dsh-shell}"
              agy_v1="${self.packages.${system}.dsh-llm-agy-acp}"
              agy_v2="$HOME/agy-v2"
              manual_plugin="$HOME/manual-plugin"

              cp -r "$agy_v1" "$agy_v2"
              chmod -R u+w "$agy_v2"

              mkdir -p "$manual_plugin/lib"
              cat > "$manual_plugin/package.json" <<'EOF'
              {"name":"dsh-manual-dummy","version":"0.1.0","type":"module","main":"lib/index.js","dsh":{"bundle":{"patch":"./cordis.patch.yml"}}}
              EOF
              cat > "$manual_plugin/cordis.patch.yml" <<'EOF'
              - insert:
                  - id: manual-dummy
                    name: dsh-manual-dummy
              EOF
              cat > "$manual_plugin/lib/index.js" <<'EOF'
              export const name = 'manual-dummy'; export function apply() {}
              EOF

              # 1. Dry-run must not mutate DSH_HOME.
              cat > "$HOME/m1.json" <<EOF
              {"homeDir":"$DSH_HOME","profiles":{"web":{"pruneRemoved":true,"plugins":["file:$shell_plugin","file:$agy_v1"]}}}
              EOF
              node "${./nix/modules/sync-plugins.mjs}" --dry-run "${dsh}/bin/dsh" "$HOME/m1.json"
              test ! -e "$DSH_HOME/profiles/web/package.json"

              # 2. Real install puts both plugins in Layer 1 and records managed manifest.
              node "${./nix/modules/sync-plugins.mjs}" "${dsh}/bin/dsh" "$HOME/m1.json"
              grep -Fq "file:$shell_plugin" "$DSH_HOME/profiles/web/package.json"
              grep -Fq "file:$agy_v1" "$DSH_HOME/profiles/web/package.json"
              grep -Fq '"dsh-shell"' "$DSH_HOME/profiles/web/.dsh-wox-managed.json"
              grep -Fq '"dsh-llm-agy-acp"' "$DSH_HOME/profiles/web/.dsh-wox-managed.json"

              # 2b. Verify dsh composes the profile cleanly with dsh-shell overriding web-runtime.openBrowser.
              dumped="$(dsh --profile web --dump-config)"
              echo "$dumped" | grep -Fq "name: dsh-shell"
              echo "$dumped" | grep -Fq "openBrowser: false"

              # 2c. Boot real dsh and verify dsh-shell activates with no Cordis errors,
              # forwards the authenticated URL over env, and exits cleanly via appExit(0).
              cat > "$HOME/fake-viewer.mjs" <<'EOF'
              import { writeFileSync } from 'node:fs'
              writeFileSync(process.argv[2], JSON.stringify({
                url: process.env.DSH_SHELL_URL ?? null,
                profile: process.env.DSH_SHELL_PROFILE ?? null,
              }))
              process.exit(0)
              EOF
              cat > "$DSH_HOME/profiles/web/cordis.patch.yml" <<EOF
              - id: native-shell
                config:
                  open: true
                  exitOnClose: true
                  command: ${pkgs.nodejs}/bin/node
                  args:
                    - "$HOME/fake-viewer.mjs"
                    - "$HOME/viewer-report.json"
              - id: llm-agy-acp
                config:
                  warmup: false
              EOF
              boot_log="$HOME/dsh-boot.log"
              timeout 20s dsh --profile web --port 0 >"$boot_log" 2>&1
              cat "$boot_log"
              ! grep -Fq "did not activate" "$boot_log"
              grep -Fq '"profile":"web"' "$HOME/viewer-report.json"
              grep -Eq '"url":"http://127\.0\.0\.1:[0-9]+/\?token=[^"]+"' "$HOME/viewer-report.json"
              rm -f "$DSH_HOME/profiles/web/cordis.patch.yml"

              # 3. Idempotent re-run leaves package.json unchanged.
              before="$(cat "$DSH_HOME/profiles/web/package.json")"
              node "${./nix/modules/sync-plugins.mjs}" "${dsh}/bin/dsh" "$HOME/m1.json"
              test "$before" = "$(cat "$DSH_HOME/profiles/web/package.json")"

              # 4. Simulate manual plugin + user settings, then upgrade managed plugin.
              dsh plugin --profile web add "file:$manual_plugin"
              cat > "$DSH_HOME/profiles/web/cordis.patch.yml" <<'EOF'
              - id: llm-agy-acp
                config:
                  displayName: My Agy
              EOF
              cat > "$HOME/m2.json" <<EOF
              {"homeDir":"$DSH_HOME","profiles":{"web":{"pruneRemoved":true,"plugins":["file:$shell_plugin","file:$agy_v2"]}}}
              EOF
              node "${./nix/modules/sync-plugins.mjs}" "${dsh}/bin/dsh" "$HOME/m2.json"
              grep -Fq "file:$shell_plugin" "$DSH_HOME/profiles/web/package.json"
              grep -Fq "file:$agy_v2" "$DSH_HOME/profiles/web/package.json"
              grep -Fq "dsh-manual-dummy" "$DSH_HOME/profiles/web/package.json"
              grep -Fq "My Agy" "$DSH_HOME/profiles/web/cordis.patch.yml"

              # 5. Pruning removes managed plugins while preserving manual plugin and user settings.
              cat > "$HOME/m3.json" <<EOF
              {"homeDir":"$DSH_HOME","profiles":{"web":{"pruneRemoved":true,"plugins":[]}}}
              EOF
              node "${./nix/modules/sync-plugins.mjs}" "${dsh}/bin/dsh" "$HOME/m3.json"
              ! grep -Fq "dsh-shell" "$DSH_HOME/profiles/web/package.json"
              ! grep -Fq "dsh-llm-agy-acp" "$DSH_HOME/profiles/web/package.json"
              grep -Fq "dsh-manual-dummy" "$DSH_HOME/profiles/web/package.json"
              grep -Fq "My Agy" "$DSH_HOME/profiles/web/cordis.patch.yml"

              touch "$out"
            '';
        }
      );

      devShells = forAllSystems (
        {
          pkgs,
          system,
          ...
        }:
        let
          selfPkgs = self.packages.${system};
        in
        {
          default = pkgs.mkShell {
            packages = [
              selfPkgs.dsh
              pkgs.electron
              pkgs.bun
              pkgs.typescript
              pkgs.just
              pkgs.git
            ];
          };
        }
      );
    };
}
