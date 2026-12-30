import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

const root = pluginRootFrom(import.meta.url);
const appDir = join(root, "app");

async function buildViewerApp(): Promise<void> {
  const outdir = join(appDir, "dist");
  rmSync(outdir, { recursive: true, force: true });
  const result = await Bun.build({
    entrypoints: [join(appDir, "src", "main.ts"), join(appDir, "src", "preload.ts")],
    outdir,
    target: "node",
    format: "cjs",
    naming: "[name].cjs",
    external: ["electron"],
    sourcemap: "linked",
  });
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    process.exit(1);
  }
}

if (process.argv.includes("--viewer-only")) {
  await buildViewerApp();
  console.log("dsh-shell: built app/dist/{main,preload}.cjs");
  process.exit(0);
}

let packaged = false;

await buildPlugin({
  name: "dsh-shell",
  root,
  tsconfigs: ["tsconfig.json", "app/tsconfig.json"],
  afterBuild: async ({ libDir }) => {
    const viewerBin = process.env.DSH_SHELL_VIEWER_BIN?.trim();
    if (viewerBin !== undefined && viewerBin.length > 0) {
      packaged = true;
      writeFileSync(
        join(libDir, "runtime.json"),
        `${JSON.stringify({ viewerCommand: viewerBin }, null, 2)}\n`,
      );
    } else {
      if (existsSync(join(appDir, "src", "main.ts"))) {
        await buildViewerApp();
      }
      writeFileSync(
        join(libDir, "runtime.json"),
        `${JSON.stringify({ devAppDir: appDir }, null, 2)}\n`,
      );
    }
  },
  summary: () =>
    packaged
      ? "dsh-shell: built lib/index.js and lib/runtime.json (packaged viewer)"
      : "dsh-shell: built lib/index.js, lib/runtime.json, and app/dist/{main,preload}.cjs",
});
