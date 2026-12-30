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
      ../../plugins/dsh-fonts/package.json
      ../../plugins/dsh-fonts/cordis.patch.yml
      ../../plugins/dsh-fonts/tsconfig.json
      ../../plugins/dsh-fonts/icon.svg
      ../../plugins/dsh-fonts/README.md
      ../../plugins/dsh-fonts/locale
      ../../plugins/dsh-fonts/scripts
      ../../plugins/dsh-fonts/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-fonts";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-fonts/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-fonts/package.json plugins/dsh-fonts/cordis.patch.yml plugins/dsh-fonts/icon.svg plugins/dsh-fonts/README.md plugins/dsh-fonts/locale "$out/"
    cp -a plugins/dsh-fonts/lib/index.js plugins/dsh-fonts/lib/index.js.map plugins/dsh-fonts/lib/client.js "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "System font picker, monospace-only code/terminal filtering, and independent UI font settings for DeepSeek Harness (dsh)";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
