import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";
import { collectReferencedLobeIcons } from "../src/client/lobe-map.ts";

function resolveLobePackage(): { readonly version: string; readonly assetsDir: string } {
  const req = createRequire(import.meta.url);
  let pkgPath: string;
  try {
    pkgPath = req.resolve("@lobehub/assets-fileicon/package.json");
  } catch {
    throw new Error(
      "dsh-file-icons: cannot resolve @lobehub/assets-fileicon; run `bun install` at the workspace root",
    );
  }
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { readonly version?: string };
  const version = typeof pkg.version === "string" && pkg.version.length > 0 ? pkg.version : "0.0.0";
  const assetsDir = join(dirname(pkgPath), "assets");
  if (!existsSync(join(assetsDir, "file.svg"))) {
    throw new Error(
      `dsh-file-icons: @lobehub/assets-fileicon assets directory missing at ${assetsDir}`,
    );
  }
  return { version, assetsDir };
}

let assetRev = "";
let assetPrefix = "";
let svgCount = 0;
let availableIcons: string[] = [];
let lightVariants: string[] = [];

await buildPlugin({
  name: "dsh-file-icons",
  root: pluginRootFrom(import.meta.url),
  beforeBuild: ({ libDir }) => {
    const { version: lobeVersion, assetsDir: sourceAssetsDir } = resolveLobePackage();
    const svgFiles = readdirSync(sourceAssetsDir)
      .filter((name) => name.endsWith(".svg"))
      .sort();
    if (svgFiles.length === 0) throw new Error(`No SVG files found in ${sourceAssetsDir}`);

    const revisionHash = createHash("sha1");
    revisionHash.update(`@lobehub/assets-fileicon@${lobeVersion}\n`);
    availableIcons = [];
    lightVariants = [];
    const svgStemSet = new Set<string>();

    for (const fileName of svgFiles) {
      const stem = fileName.slice(0, -4);
      svgStemSet.add(stem);
      if (stem.endsWith("_light")) lightVariants.push(stem.slice(0, -6));
      else availableIcons.push(stem);
      revisionHash.update(fileName);
      revisionHash.update("\0");
      revisionHash.update(readFileSync(join(sourceAssetsDir, fileName)));
      revisionHash.update("\0");
    }

    const missingIcons = collectReferencedLobeIcons().filter((icon) => !svgStemSet.has(icon));
    if (missingIcons.length > 0) {
      console.error(
        `dsh-file-icons: missing SVG assets in @lobehub/assets-fileicon: ${missingIcons.join(", ")}`,
      );
      process.exit(1);
    }

    assetRev = `lobe-${lobeVersion}-${revisionHash.digest("hex").slice(0, 8)}`;
    assetPrefix = `plugins/dsh-file-icons/assets/${assetRev}/`;
    svgCount = svgFiles.length;

    const outAssetsDir = join(libDir, "assets", assetRev);
    mkdirSync(outAssetsDir, { recursive: true });
    for (const fileName of svgFiles) {
      copyFileSync(join(sourceAssetsDir, fileName), join(outAssetsDir, fileName));
    }
  },
  client: () => ({
    define: {
      __LOBE_ASSET_PREFIX__: JSON.stringify(assetPrefix),
      __LOBE_AVAILABLE_ICONS__: JSON.stringify(availableIcons),
      __LOBE_LIGHT_VARIANTS__: JSON.stringify(lightVariants),
    },
  }),
  summary: () =>
    `dsh-file-icons: built lib/index.js + lib/client.js + ${svgCount} @lobehub/assets-fileicon SVGs (${assetRev})`,
});
