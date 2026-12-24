{
  lib,
  fetchurl,
  runCommand,
}:

let
  version = "1.0.0";
  tarball = fetchurl {
    url = "https://registry.npmjs.org/@lobehub/assets-fileicon/-/assets-fileicon-${version}.tgz";
    hash = "sha512-7U8Aj6WfC/Ve6ysYziFBVCC0veID7ES/B8pEtVAzxkq1zY9MXwSXZtplYgjbNx4l2dCsvB6wEK9TBabgo0knpA==";
  };
in
runCommand "lobehub-assets-fileicon-${version}" {
  meta = {
    description = "LobeHub FileTypeIcon SVG asset set (@lobehub/assets-fileicon)";
    homepage = "https://github.com/lobehub/lobe-assets";
    license = lib.licenses.mit;
  };
} ''
  mkdir -p "$out"
  tar -xzf "${tarball}" --strip-components=1 -C "$out" package/assets package/package.json
''
