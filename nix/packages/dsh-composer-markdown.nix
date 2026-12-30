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
      ../../plugins/dsh-composer-markdown/package.json
      ../../plugins/dsh-composer-markdown/cordis.patch.yml
      ../../plugins/dsh-composer-markdown/tsconfig.json
      ../../plugins/dsh-composer-markdown/icon.svg
      ../../plugins/dsh-composer-markdown/README.md
      ../../plugins/dsh-composer-markdown/locale
      ../../plugins/dsh-composer-markdown/scripts
      ../../plugins/dsh-composer-markdown/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-composer-markdown";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-composer-markdown/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-composer-markdown/package.json plugins/dsh-composer-markdown/cordis.patch.yml plugins/dsh-composer-markdown/icon.svg plugins/dsh-composer-markdown/README.md plugins/dsh-composer-markdown/locale "$out/"
    cp -a plugins/dsh-composer-markdown/lib/index.js plugins/dsh-composer-markdown/lib/index.js.map plugins/dsh-composer-markdown/lib/client.js "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "Inline Markdown editing for DeepSeek Harness (dsh)";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
