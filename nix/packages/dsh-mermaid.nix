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
      ../../plugins/dsh-mermaid/package.json
      ../../plugins/dsh-mermaid/cordis.patch.yml
      ../../plugins/dsh-mermaid/tsconfig.json
      ../../plugins/dsh-mermaid/icon.svg
      ../../plugins/dsh-mermaid/README.md
      ../../plugins/dsh-mermaid/locale
      ../../plugins/dsh-mermaid/scripts
      ../../plugins/dsh-mermaid/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-mermaid";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-mermaid/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-mermaid/package.json plugins/dsh-mermaid/cordis.patch.yml plugins/dsh-mermaid/icon.svg plugins/dsh-mermaid/README.md plugins/dsh-mermaid/locale "$out/"
    cp -a plugins/dsh-mermaid/lib/index.js plugins/dsh-mermaid/lib/index.js.map plugins/dsh-mermaid/lib/client.js "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "Zero-dependency native Mermaid SVG renderer plugin bundle for DeepSeek Harness (dsh)";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
