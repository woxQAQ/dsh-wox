{
  self,
  pkgs,
  dsh,
  selfPkgs,
}:
let
  syncScript = ../modules/sync-plugins.mjs;
  hmLib = pkgs.lib.extend (
    _: _: {
      hm.dag.entryAfter = after: data: { inherit after data; };
    }
  );
  evalResult = hmLib.evalModules {
    specialArgs = { inherit pkgs; };
    modules = [
      (
        { lib, ... }:
        {
          options.home = {
            homeDirectory = lib.mkOption {
              type = lib.types.str;
              default = "/tmp/test-home";
            };
            packages = lib.mkOption {
              type = lib.types.listOf lib.types.package;
              default = [ ];
            };
            sessionVariables = lib.mkOption {
              type = lib.types.attrsOf lib.types.str;
              default = { };
            };
            activation = lib.mkOption {
              type = lib.types.attrsOf lib.types.anything;
              default = { };
            };
          };
        }
      )
      self.homeManagerModules.default
      {
        programs.dsh-wox = {
          enable = true;
          desktopEntry.enable = true;
          profiles.web.plugins = [
            selfPkgs.dsh-shell
            selfPkgs.dsh-acp
            selfPkgs.dsh-acp-agy
          ];
        };
      }
    ];
  };
  evaluatedPkgCount = builtins.length evalResult.config.home.packages;
  hasActivation = builtins.hasAttr "dshWoxPlugins" evalResult.config.home.activation;
