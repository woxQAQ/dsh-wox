{
  lib,
  stdenvNoCC,
  bun,
  dsh,
}:

let
  pluginSrc = lib.fileset.toSource {
    root = ../../plugins/dsh-file-icons;
    fileset = lib.fileset.unions [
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
    bun scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a package.json cordis.patch.yml icon.svg README.md locale "$out/"
    cp -a lib/index.js lib/index.js.map lib/client.js "$out/lib/"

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
