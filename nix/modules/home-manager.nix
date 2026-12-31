{ self }:
{
  config,
  lib,
  pkgs,
  ...
}:

let
  cfg = config.programs.dsh-wox;
  system = pkgs.stdenv.hostPlatform.system;
  selfPkgs = self.packages.${system};
  defaultHomeDir = "${config.home.homeDirectory}/.dsh";

  normalizePluginSpec =
    plugin:
    if lib.isDerivation plugin then
      "file:${plugin}"
    else
      plugin;

  profileModule = lib.types.submodule {
    options = {
      plugins = lib.mkOption {
        type = lib.types.listOf (lib.types.either lib.types.package lib.types.str);
        default = [ ];
        description = ''
          Plugins declaratively installed into this profile's Layer 1
          (`dsh.profile.bundles`) via `dsh plugin add`. Accepts Nix plugin
          derivations (converted to `file:<store-path>`, including `dsh-shell`)
          or raw pnpm/dsh specs.
        '';
      };

      pruneRemoved = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Remove plugins that were previously managed by this module when they
          are dropped from `plugins`. Plugins installed manually through DSH
          are never touched.
        '';
      };
    };
  };

  manifest = pkgs.writeText "dsh-wox-profiles.json" (
    builtins.toJSON {
      homeDir = cfg.homeDir;
      profiles = lib.mapAttrs (
        _: profileCfg: {
          pruneRemoved = profileCfg.pruneRemoved;
          plugins = map normalizePluginSpec profileCfg.plugins;
        }
      ) cfg.profiles;
    }
  );

  syncScript = ./sync-plugins.mjs;
  runtimePath = lib.makeBinPath [
    cfg.dsh.package
    pkgs.pnpm
    pkgs.nodejs
  ];
in
{
  options.programs.dsh-wox = {
    enable = lib.mkEnableOption "DeepSeek Harness (dsh-wox) distribution";

    dsh = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = true;
        description = ''
          Whether to install the `dsh` CLI package into `home.packages`.
          Set to `false` if `dsh` is already provided by another module.
        '';
      };

      package = lib.mkOption {
        type = lib.types.package;
        default = selfPkgs.dsh;
        defaultText = lib.literalExpression "inputs.dsh-wox.packages.\${pkgs.stdenv.hostPlatform.system}.dsh";
        description = "The `dsh` CLI package to install and use for profile plugin synchronization.";
      };
    };

    desktopEntry = {
      enable = lib.mkOption {
        type = lib.types.bool;
        default = false;
        description = ''
          Whether to install the optional thin desktop launcher (`dsh-desktop`
          and `.desktop` entry) that directly execs `dsh --profile <profile>`.
          The native window itself is provided by adding `dsh-shell` to
          `profiles.<name>.plugins`.
        '';
      };

      profile = lib.mkOption {
        type = lib.types.str;
        default = "web";
        description = "Default DSH profile launched by the desktop entry.";
      };

      package = lib.mkOption {
        type = lib.types.package;
        default = pkgs.callPackage ../packages/dsh-desktop-entry.nix {
          dsh = cfg.dsh.package;
          profile = cfg.desktopEntry.profile;
        };
        defaultText = lib.literalExpression "inputs.dsh-wox.packages.\${pkgs.stdenv.hostPlatform.system}.dsh-desktop-entry";
        description = "The thin desktop launcher package installed when `desktopEntry.enable` is true.";
      };
    };

    homeDir = lib.mkOption {
      type = lib.types.str;
      default = defaultHomeDir;
      defaultText = lib.literalExpression ''"${config.home.homeDirectory}/.dsh"'';
      description = "DeepSeek Harness home directory (`DSH_HOME`).";
    };

    profiles = lib.mkOption {
      type = lib.types.attrsOf profileModule;
      default = { };
      example = lib.literalExpression ''
        {
          web.plugins = [
            inputs.dsh-wox.packages.''${pkgs.stdenv.hostPlatform.system}.dsh-shell
            inputs.dsh-wox.packages.''${pkgs.stdenv.hostPlatform.system}.dsh-acp
            inputs.dsh-wox.packages.''${pkgs.stdenv.hostPlatform.system}.dsh-acp-agy
          ];
        }
      '';
      description = ''
        Per-profile declarative plugin configuration synced during Home Manager
        activation without touching user settings (`cordis.patch.yml` / `settings.yaml`).
      '';
    };
  };

  config = lib.mkIf cfg.enable {
    home.packages =
      lib.optional cfg.dsh.enable cfg.dsh.package
      ++ lib.optional cfg.desktopEntry.enable cfg.desktopEntry.package;

    home.sessionVariables = lib.mkIf (cfg.homeDir != defaultHomeDir) {
      DSH_HOME = cfg.homeDir;
    };

    home.activation.dshWoxPlugins = lib.mkIf (cfg.profiles != { }) (
      lib.hm.dag.entryAfter [ "writeBoundary" ] ''
        _dsh_wox_dry_run=""
        if [ -n "''${DRY_RUN:-}" ]; then
          _dsh_wox_dry_run="--dry-run"
        fi
        PATH="${runtimePath}''${PATH:+:$PATH}" \
          ${pkgs.nodejs}/bin/node "${syncScript}" $_dsh_wox_dry_run "${cfg.dsh.package}/bin/dsh" "${manifest}"
      ''
    );
  };
}
