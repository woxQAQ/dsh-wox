{
  lib,
  stdenv,
  makeWrapper,
  nsh,
  wrapGAppsHook4,
  glib-networking,
  gsettings-desktop-schemas,
  gst_all_1,
  gtk4,
  webkitgtk_6_0,
  zenity,
}:

let
  appName = "DSH";

  viewerSrc = lib.fileset.toSource {
    root = ../../plugins/dsh-shell/app;
    fileset = lib.fileset.unions [
      ../../plugins/dsh-shell/app/nsh.json
      ../../plugins/dsh-shell/app/theme.json
      ../../plugins/dsh-shell/app/tsconfig.json
      ../../plugins/dsh-shell/app/App.tsx
      ../../plugins/dsh-shell/app/App.test.tsx
      ../../plugins/dsh-shell/app/assets
      ../../plugins/dsh-shell/app/src
    ];
  };
in
stdenv.mkDerivation {
  pname = "dsh-shell-viewer";
  version = "0.1.0";

  src = viewerSrc;

  nativeBuildInputs = [
    makeWrapper
    nsh
  ]
  ++ lib.optionals stdenv.hostPlatform.isLinux [
    wrapGAppsHook4
  ];

  buildInputs = lib.optionals stdenv.hostPlatform.isLinux [
    glib-networking
    gsettings-desktop-schemas
    gst_all_1.gstreamer.out
    gst_all_1.gst-plugins-base.out
    gtk4
    webkitgtk_6_0
  ];

  dontConfigure = true;
  dontWrapGApps = true;
  dontPatchELF = true;
  dontStrip = true;

  buildPhase = ''
    runHook preBuild

    export HOME="$(mktemp -d)"
    export NSH_RUNTIME="${nsh}/runtime"

    ${if stdenv.hostPlatform.isDarwin then ''
      nsh package App.tsx --target macos --out "$PWD/dist"
    '' else ''
      nsh package App.tsx --target linux --out "$PWD/dist"
    ''}

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    ${if stdenv.hostPlatform.isDarwin then ''
      mkdir -p "$out/Applications" "$out/bin"
      cp -a "dist/${appName}.app" "$out/Applications/"
      makeWrapper "$out/Applications/${appName}.app/Contents/MacOS/${appName}" "$out/bin/dsh-shell-viewer"
    '' else ''
      mkdir -p "$out/bin" "$out/libexec/dsh-shell-viewer"

      cp -a "dist/${appName}/${appName}" "$out/libexec/dsh-shell-viewer/"
      cp -a "dist/${appName}/nsh" "$out/libexec/dsh-shell-viewer/"
      chmod +x "$out/libexec/dsh-shell-viewer/${appName}"

      makeWrapper "$out/libexec/dsh-shell-viewer/${appName}" "$out/bin/dsh-shell-viewer" \
        "''${gappsWrapperArgs[@]}" \
        --suffix PATH : "${zenity}/bin"
    ''}

    runHook postInstall
  '';

  meta = {
    description = "Packaged Native Shell (nsh) WebView runtime invoked by the dsh-shell plugin";
    license = lib.licenses.asl20;
    mainProgram = "dsh-shell-viewer";
    platforms = [
      "x86_64-linux"
      "aarch64-linux"
      "aarch64-darwin"
    ];
  };
}
