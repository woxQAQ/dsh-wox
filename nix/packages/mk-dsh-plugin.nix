{
  lib,
  stdenvNoCC,
  bun,
  dsh,
  supportedSystems,
}:
pname:
{
  description,
  extraBuildInputs ? [ ],
  extraLibFiles ? [ ],
  extraFiles ? [ ],
  setup ? "",
  extraInstall ? "",
}:
let
  dir = ../../plugins + "/${pname}";
  manifest = lib.importJSON (dir + "/package.json");
  rootFiles = [
    "package.json"
    "cordis.patch.yml"
  ]
  ++ lib.optional (builtins.pathExists (dir + "/icon.svg")) "icon.svg"
  ++ [ "README.md" ]
  ++ lib.optional (builtins.pathExists (dir + "/locale")) "locale";
  libFiles = [
    "index.js"
    "index.js.map"
  ]
  ++ lib.optional (manifest.dsh ? client) "client.js"
  ++ extraLibFiles;
  paths = prefix: lib.concatMapStringsSep " " (file: "plugins/${pname}/${prefix}${file}");
  pluginFiles = lib.fileset.unions (
    [
      ../../package.json
      ../../scripts/peers.ts
      ../../scripts/plugin-toolchain.ts
    ]
    ++ map (file: dir + "/${file}") (
      rootFiles
      ++ [
        "tsconfig.json"
        "scripts"
        "src"
      ]
    )
    ++ extraFiles
  );
in
assert manifest.name == pname;
stdenvNoCC.mkDerivation {
  inherit pname;
  inherit (manifest) version;
  passthru = { inherit pluginFiles; };
  src = lib.fileset.toSource {
    root = ../..;
    fileset = pluginFiles;
  };
  nativeBuildInputs = [ bun ] ++ extraBuildInputs;
  dontConfigure = true;
  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export DSH_NODE_MODULES="${dsh}/lib/node_modules/@deepseek-ai/dsh/node_modules"
    ${setup}bun plugins/${pname}/scripts/build.ts

    runHook postBuild
  '';
  installPhase = ''
    runHook preInstall

    mkdir -p "$out/lib"
    ${extraInstall}cp -a ${paths "" rootFiles} "$out/"
    cp -a ${paths "lib/" libFiles} "$out/lib/"

    runHook postInstall
  '';
  meta = {
    inherit description;
    license =
      {
        "Apache-2.0" = lib.licenses.asl20;
        MIT = lib.licenses.mit;
      }
      .${manifest.license};
    platforms = supportedSystems;
  };
}
