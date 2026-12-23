{
  lib,
  stdenvNoCC,
  bun,
  electron,
}:

let
  viewerSrc = lib.fileset.toSource {
    root = ../../plugins/dsh-shell/app;
    fileset = lib.fileset.unions [
      ../../plugins/dsh-shell/app/package.json
      ../../plugins/dsh-shell/app/tsconfig.json
      ../../plugins/dsh-shell/app/assets
      ../../plugins/dsh-shell/app/src
    ];
  };
in
stdenvNoCC.mkDerivation {
  pname = "dsh-shell-viewer";
  version = "0.1.0";

  src = viewerSrc;

  nativeBuildInputs = [ bun ];

  dontConfigure = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    bun build \
      ./src/main.ts \
      ./src/preload.ts \
      --outdir ./dist \
      --target node \
      --format cjs \
      --entry-naming '[name].cjs' \
      --external electron \
      --sourcemap=linked

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/bin" "$out/share/dsh-shell-viewer"
    cp -a package.json dist assets "$out/share/dsh-shell-viewer/"

    ${
      if stdenvNoCC.hostPlatform.isLinux then
        ''
          cat > "$out/bin/dsh-shell-viewer" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
unset ELECTRON_RUN_AS_NODE
flags=("--class=dev.woxqaq.dsh-shell")
if [[ -n "''${WAYLAND_DISPLAY:-}" && "''${DSH_SHELL_FORCE_X11:-0}" != "1" ]]; then
  flags+=(
    "--ozone-platform-hint=auto"
    "--enable-features=WaylandWindowDecorations"
    "--enable-wayland-ime=true"
  )
fi
exec "${electron}/bin/electron" "''${flags[@]}" "${placeholder "out"}/share/dsh-shell-viewer" "$@"
EOF
        ''
      else
        ''
          cat > "$out/bin/dsh-shell-viewer" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
unset ELECTRON_RUN_AS_NODE
exec "${electron}/bin/electron" "${placeholder "out"}/share/dsh-shell-viewer" "$@"
EOF
        ''
    }
    chmod +x "$out/bin/dsh-shell-viewer"

    runHook postInstall
  '';

  meta = {
    description = "Packaged Electron desktop viewer invoked by the dsh-shell plugin";
    license = lib.licenses.asl20;
    mainProgram = "dsh-shell-viewer";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
