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
      ../../plugins/dsh-code-browser/package.json
      ../../plugins/dsh-code-browser/cordis.patch.yml
      ../../plugins/dsh-code-browser/tsconfig.json
      ../../plugins/dsh-code-browser/icon.svg
      ../../plugins/dsh-code-browser/README.md
      ../../plugins/dsh-code-browser/locale
      ../../plugins/dsh-code-browser/scripts
      ../../plugins/dsh-code-browser/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-code-browser";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-code-browser/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-code-browser/package.json plugins/dsh-code-browser/cordis.patch.yml plugins/dsh-code-browser/icon.svg plugins/dsh-code-browser/README.md plugins/dsh-code-browser/locale "$out/"
    cp -a plugins/dsh-code-browser/lib/index.js plugins/dsh-code-browser/lib/index.js.map plugins/dsh-code-browser/lib/client.js "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "VS Code-style read-only IDE file browser with stdio LSP navigation for DeepSeek Harness (dsh)";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
