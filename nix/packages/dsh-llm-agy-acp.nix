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
      ../../plugins/dsh-llm-agy-acp/package.json
      ../../plugins/dsh-llm-agy-acp/cordis.patch.yml
      ../../plugins/dsh-llm-agy-acp/tsconfig.json
      ../../plugins/dsh-llm-agy-acp/README.md
      ../../plugins/dsh-llm-agy-acp/scripts
      ../../plugins/dsh-llm-agy-acp/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-llm-agy-acp";
  version = "0.1.0";

  src = pluginSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    bun plugins/dsh-llm-agy-acp/scripts/build.ts

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    cp -a plugins/dsh-llm-agy-acp/package.json plugins/dsh-llm-agy-acp/cordis.patch.yml plugins/dsh-llm-agy-acp/README.md "$out/"
    cp -a plugins/dsh-llm-agy-acp/lib/index.js plugins/dsh-llm-agy-acp/lib/index.js.map plugins/dsh-llm-agy-acp/lib/client.js "$out/lib/"

    runHook postInstall
  '';

  meta = {
    description = "Minimal DeepSeek Harness LLM provider driving local agy acp from PATH";
    license = lib.licenses.asl20;
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
