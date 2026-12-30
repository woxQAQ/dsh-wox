{
  lib,
  stdenvNoCC,
  bun,
  dsh,
  dsh-shell-viewer,
}:

let
  pluginSrc = lib.fileset.toSource {
    root = ../..;
    fileset = lib.fileset.unions [
      ../../package.json
      ../../scripts/peers.ts
      ../../scripts/plugin-toolchain.ts
      ../../plugins/dsh-shell/package.json
      ../../plugins/dsh-shell/cordis.patch.yml
      ../../plugins/dsh-shell/tsconfig.json
      ../../plugins/dsh-shell/icon.svg
      ../../plugins/dsh-shell/app/assets/LICENSE
      ../../plugins/dsh-shell/README.md
      ../../plugins/dsh-shell/locale
      ../../plugins/dsh-shell/scripts
      ../../plugins/dsh-shell/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-shell";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    export DSH_SHELL_VIEWER_BIN="${dsh-shell-viewer}/bin/dsh-shell-viewer"
    bun plugins/dsh-shell/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    install -Dm644 plugins/dsh-shell/app/assets/LICENSE "$out/app/assets/LICENSE"
    cp -a plugins/dsh-shell/package.json plugins/dsh-shell/cordis.patch.yml plugins/dsh-shell/icon.svg plugins/dsh-shell/README.md plugins/dsh-shell/locale "$out/"
    cp -a plugins/dsh-shell/lib/index.js plugins/dsh-shell/lib/index.js.map plugins/dsh-shell/lib/runtime.json "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "Electron desktop window plugin bundle for DeepSeek Harness (dsh)";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
