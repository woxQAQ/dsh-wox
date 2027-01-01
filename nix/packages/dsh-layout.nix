{ runCommand, bun, upstream }:

# Rebuild only the client layout entry. Keep the upstream runner, Node version,
# and dependency tree together so runtime package discovery uses the same DSH.
runCommand "dsh-workbench-${upstream.version}" {
  inherit (upstream) version meta;
  nativeBuildInputs = [ bun ];
} ''
  mkdir -p "$out"
  cp -a ${upstream}/. "$out/"
  chmod u+w "$out/bin" "$out/bin/dsh"
  substituteInPlace "$out/bin/dsh" --replace-fail '${upstream}/lib/' "$out/lib/"
  layout="$out/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-client-ui-layout"
  chmod u+w "$layout/lib" "$layout/lib/client.js"
  rm -f "$layout/lib/client.js.map"
  bun ${../../scripts}/build-layout.ts "$layout" "$layout/lib/client.js"
  "$out/bin/dsh" --version
''
