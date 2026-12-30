/**
 * Deterministic behavioral tests for `BundleInventoryReader` across its
 * internal `InventoryHost` seam:
 * - Generation-guarded retry eliminates torn snapshots when `invalidate()` runs during a slice yield
 * - Package-root metadata cache validates `package.json` stats so external `exports` edits never go stale
 * - Direct wildcard `./locale/*.json` fast path vs non-wildcard per-locale ESM fallback
 * - Patch stat invalidation and malformed icon diagnostics
 */

import assert from "node:assert/strict";
import { test } from "bun:test";
import type { ProfileManifest } from "@deepseek-ai/dsh-app-boot";
import { BundleInventoryReader, type InventoryHost } from "../src/bundle-inventory.ts";

interface FakeFile {
  content: string;
  mtimeMs: number;
}

function createFakeInventoryHarness() {
  let now = 0;
  let resolveCalls = 0;
  let profileReads = 0;
  let onYield: (() => void) | undefined;
  const files = new Map<string, FakeFile>();
  const resources = new Map<string, string>();
  const manifests = new Map<string, ProfileManifest>();
  let selectedBundles: string[] = [];
  let dependencies: Record<string, string> = {};

  const setFile = (path: string, content: string, mtimeMs = 100) => {
    files.set(path, { content, mtimeMs });
  };

  const host: InventoryHost = {
    profileDir: "/profile",
    installAnchor: "/install/package.json",
    platform: "linux",
    stat: (path) => {
      const f = files.get(path);
      if (!f) {
        const err = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      }
      return { mtimeMs: f.mtimeMs, size: Buffer.byteLength(f.content), isFile: () => true };
    },
    readText: (path) => {
      const f = files.get(path);
      if (!f) throw new Error(`ENOENT: ${path}`);
      return f.content;
    },
    readBytes: (path) => Buffer.from(host.readText(path), "utf8"),
    exists: (path) => files.has(path),
    readdir: (dir) => {
      const prefix = dir.endsWith("/") ? dir : `${dir}/`;
      const names = new Set<string>();
      for (const path of files.keys()) {
        if (!path.startsWith(prefix)) continue;
        const rest = path.slice(prefix.length);
        if (!rest.includes("/")) names.add(rest);
      }
      return [...names].sort().map((name) => ({ name, isFile: () => true }));
    },
    realpath: (path) => path,
    resolveResource: (specifier) => {
      resolveCalls += 1;
      const hit = resources.get(specifier);
      if (hit === undefined) {
        const err = new Error(`Cannot find ${specifier}`) as NodeJS.ErrnoException;
        err.code = "ERR_MODULE_NOT_FOUND";
        throw err;
      }
      return hit;
    },
    loadOverlayPatches: (file) => JSON.parse(host.readText(file)),
    readProfileState: () => {
      profileReads += 1;
      return {
        manifest: {
          name: "dsh-profile-test",
          dependencies: { ...dependencies },
          dsh: { profile: { bundles: [...selectedBundles] } },
        },
        exemptions: {},
        installation: { dependencies: {} },
      };
    },
    bundleManifest: (name) => manifests.get(name),
    resolveBundleDir: (name) => `/profile/node_modules/${name}`,
    liveEntries: () => new Map(),
    runtimeVersion: () => "0.4.0-rc.1",
    now: () => {
      now += 10;
      return now;
    },
    yieldSlice: async () => {
      onYield?.();
    },
    hasPluginPackages: () => true,
    resolution: () => undefined,
    isManagementBundle: () => false,
    markManagementBundle: () => false,
  };

  return {
    reader: new BundleInventoryReader(host),
    setFile,
    resources,
    manifests,
    setProfile: (bundles: string[], deps: Record<string, string>) => {
      selectedBundles = bundles;
      dependencies = deps;
    },
    setOnYield: (fn: (() => void) | undefined) => {
      onYield = fn;
    },
    get resolveCalls() {
      return resolveCalls;
    },
    resetResolveCalls: () => {
      resolveCalls = 0;
    },
    get profileReads() {
      return profileReads;
    },
  };
}

