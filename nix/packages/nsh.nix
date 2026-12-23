{
  lib,
  stdenv,
  fetchurl,
  autoPatchelfHook,
  cairo,
  fontconfig,
  glib,
  glib-networking,
  graphene,
  gst_all_1,
  gtk4,
  harfbuzz,
  pango,
  webkitgtk_6_0,
}:

let
  version = "0.10.1";

  sources = {
    x86_64-linux = {
      arch = "linux-x86_64";
      hash = "sha256-LbOdv5lkWfR30016uV5zDsSvGQKWX9C2y56jS8GhjtY=";
    };
    aarch64-linux = {
      arch = "linux-arm64";
      hash = "sha256-WTCqd6StHYCfBtq/Ta/WX0dOasDnUdUZI8FOaKTjrL8=";
    };
    aarch64-darwin = {
      arch = "macos-arm64";
      hash = "sha256-zF1HorkUUXzPh9EHdWLa+MTxhJrivVqIUpBkLxqlBng=";
    };
    x86_64-darwin = {
      arch = "macos-x86_64";
      hash = "sha256-wweFvjbDK3mreI/QqmCisxakuxiKQ9rzMRSQs294NeM=";
    };
  };

  sourceInfo =
    sources.${stdenv.hostPlatform.system}
      or (throw "nsh: unsupported system ${stdenv.hostPlatform.system}");

  linuxLibs = [
    cairo
    fontconfig
    glib
    graphene
    gtk4
    harfbuzz
    pango
    stdenv.cc.cc.lib
  ];

  # WebKitGTK 6.0 and GStreamer are loaded dynamically (dlopen) by the NSH Linux runtime.
  linuxRuntimeLibs = [
    glib-networking
    gst_all_1.gstreamer.out
    gst_all_1.gst-plugins-base.out
    webkitgtk_6_0
  ];
in
stdenv.mkDerivation {
  pname = "nsh";
  inherit version;

  src = fetchurl {
    url = "https://github.com/longbridge/nsh/releases/download/v${version}/nsh-${sourceInfo.arch}.tar.gz";
    inherit (sourceInfo) hash;
  };

  sourceRoot = "nsh";

  nativeBuildInputs = lib.optionals stdenv.hostPlatform.isLinux [
    autoPatchelfHook
  ];

  buildInputs = lib.optionals stdenv.hostPlatform.isLinux linuxLibs;

  runtimeDependencies = lib.optionals stdenv.hostPlatform.isLinux linuxRuntimeLibs;

  dontConfigure = true;
  dontBuild = true;
  dontStrip = true;

  installPhase = ''
    runHook preInstall

    mkdir -p "$out/bin" "$out/runtime" "$out/share/doc/nsh"
    cp -a bin/* "$out/bin/"
    cp -a runtime/* "$out/runtime/"
    cp -a README.md LICENSE* "$out/share/doc/nsh/" 2>/dev/null || true

    chmod +x "$out/bin/nsh"
    find "$out/runtime" -maxdepth 2 -type f \( -name 'nsh-*' ! -name '*.a' ! -name '*.o' \) -exec chmod +x {} +

    runHook postInstall
  '';

  meta = {
    description = "Native Shell (nsh) CLI and prebuilt desktop runtime";
    homepage = "https://nsh.dev";
    license = lib.licenses.asl20;
    mainProgram = "nsh";
    platforms = builtins.attrNames sources;
  };
}
