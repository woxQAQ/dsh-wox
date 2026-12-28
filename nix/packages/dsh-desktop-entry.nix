{
  lib,
  stdenvNoCC,
  dsh,
  profile ? "web",
}:

let
  appId = "dev.woxqaq.dsh";
  iconSvg = ../../plugins/dsh-shell/icon.svg;
in
stdenvNoCC.mkDerivation {
  pname = "dsh-desktop-entry";
  version = "0.1.0";

  dontUnpack = true;
  dontConfigure = true;
  dontBuild = true;

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/bin"
    cat > "$out/bin/dsh-desktop" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
exec "${dsh}/bin/dsh" --profile "''${DSH_PROFILE:-${profile}}" "$@"
EOF
    chmod +x "$out/bin/dsh-desktop"

    ${lib.optionalString stdenvNoCC.hostPlatform.isLinux ''
      mkdir -p \
        "$out/share/applications" \
        "$out/share/icons/hicolor/scalable/apps"

      cp "${iconSvg}" "$out/share/icons/hicolor/scalable/apps/${appId}.svg"
      install -Dm644 ${../../plugins/dsh-shell/app/assets/LICENSE} "$out/share/licenses/dsh-desktop-entry/LICENSE-icons"

      cat > "$out/share/applications/${appId}.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=DeepSeek Harness
Comment=DeepSeek Harness workspace (launched via dsh)
Exec=$out/bin/dsh-desktop
Icon=${appId}
Terminal=false
Categories=Development;Utility;
StartupWMClass=${appId}
EOF
    ''}

    runHook postInstall
  '';

  meta = {
    description = "Optional desktop launcher entry that execs dsh for the configured profile";
    license = lib.licenses.asl20;
    mainProgram = "dsh-desktop";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
