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
      ../../plugins/dsh-diff-fast/package.json
      ../../plugins/dsh-diff-fast/cordis.patch.yml
      ../../plugins/dsh-diff-fast/tsconfig.json
      ../../plugins/dsh-diff-fast/icon.svg
      ../../plugins/dsh-diff-fast/README.md
      ../../plugins/dsh-diff-fast/locale
      ../../plugins/dsh-diff-fast/scripts
      ../../plugins/dsh-diff-fast/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-diff-fast";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-diff-fast/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-diff-fast/package.json plugins/dsh-diff-fast/cordis.patch.yml plugins/dsh-diff-fast/icon.svg plugins/dsh-diff-fast/README.md plugins/dsh-diff-fast/locale "$out/"
    cp -a plugins/dsh-diff-fast/lib/index.js plugins/dsh-diff-fast/lib/index.js.map plugins/dsh-diff-fast/lib/client.js "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "Virtualized, non-blocking diff viewer plugin bundle for DeepSeek Harness (dsh)";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
