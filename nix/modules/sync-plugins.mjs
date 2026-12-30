#!/usr/bin/env node
/**
 * Idempotent declarative plugin synchronizer for DeepSeek Harness profiles.
 *
 * Manages only plugins declared in the Nix-generated manifest, recording their
 * resolved package names in `<profile>/.dsh-wox-managed.json` so user-installed
 * plugins and mutable Settings (`cordis.patch.yml`, `settings.yaml`) remain
 * untouched.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const MANAGED_FILENAME = ".dsh-wox-managed.json";

function readJson(path) {
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function resolveFilePackageName(spec) {
  if (!spec.startsWith("file:")) return undefined;
  const dir = spec.slice("file:".length);
  const pkg = readJson(join(dir, "package.json"));
  return typeof pkg?.name === "string" && pkg.name.length > 0 ? pkg.name : undefined;
}

function readProfileState(profileDir) {
  const pkg = readJson(join(profileDir, "package.json")) ?? {};
  const deps = pkg.dependencies && typeof pkg.dependencies === "object" ? pkg.dependencies : {};
  const bundles = Array.isArray(pkg.dsh?.profile?.bundles) ? pkg.dsh.profile.bundles : [];
  return { deps, bundles };
}

function runDshPlugin(dshBin, homeDir, profile, args, dryRun) {
  const fullArgs = ["plugin", "--profile", profile, ...args];
  if (dryRun) {
    console.log(`[dry-run] DSH_HOME=${homeDir} ${dshBin} ${fullArgs.join(" ")}`);
    return;
  }
  const res = spawnSync(dshBin, fullArgs, {
    env: { ...process.env, DSH_HOME: homeDir },
    stdio: "inherit",
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`dsh ${fullArgs.join(" ")} exited with status ${res.status}`);
  }
}

function isSatisfied(state, desired) {
  const { deps, bundles } = state;
  if (desired.name !== undefined) {
    const currentSpec = deps[desired.name];
    if (currentSpec !== desired.spec) return false;
    // Ensure a bundle plugin is also listed in dsh.profile.bundles.
    if (desired.isBundle && !bundles.includes(desired.name)) return false;
    return true;
  }
  return Object.values(deps).includes(desired.spec) || Object.hasOwn(deps, desired.spec);
}

function isFileBundle(spec) {
  if (!spec.startsWith("file:")) return false;
  const dir = spec.slice("file:".length);
  const pkg = readJson(join(dir, "package.json"));
  return Boolean(pkg?.dsh?.bundle?.patch);
}

function syncProfile(dshBin, homeDir, profile, profileConfig, dryRun) {
  const profileDir = join(homeDir, "profiles", profile);
  const managedPath = join(profileDir, MANAGED_FILENAME);
  const prevManaged = readJson(managedPath);
  const prevNames = new Set(Array.isArray(prevManaged?.plugins) ? prevManaged.plugins : []);

  const desiredEntries = (profileConfig.plugins ?? []).map((spec) => ({
    spec,
    name: resolveFilePackageName(spec),
    isBundle: isFileBundle(spec),
  }));

  let state = readProfileState(profileDir);
  const nextManagedNames = new Set();

  for (const desired of desiredEntries) {
    if (isSatisfied(state, desired)) {
      if (desired.name !== undefined) {
        nextManagedNames.add(desired.name);
      } else {
        const matched = Object.entries(state.deps).find(
          ([k, v]) => v === desired.spec || k === desired.spec,
        )?.[0];
        if (matched !== undefined) nextManagedNames.add(matched);
      }
      continue;
    }

    const beforeKeys = new Set(Object.keys(state.deps));
    runDshPlugin(dshBin, homeDir, profile, ["add", desired.spec], dryRun);

    if (!dryRun) {
      state = readProfileState(profileDir);
      if (desired.name !== undefined) {
        nextManagedNames.add(desired.name);
      } else {
        const added =
          Object.keys(state.deps).find((k) => !beforeKeys.has(k)) ??
          Object.entries(state.deps).find(
            ([k, v]) => v === desired.spec || k === desired.spec,
          )?.[0];
        if (added !== undefined) nextManagedNames.add(added);
      }
    } else if (desired.name !== undefined) {
      nextManagedNames.add(desired.name);
    }
  }

  if (profileConfig.pruneRemoved === true) {
    for (const oldName of prevNames) {
      if (nextManagedNames.has(oldName)) continue;
      if (!Object.hasOwn(state.deps, oldName)) continue;
      runDshPlugin(dshBin, homeDir, profile, ["remove", oldName], dryRun);
      if (!dryRun) {
        state = readProfileState(profileDir);
      }
    }
  }

  if (!dryRun) {
    mkdirSync(profileDir, { recursive: true });
    const serialized = `${JSON.stringify({ plugins: [...nextManagedNames].sort() }, null, 2)}\n`;
    const existing = existsSync(managedPath) ? readFileSync(managedPath, "utf8") : undefined;
    if (existing !== serialized) {
      writeFileSync(managedPath, serialized);
    }
  }
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const positional = args.filter((a) => a !== "--dry-run");
  const [dshBin, manifestPath] = positional;
  if (!dshBin || !manifestPath) {
    console.error("usage: sync-plugins.mjs [--dry-run] <dsh-bin> <manifest.json>");
    process.exit(2);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const homeDir = manifest.homeDir;
  const profiles = manifest.profiles ?? {};

  for (const [profile, profileConfig] of Object.entries(profiles)) {
    syncProfile(dshBin, homeDir, profile, profileConfig, dryRun);
  }
}

main();
