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
      ../../plugins/dsh-sidebar-enhance/package.json
      ../../plugins/dsh-sidebar-enhance/cordis.patch.yml
      ../../plugins/dsh-sidebar-enhance/tsconfig.json
      ../../plugins/dsh-sidebar-enhance/icon.svg
      ../../plugins/dsh-sidebar-enhance/README.md
      ../../plugins/dsh-sidebar-enhance/locale
      ../../plugins/dsh-sidebar-enhance/scripts
      ../../plugins/dsh-sidebar-enhance/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-sidebar-enhance";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-sidebar-enhance/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-sidebar-enhance/package.json plugins/dsh-sidebar-enhance/cordis.patch.yml plugins/dsh-sidebar-enhance/icon.svg plugins/dsh-sidebar-enhance/README.md plugins/dsh-sidebar-enhance/locale "$out/"
    cp -a plugins/dsh-sidebar-enhance/lib/index.js plugins/dsh-sidebar-enhance/lib/index.js.map plugins/dsh-sidebar-enhance/lib/client.js "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "Two-level extensible left sidebar plugin bundle for DeepSeek Harness (dsh)";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
