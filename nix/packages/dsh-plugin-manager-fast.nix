{
  lib,
  stdenvNoCC,
  bun,
  typescript,
  dsh,
}:

let
  pluginSrc = lib.fileset.toSource {
    root = ../..;
    fileset = lib.fileset.unions [
      ../../package.json
      ../../scripts/peers.ts
      ../../scripts/plugin-toolchain.ts
      ../../plugins/dsh-plugin-manager-fast/package.json
      ../../plugins/dsh-plugin-manager-fast/cordis.patch.yml
      ../../plugins/dsh-plugin-manager-fast/tsconfig.json
      ../../plugins/dsh-plugin-manager-fast/README.md
      ../../plugins/dsh-plugin-manager-fast/locale
      ../../plugins/dsh-plugin-manager-fast/scripts
      ../../plugins/dsh-plugin-manager-fast/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-plugin-manager-fast";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [
    bun
    typescript
  ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-plugin-manager-fast/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-plugin-manager-fast/package.json plugins/dsh-plugin-manager-fast/cordis.patch.yml plugins/dsh-plugin-manager-fast/README.md plugins/dsh-plugin-manager-fast/locale "$out/"
    cp -a plugins/dsh-plugin-manager-fast/lib/index.js plugins/dsh-plugin-manager-fast/lib/index.js.map "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "Async, cached drop-in PluginManager bundle for DeepSeek Harness (dsh)";
    license = lib.licenses.mit;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
