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
      ../../plugins/dsh-subprocess-fast/package.json
      ../../plugins/dsh-subprocess-fast/cordis.patch.yml
      ../../plugins/dsh-subprocess-fast/tsconfig.json
      ../../plugins/dsh-subprocess-fast/README.md
      ../../plugins/dsh-subprocess-fast/locale
      ../../plugins/dsh-subprocess-fast/scripts
      ../../plugins/dsh-subprocess-fast/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-subprocess-fast";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-subprocess-fast/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-subprocess-fast/package.json plugins/dsh-subprocess-fast/cordis.patch.yml plugins/dsh-subprocess-fast/README.md plugins/dsh-subprocess-fast/locale "$out/"
    cp -a plugins/dsh-subprocess-fast/lib/index.js plugins/dsh-subprocess-fast/lib/index.js.map "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "Non-blocking, cached Linux-scope LocalSubprocessRuntime bundle for DeepSeek Harness (dsh)";
    license = lib.licenses.mit;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
