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
      ../../plugins/dsh-file-picker/package.json
      ../../plugins/dsh-file-picker/cordis.patch.yml
      ../../plugins/dsh-file-picker/tsconfig.json
      ../../plugins/dsh-file-picker/icon.svg
      ../../plugins/dsh-file-picker/README.md
      ../../plugins/dsh-file-picker/locale
      ../../plugins/dsh-file-picker/scripts
      ../../plugins/dsh-file-picker/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-file-picker";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-file-picker/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-file-picker/package.json plugins/dsh-file-picker/cordis.patch.yml plugins/dsh-file-picker/icon.svg plugins/dsh-file-picker/README.md plugins/dsh-file-picker/locale "$out/"
    cp -a plugins/dsh-file-picker/lib/index.js plugins/dsh-file-picker/lib/index.js.map plugins/dsh-file-picker/lib/client.js "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "In-app Miller-column composer file picker for DeepSeek Harness (dsh)";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
