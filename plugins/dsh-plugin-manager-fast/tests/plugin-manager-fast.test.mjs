/**
 * Behavioral tests for `dsh-plugin-manager-fast`:
 * - Exact `listBundles()` output equivalence against stock `@deepseek-ai/dsh-plugin-manager`
 * - Bounded event-loop slice latency during cold & warm inventory scans
 * - Cache invalidation when a profile bundle's `cordis.patch.yml` changes on disk
 * - Negative control: unreadable profile manifest still rejects with `PLUGIN_MANAGER_PROFILE_READ_FAILED`
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dshNm = process.env.DSH_NODE_MODULES;
assert.ok(dshNm, "DSH_NODE_MODULES must point to the installed @deepseek-ai/dsh/node_modules");
const dshPkg = resolve(dshNm, "..");

const { Context } = await import(join(dshNm, "@deepseek-ai/cordis/lib/index.js"));
const appBoot = await import(join(dshNm, "@deepseek-ai/dsh-app-boot/lib/index.js"));
const { PluginManager: StockPluginManager } = await import(
  join(dshNm, "@deepseek-ai/dsh-plugin-manager/lib/index.js")
);
const { PluginManager: FastPluginManager, PluginManagerError } = await import(
  join(pluginRoot, "lib/index.js")
);

async function measureEventLoopGap(fn) {
  let maxGap = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();
    const gap = now - last;
    if (gap > maxGap) maxGap = gap;
    last = now;
  }, 5);
  await new Promise((r) => setTimeout(r, 15));
  last = performance.now();
  maxGap = 0;
  const started = performance.now();
  const value = await fn();
  const wallMs = performance.now() - started;
  await new Promise((r) => setTimeout(r, 15));
  clearInterval(timer);
  return { value, wallMs, maxGap };
}

function makeTempProfile(bundles) {
  const home = mkdtempSync(join(tmpdir(), "dsh-pm-fast-test-"));
  const installAnchor = join(dshPkg, "package.json");
  const profileDir = join(home, "profiles", "web");
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(
    join(profileDir, "package.json"),
    JSON.stringify({
      name: "dsh-profile-web",
      private: true,
      dsh: { profile: { bundles } },
    }),
  );
  return { home, installAnchor, profileDir };
}

test("listBundles matches stock PluginManager byte-for-byte while avoiding event-loop stalls", async () => {
  const { home, installAnchor, profileDir } = makeTempProfile([
    "@deepseek-ai/dsh-web-app",
    "@deepseek-ai/dsh-experimental-forge-bundle",
  ]);
  try {
    const resolution = await appBoot.createRuntimeResolution({ installAnchor, profileDir, home });

    const ctxStock = new Context();
    ctxStock.provide("loader", { entries: () => [] });
    ctxStock.provide("profileContext", {
      dir: profileDir,
      installAnchor,
      home,
      name: "web",
      startedBundles: ["@deepseek-ai/dsh-web-app"],
    });
    ctxStock.plugin(appBoot.PluginPackages, { resolution });
    ctxStock.plugin(StockPluginManager, {});
    await new Promise((r) => setTimeout(r, 20));

    const stockCold = await measureEventLoopGap(() => ctxStock.pluginManager.listBundles());

    const ctxFast = new Context();
    ctxFast.provide("loader", { entries: () => [] });
    ctxFast.provide("profileContext", {
      dir: profileDir,
      installAnchor,
      home,
      name: "web",
      startedBundles: ["@deepseek-ai/dsh-web-app"],
    });
    ctxFast.provide("pluginPackages", ctxStock.get("pluginPackages"));
    ctxFast.plugin(FastPluginManager, {});
    await new Promise((r) => setTimeout(r, 20));

    const fastCold = await measureEventLoopGap(() => ctxFast.pluginManager.listBundles());
    const fastWarm = await measureEventLoopGap(() => ctxFast.pluginManager.listBundles());

    assert.deepStrictEqual(fastCold.value, stockCold.value);
    assert.deepStrictEqual(fastWarm.value, stockCold.value);
    // Time slicing keeps the worst single synchronous gap well below stock's monolithic scan.
    assert.ok(
      fastCold.maxGap < stockCold.maxGap * 0.5,
      `expected cold maxGap (${fastCold.maxGap.toFixed(1)}ms) to be <50% of stock (${stockCold.maxGap.toFixed(1)}ms)`,
    );
    assert.ok(
      fastWarm.wallMs < stockCold.wallMs * 0.25,
      `expected warm wall (${fastWarm.wallMs.toFixed(1)}ms) to be <25% of cold stock (${stockCold.wallMs.toFixed(1)}ms)`,
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("overlay patch cache invalidates immediately when a local bundle patch changes on disk", async () => {
  const { home, installAnchor, profileDir } = makeTempProfile(["test-local-bundle"]);
  const bundleDir = join(profileDir, "node_modules", "test-local-bundle");
  mkdirSync(bundleDir, { recursive: true });
  writeFileSync(
    join(bundleDir, "package.json"),
    JSON.stringify({
      name: "test-local-bundle",
      version: "1.0.0",
      type: "module",
      dsh: { bundle: { patch: "./cordis.patch.yml" } },
    }),
  );
  const patchFile = join(bundleDir, "cordis.patch.yml");
  writeFileSync(patchFile, "- insert:\n    - id: row-alpha\n      name: test-local-bundle\n");
  writeFileSync(
    join(profileDir, "package.json"),
    JSON.stringify({
      name: "dsh-profile-web",
      private: true,
      dependencies: { "test-local-bundle": "file:./node_modules/test-local-bundle" },
      dsh: { profile: { bundles: ["test-local-bundle"] } },
    }),
  );

  try {
    const ctx = new Context();
    ctx.provide("loader", { entries: () => [] });
    ctx.provide("profileContext", {
      dir: profileDir,
      installAnchor,
      home,
      name: "web",
      startedBundles: [],
    });
    ctx.plugin(FastPluginManager, {});
    await new Promise((r) => setTimeout(r, 20));

    const first = await ctx.pluginManager.listBundles({ names: ["test-local-bundle"] });
    assert.deepStrictEqual(
      first[0]?.rows.map((r) => r.rowId),
      ["row-alpha"],
    );

    // Mutate the patch file and bump mtime explicitly to defeat coarse filesystem timestamp granularity.
    writeFileSync(
      patchFile,
      "- insert:\n    - id: row-alpha\n      name: test-local-bundle\n    - id: row-beta\n      name: test-local-bundle\n",
    );
    const future = new Date(Date.now() + 5000);
    utimesSync(patchFile, future, future);

    const second = await ctx.pluginManager.listBundles({ names: ["test-local-bundle"] });
    assert.deepStrictEqual(
      second[0]?.rows.map((r) => r.rowId),
      ["row-alpha", "row-beta"],
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("negative control: unreadable profile manifest rejects with PLUGIN_MANAGER_PROFILE_READ_FAILED", async () => {
  const { home, installAnchor, profileDir } = makeTempProfile([]);
  writeFileSync(join(profileDir, "package.json"), "{not-valid-json");
  try {
    const ctx = new Context();
    ctx.provide("loader", { entries: () => [] });
    ctx.provide("profileContext", {
      dir: profileDir,
      installAnchor,
      home,
      name: "web",
      startedBundles: [],
    });
    ctx.plugin(FastPluginManager, {});
    await new Promise((r) => setTimeout(r, 20));

    await assert.rejects(
      () => ctx.pluginManager.listBundles(),
      (err) =>
        err instanceof PluginManagerError && err.code === "PLUGIN_MANAGER_PROFILE_READ_FAILED",
    );
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
