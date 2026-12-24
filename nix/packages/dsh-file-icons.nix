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
      ../../plugins/dsh-file-icons/package.json
      ../../plugins/dsh-file-icons/cordis.patch.yml
      ../../plugins/dsh-file-icons/tsconfig.json
      ../../plugins/dsh-file-icons/icon.svg
      ../../plugins/dsh-file-icons/README.md
      ../../plugins/dsh-file-icons/locale
      ../../plugins/dsh-file-icons/scripts
      ../../plugins/dsh-file-icons/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-file-icons";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-file-icons/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-file-icons/package.json plugins/dsh-file-icons/cordis.patch.yml plugins/dsh-file-icons/icon.svg plugins/dsh-file-icons/README.md plugins/dsh-file-icons/locale "$out/"
    cp -a plugins/dsh-file-icons/lib/index.js plugins/dsh-file-icons/lib/index.js.map plugins/dsh-file-icons/lib/client.js "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "Extensible Nix and Justfile file-type icon plugin bundle for DeepSeek Harness (dsh)";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
