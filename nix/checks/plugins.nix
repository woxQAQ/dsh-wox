{
  pkgs,
  dsh,
  selfPkgs,
}:
let
  inherit (pkgs) lib;
  repoRoot = ../..;
  lobeFileiconAssets = pkgs.callPackage ../packages/lobe-fileicon-assets.nix { };

  # The isolated plugin checks have no workspace devDependencies. Match bun.lock
  # for tests that render client components with react-dom/server.
  withReact =
    let
      unpack = name: version: hash:
        let
          tarball = pkgs.fetchurl {
            url = "https://registry.npmjs.org/${name}/-/${name}-${version}.tgz";
            inherit hash;
          };
        in
        ''
          mkdir -p ./workspace/node_modules/${name}
          tar -xzf "${tarball}" --strip-components=1 -C ./workspace/node_modules/${name}
        '';
    in
    lib.concatStrings [
      (unpack "react" "19.3.1"
        "sha512-QNhWdt7nrgVWWQG58QuGsAR3jv3Hbe4mb4vz7w2csnHavciZJgda1CPNaldF6eVxv90ud3jUXpKlHL69gO38yw=="
      )
      (unpack "react-dom" "19.3.1"
        "sha512-Y0bARz53lhEC1NMCASs0/j+faB/zqt3R8hpvg1e8+61ZVJ4UL0UdC4cBbXfZMcIuhrfgeILTLe+ZeBCavQPtKQ=="
      )
      (unpack "scheduler" "0.28.0"
        "sha512-juorfCmIkIw8tT+p5BXSm6PJjQF/ycEYmKyzURCIt/RaZIhL+PulbQ9Yu2z1HdOJDdqDTlxA1+xKBmHXJsczAw=="
      )
    ];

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
        # Use the package inputs so shared sources cannot drift between build and test.
        fileset = lib.fileset.unions (
          [
            selfPkgs.${plugin}.pluginFiles
            (pluginDir + "/tests")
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

  dsh-acp-test = mkPluginCheck {
    plugin = "dsh-acp";
    preBuild = withReact;
    verifyComposition = true;
    disabledStockId = "agent-loop";
  };

  dsh-acp-agy-test = mkPluginCheck {
    plugin = "dsh-acp-agy";
    extraFiles = [
      (repoRoot + "/plugins/dsh-acp")
    ];
    verifyComposition = true;
  };

  sidebar-enhance-test = mkPluginCheck {
    plugin = "dsh-sidebar-enhance";
    verifyComposition = true;
    disabledStockId = "ui-sidebar";
  };

  workbench-test = mkPluginCheck {
    plugin = "dsh-workbench";
    extraBuildInputs = [ pkgs.git ];
    preBuild = withReact;
    verifyComposition = true;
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
    preBuild = withReact;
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
    preBuild = withReact;
    verifyComposition = true;
  };

  session-switch-fast-test = mkPluginCheck {
    plugin = "dsh-session-switch-fast";
    verifyComposition = true;
  };
}
