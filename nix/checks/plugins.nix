{
  pkgs,
  dsh,
  selfPkgs,
}:
let
  inherit (pkgs) lib;
  repoRoot = ../..;
  lobeFileiconAssets = pkgs.callPackage ../packages/lobe-fileicon-assets.nix { };

  mkPluginCheck =
    {
      plugin,
      drvName ? "${plugin}-test",
      extraFiles ? [ ],
      extraBuildInputs ? [ ],
      preBuild ? "",
      verifyComposition ? false,
      disabledStockId ? null,
      postTest ? "",
    }:
    let
      pluginDir = repoRoot + "/plugins/${plugin}";
      src = lib.fileset.toSource {
        root = repoRoot;
        fileset = lib.fileset.unions (
          [
            (repoRoot + "/package.json")
            (repoRoot + "/scripts/peers.ts")
            (repoRoot + "/scripts/plugin-toolchain.ts")
            (pluginDir + "/package.json")
            (pluginDir + "/cordis.patch.yml")
            (pluginDir + "/tsconfig.json")
            (pluginDir + "/README.md")
            (pluginDir + "/scripts")
            (pluginDir + "/src")
            (pluginDir + "/tests")
            (lib.fileset.maybeMissing (pluginDir + "/icon.svg"))
            (lib.fileset.maybeMissing (pluginDir + "/locale"))
          ]
          ++ extraFiles
        );
      };
    in
    pkgs.runCommand drvName {
      nativeBuildInputs = [
        pkgs.bun
      ]
      ++ lib.optionals verifyComposition [
        dsh
        pkgs.pnpm
        pkgs.nodejs
      ]
      ++ extraBuildInputs;
    } ''
      export HOME="$(mktemp -d)"
      export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
      cp -r "${src}" ./workspace
      chmod -R u+w ./workspace
      ${preBuild}
      cd ./workspace/plugins/${plugin}
      bun scripts/build.ts
      bun scripts/test.ts
      ${lib.optionalString verifyComposition ''
        export DSH_HOME="$HOME/.dsh"
        dsh plugin --profile web add "file:${selfPkgs.${plugin}}"
        dsh --profile web --dump-config > "$HOME/dumped-config.yml"
        grep -Fq "name: ${plugin}" "$HOME/dumped-config.yml"
        ${lib.optionalString (disabledStockId != null) ''
          grep -A3 "id: ${disabledStockId}" "$HOME/dumped-config.yml" > "$HOME/stock-block.yml"
          grep -Fq "disabled: true" "$HOME/stock-block.yml"
        ''}
      ''}
      ${postTest}
      touch "$out"
    '';
in
{
  dsh-shell-test = mkPluginCheck {
    plugin = "dsh-shell";
    drvName = "dsh-shell-plugin-test";
    extraBuildInputs = [ pkgs.nodejs ];
    extraFiles = [
      (repoRoot + "/plugins/dsh-shell/app/package.json")
      (repoRoot + "/plugins/dsh-shell/app/tsconfig.json")
      (repoRoot + "/plugins/dsh-shell/app/assets")
      (repoRoot + "/plugins/dsh-shell/app/src")
    ];
    postTest = ''
      test -x "${selfPkgs.dsh-shell-viewer}/bin/dsh-shell-viewer"
      test -f "${selfPkgs.dsh-shell-viewer}/share/dsh-shell-viewer/dist/main.cjs"
      test -f "${selfPkgs.dsh-shell-viewer}/share/dsh-shell-viewer/dist/preload.cjs"
      for asset in icon.png icon-macos.png LICENSE; do
        cmp "app/assets/$asset" "${selfPkgs.dsh-shell-viewer}/share/dsh-shell-viewer/assets/$asset"
      done
      ${lib.optionalString pkgs.stdenv.hostPlatform.isLinux ''
        entry="${selfPkgs.dsh-desktop-entry}/share"
        id=dev.woxqaq.dsh
        cmp icon.svg "$entry/icons/hicolor/scalable/apps/$id.svg"
        grep -Fxq "Icon=$id" "$entry/applications/$id.desktop"
        grep -Fxq "StartupWMClass=$id" "$entry/applications/$id.desktop"
        grep -Fq -- "--class=$id\"" "${selfPkgs.dsh-shell-viewer}/bin/dsh-shell-viewer"
      ''}
    '';
  };

  agy-acp-test = mkPluginCheck {
    plugin = "dsh-llm-agy-acp";
  };

  sidebar-enhance-test = mkPluginCheck {
    plugin = "dsh-sidebar-enhance";
    verifyComposition = true;
    disabledStockId = "ui-sidebar";
  };

  code-browser-test = mkPluginCheck {
    plugin = "dsh-code-browser";
    extraBuildInputs = [ pkgs.git ];
    verifyComposition = true;
  };

  mermaid-test = mkPluginCheck {
    plugin = "dsh-mermaid";
    verifyComposition = true;
  };

  file-icons-test = mkPluginCheck {
    plugin = "dsh-file-icons";
    preBuild = ''
      mkdir -p ./workspace/node_modules/@lobehub
      ln -s "${lobeFileiconAssets}" ./workspace/node_modules/@lobehub/assets-fileicon
    '';
    verifyComposition = true;
  };

  composer-markdown-test = mkPluginCheck {
    plugin = "dsh-composer-markdown";
    verifyComposition = true;
  };

  file-picker-test = mkPluginCheck {
    plugin = "dsh-file-picker";
    verifyComposition = true;
  };

  fonts-test = mkPluginCheck {
    plugin = "dsh-fonts";
    verifyComposition = true;
  };

  plugin-manager-fast-test = mkPluginCheck {
    plugin = "dsh-plugin-manager-fast";
    extraBuildInputs = [ pkgs.typescript ];
    verifyComposition = true;
    disabledStockId = "plugin-manager$";
  };

  subprocess-fast-test = mkPluginCheck {
    plugin = "dsh-subprocess-fast";
    verifyComposition = true;
    disabledStockId = "subprocess$";
  };

  diff-fast-test = mkPluginCheck {
    plugin = "dsh-diff-fast";
    verifyComposition = true;
  };

  session-switch-fast-test = mkPluginCheck {
    plugin = "dsh-session-switch-fast";
    verifyComposition = true;
  };
}