in
assert evaluatedPkgCount == 2;
assert hasActivation;
pkgs.runCommand "dsh-wox-hm-module-test" {
  nativeBuildInputs = [
    dsh
    pkgs.pnpm
    pkgs.nodejs
  ];
} ''
  export HOME="$(mktemp -d)"
  export DSH_HOME="$HOME/.dsh"
  shell_plugin="${selfPkgs.dsh-shell}"
  acp_plugin="${selfPkgs.dsh-acp}"
  agy_v1="${selfPkgs.dsh-acp-agy}"
  agy_v2="$HOME/agy-v2"
  manual_plugin="$HOME/manual-plugin"

  cp -r "$agy_v1" "$agy_v2"
  chmod -R u+w "$agy_v2"

  mkdir -p "$manual_plugin/lib"
  cat > "$manual_plugin/package.json" <<'EOF'
  {"name":"dsh-manual-dummy","version":"0.1.0","type":"module","main":"lib/index.js","dsh":{"bundle":{"patch":"./cordis.patch.yml"}}}
  EOF
  cat > "$manual_plugin/cordis.patch.yml" <<'EOF'
  - insert:
      - id: manual-dummy
        name: dsh-manual-dummy
  EOF
  cat > "$manual_plugin/lib/index.js" <<'EOF'
  export const name = 'manual-dummy'; export function apply() {}
  EOF

  # 1. Dry-run must not mutate DSH_HOME.
  cat > "$HOME/m1.json" <<EOF
  {"homeDir":"$DSH_HOME","profiles":{"web":{"pruneRemoved":true,"plugins":["file:$shell_plugin","file:$acp_plugin","file:$agy_v1"]}}}
  EOF
  node "${syncScript}" --dry-run "${dsh}/bin/dsh" "$HOME/m1.json"
  test ! -e "$DSH_HOME/profiles/web/package.json"

  # 2. Real install puts all plugins in Layer 1 and records managed manifest.
  node "${syncScript}" "${dsh}/bin/dsh" "$HOME/m1.json"
  grep -Fq "file:$shell_plugin" "$DSH_HOME/profiles/web/package.json"
  grep -Fq "file:$acp_plugin" "$DSH_HOME/profiles/web/package.json"
  grep -Fq "file:$agy_v1" "$DSH_HOME/profiles/web/package.json"
  grep -Fq '"dsh-shell"' "$DSH_HOME/profiles/web/.dsh-wox-managed.json"
  grep -Fq '"dsh-acp"' "$DSH_HOME/profiles/web/.dsh-wox-managed.json"
  grep -Fq '"dsh-acp-agy"' "$DSH_HOME/profiles/web/.dsh-wox-managed.json"

  # 2b. Verify dsh composes the profile cleanly with dsh-shell overriding web-runtime.openBrowser.
  dsh --profile web --dump-config > "$HOME/dumped-config.yml"
  grep -Fq "name: dsh-shell" "$HOME/dumped-config.yml"
  grep -Fq "openBrowser: false" "$HOME/dumped-config.yml"

  # 2c. Boot real dsh and verify dsh-shell activates with no Cordis errors,
  # forwards the authenticated URL over env, and exits cleanly via appExit(0).
  cat > "$HOME/fake-viewer.mjs" <<'EOF'
  import { writeFileSync } from 'node:fs'
  writeFileSync(process.argv[2], JSON.stringify({
    url: process.env.DSH_SHELL_URL ?? null,
    profile: process.env.DSH_SHELL_PROFILE ?? null,
  }))
  process.exit(0)
  EOF
  cat > "$DSH_HOME/profiles/web/cordis.patch.yml" <<EOF
  - id: native-shell
    config:
      open: true
      exitOnClose: true
      command: ${pkgs.nodejs}/bin/node
      args:
        - "$HOME/fake-viewer.mjs"
        - "$HOME/viewer-report.json"
  - id: acp-agy
    config:
      displayName: Antigravity
  EOF
  boot_log="$HOME/dsh-boot.log"
  timeout 20s dsh --profile web --port 0 >"$boot_log" 2>&1
  cat "$boot_log"
  ! grep -Fq "did not activate" "$boot_log"
  grep -Fq '"profile":"web"' "$HOME/viewer-report.json"
  grep -Eq '"url":"http://127\.0\.0\.1:[0-9]+/\?token=[^"]+"' "$HOME/viewer-report.json"
  rm -f "$DSH_HOME/profiles/web/cordis.patch.yml"

  # 3. Idempotent re-run leaves package.json unchanged.
  before="$(cat "$DSH_HOME/profiles/web/package.json")"
  node "${syncScript}" "${dsh}/bin/dsh" "$HOME/m1.json"
  test "$before" = "$(cat "$DSH_HOME/profiles/web/package.json")"

  # 4. Simulate manual plugin + user settings, then upgrade managed plugin.
  dsh plugin --profile web add "file:$manual_plugin"
  cat > "$DSH_HOME/profiles/web/cordis.patch.yml" <<'EOF'
  - id: acp-agy
    config:
      displayName: My Agy
  EOF
  cat > "$HOME/m2.json" <<EOF
  {"homeDir":"$DSH_HOME","profiles":{"web":{"pruneRemoved":true,"plugins":["file:$shell_plugin","file:$acp_plugin","file:$agy_v2"]}}}
  EOF
  node "${syncScript}" "${dsh}/bin/dsh" "$HOME/m2.json"
  grep -Fq "file:$shell_plugin" "$DSH_HOME/profiles/web/package.json"
  grep -Fq "file:$acp_plugin" "$DSH_HOME/profiles/web/package.json"
  grep -Fq "file:$agy_v2" "$DSH_HOME/profiles/web/package.json"
  grep -Fq "dsh-manual-dummy" "$DSH_HOME/profiles/web/package.json"
  grep -Fq "My Agy" "$DSH_HOME/profiles/web/cordis.patch.yml"

  # 5. Pruning removes managed plugins while preserving manual plugin and user settings.
  cat > "$HOME/m3.json" <<EOF
  {"homeDir":"$DSH_HOME","profiles":{"web":{"pruneRemoved":true,"plugins":[]}}}
  EOF
  node "${syncScript}" "${dsh}/bin/dsh" "$HOME/m3.json"
  ! grep -Fq "dsh-shell" "$DSH_HOME/profiles/web/package.json"
  ! grep -Fq "dsh-acp" "$DSH_HOME/profiles/web/package.json"
  ! grep -Fq "dsh-acp-agy" "$DSH_HOME/profiles/web/package.json"
  grep -Fq "dsh-manual-dummy" "$DSH_HOME/profiles/web/package.json"
  grep -Fq "My Agy" "$DSH_HOME/profiles/web/cordis.patch.yml"

  touch "$out"
''
