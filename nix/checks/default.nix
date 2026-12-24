{ self }:
{
  pkgs,
  system,
  dsh,
  ...
}:
let
  selfPkgs = self.packages.${system};
  pluginChecks = import ./plugins.nix {
    inherit pkgs dsh selfPkgs;
  };
in
pluginChecks
// {
  hm-module-test = import ./hm-module.nix {
    inherit self pkgs dsh selfPkgs;
  };
}
