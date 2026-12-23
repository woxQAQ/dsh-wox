{
  lib,
  stdenvNoCC,
  bun,
  typescript,
  dsh,
}:

let
  pluginSrc = lib.fileset.toSource {
    root = ../../plugins/dsh-plugin-manager-fast;
    fileset = lib.fileset.unions [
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
    bun scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a package.json cordis.patch.yml README.md locale "$out/"
    cp -a lib/index.js lib/index.js.map "$out/lib/"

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