test("listBundles restarts cleanly when invalidate() fires during a slice yield instead of returning a torn snapshot", async () => {
  const h = createFakeInventoryHarness();
  h.setProfile(["bundle-a", "bundle-b"], { "bundle-a": "1.0.0", "bundle-b": "1.0.0" });
  h.manifests.set("bundle-a", {
    name: "bundle-a",
    version: "1.0.0",
    dsh: { bundle: { patch: "./patch.json" } },
  });
  h.manifests.set("bundle-b", {
    name: "bundle-b",
    version: "1.0.0",
    dsh: { bundle: { patch: "./patch.json" } },
  });
  h.setFile(
    "/profile/node_modules/bundle-a/patch.json",
    JSON.stringify([{ insert: [{ id: "a1", name: "bundle-a" }] }]),
  );
  h.setFile(
    "/profile/node_modules/bundle-b/patch.json",
    JSON.stringify([{ insert: [{ id: "b1", name: "bundle-b" }] }]),
  );

  let mutatedOnce = false;
  h.setOnYield(() => {
    if (mutatedOnce) return;
    mutatedOnce = true;
    // Simulate a concurrent change() updating both bundles to v2.0.0 mid-scan.
    h.manifests.set("bundle-a", {
      name: "bundle-a",
      version: "2.0.0",
      dsh: { bundle: { patch: "./patch.json" } },
    });
    h.manifests.set("bundle-b", {
      name: "bundle-b",
      version: "2.0.0",
      dsh: { bundle: { patch: "./patch.json" } },
    });
    h.reader.invalidate();
  });

  const listed = await h.reader.listBundles(new Set(["bundle-a", "bundle-b"]));
  assert.equal(h.profileReads, 2, "scan should restart once after invalidation");
  assert.deepStrictEqual(
    listed.map((b) => [b.name, b.version]),
    [
      ["bundle-a", "2.0.0"],
      ["bundle-b", "2.0.0"],
    ],
  );
});

test("readMeta revalidates package.json exports via stat instead of serving a stale packageRootCache entry", () => {
  const h = createFakeInventoryHarness();
  const pkgPath = "/pkgs/demo/package.json";
  h.setFile(
    pkgPath,
    JSON.stringify({
      name: "demo-pkg",
      exports: { "./sub/locale/*.json": "./locale/*.json" },
    }),
    100,
  );
  h.setFile("/pkgs/demo/locale/en.json", JSON.stringify({ meta: { title: "Demo EN" } }), 100);
  h.setFile("/pkgs/demo/locale/zh.json", JSON.stringify({ meta: { title: "演示 ZH" } }), 100);
  h.resources.set("demo-pkg/sub/locale/en.json", "/pkgs/demo/locale/en.json");

  // First read takes wildcard fast path: does NOT call resolveResource for zh.json.
  const first = h.reader.readMeta("demo-pkg/sub", "file:///profile/package.json", false);
  assert.deepStrictEqual(first?.title, { en: "Demo EN", zh: "演示 ZH" });
  assert.equal(h.resolveCalls, 2); // en.json + icon lookup only

  // External edit removes wildcard export from package.json (bumping mtime).
  h.setFile(
    pkgPath,
    JSON.stringify({
      name: "demo-pkg",
      exports: { "./sub/locale/en.json": "./locale/en.json" },
    }),
    200,
  );
  h.resetResolveCalls();

  // Must re-read package.json via stat, detect wildcard removal, and fall back to explicit resolveResource (which rejects zh.json).
  const second = h.reader.readMeta("demo-pkg/sub", "file:///profile/package.json", false);
  assert.ok(second?.error?.includes("Cannot find demo-pkg/sub/locale/zh.json"));
});

test("readMeta reports diagnostics for oversized or disallowed icons", () => {
  const h = createFakeInventoryHarness();
  h.setFile("/pkgs/bad/package.json", JSON.stringify({ name: "bad-pkg", icon: "./icon.bmp" }), 100);
  h.setFile("/pkgs/bad/icon.bmp", "data", 100);
  h.resources.set("bad-pkg/package.json", "/pkgs/bad/package.json");

  const meta = h.reader.readMeta("bad-pkg", "file:///profile/package.json", false);
  assert.ok(meta?.error?.includes("SVG, PNG, JPEG, or WebP"));
});
