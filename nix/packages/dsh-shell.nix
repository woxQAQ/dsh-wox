{
  lib,
  stdenvNoCC,
  bun,
  dsh,
  dsh-shell-viewer,
}:

let
  pluginSrc = lib.fileset.toSource {
    root = ../../plugins/dsh-shell;
    fileset = lib.fileset.unions [
      ../../plugins/dsh-shell/package.json
      ../../plugins/dsh-shell/cordis.patch.yml
      ../../plugins/dsh-shell/tsconfig.json
      ../../plugins/dsh-shell/icon.svg
      ../../plugins/dsh-shell/README.md
      ../../plugins/dsh-shell/locale
      ../../plugins/dsh-shell/scripts
      ../../plugins/dsh-shell/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-shell";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    export DSH_SHELL_VIEWER_BIN="${dsh-shell-viewer}/bin/dsh-shell-viewer"
    bun scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a package.json cordis.patch.yml icon.svg README.md locale "$out/"
    cp -a lib/index.js lib/index.js.map lib/runtime.json "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "Native Shell (nsh) desktop window plugin bundle for DeepSeek Harness (dsh)";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
