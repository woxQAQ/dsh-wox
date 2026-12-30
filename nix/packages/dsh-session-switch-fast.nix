{
  lib,
  stdenvNoCC,
  bun,
  dsh,
}:

let
  pluginSrc = lib.fileset.toSource {
    root = ../..;
    fileset = lib.fileset.unions [
      ../../package.json
      ../../scripts/peers.ts
      ../../scripts/plugin-toolchain.ts
      ../../plugins/dsh-session-switch-fast/package.json
      ../../plugins/dsh-session-switch-fast/cordis.patch.yml
      ../../plugins/dsh-session-switch-fast/tsconfig.json
      ../../plugins/dsh-session-switch-fast/icon.svg
      ../../plugins/dsh-session-switch-fast/README.md
      ../../plugins/dsh-session-switch-fast/locale
      ../../plugins/dsh-session-switch-fast/scripts
      ../../plugins/dsh-session-switch-fast/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-session-switch-fast";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-session-switch-fast/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-session-switch-fast/package.json plugins/dsh-session-switch-fast/cordis.patch.yml plugins/dsh-session-switch-fast/icon.svg plugins/dsh-session-switch-fast/README.md plugins/dsh-session-switch-fast/locale "$out/"
    cp -a plugins/dsh-session-switch-fast/lib/index.js plugins/dsh-session-switch-fast/lib/index.js.map plugins/dsh-session-switch-fast/lib/client.js "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "Zero-jank session switching plugin bundle for DeepSeek Harness (dsh)";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
