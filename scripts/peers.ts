/**
 * Unified DeepSeek Harness peer dependency linker for the `dsh-wox` workspace.
 *
 * Locates the active DSH `node_modules` directory (from `DSH_NODE_MODULES` or
 * the `dsh` binary on `PATH`) and atomically links every entry declared in the
 * root `package.json`'s `dshPeers` array into `<workspaceRoot>/node_modules/`.
 *
 * All workspace plugins inherit these symlinks via standard upward Node/Bun/TS
 * module resolution without duplicating per-plugin `node_modules/` directories.
 */

import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const DEFAULT_DSH_PEERS = [
  "@deepseek-ai",
  "@types",
  "koffi",
  "node-pty",
  "execa",
  "hosted-git-info",
  "semver",
  "yaml",
  "zod",
] as const;

export const WORKSPACE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function readDeclaredPeers(workspaceRoot: string): readonly string[] {
  const pkgPath = join(workspaceRoot, "package.json");
  if (!existsSync(pkgPath)) return DEFAULT_DSH_PEERS;
  try {
    const raw = JSON.parse(readFileSync(pkgPath, "utf8")) as { dshPeers?: unknown };
    if (
      Array.isArray(raw.dshPeers) &&
      raw.dshPeers.every((x): x is string => typeof x === "string")
    ) {
      return raw.dshPeers;
    }
  } catch {
    // Fall back to default peer list if manifest cannot be read.
  }
  return DEFAULT_DSH_PEERS;
}

export function resolveDshNodeModules(): string | undefined {
  if (process.env.DSH_NODE_MODULES && existsSync(process.env.DSH_NODE_MODULES)) {
    return resolve(process.env.DSH_NODE_MODULES);
  }
  const which = spawnSync("which", ["dsh"], { encoding: "utf8" });
  if (which.status === 0) {
    const dshBin = which.stdout.trim();
    if (dshBin.length > 0) {
      const real = realpathSync(dshBin);
      const candidate = resolve(
        dirname(real),
        "..",
        "lib",
        "node_modules",
        "@deepseek-ai",
        "dsh",
        "node_modules",
      );
      if (existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function linkDirectoryAtomic(target: string, link: string): void {
  try {
    if (readlinkSync(link) === target) return;
  } catch {
    // Missing or non-symlink — proceed to replace.
  }

  mkdirSync(dirname(link), { recursive: true });
  const tmpLink = `${link}.tmp-${process.pid}-${Math.random().toString(36).slice(2)}`;
  try {
    symlinkSync(target, tmpLink, "dir");
    try {
      const st = lstatSync(link);
      if (!st.isSymbolicLink()) {
        rmSync(link, { recursive: true, force: true });
      }
    } catch {
      // Destination does not exist yet.
    }
    renameSync(tmpLink, link);
  } catch {
    rmSync(tmpLink, { force: true });
    // Another parallel workspace task may have linked the exact target concurrently.
    try {
      if (readlinkSync(link) === target) return;
    } catch {
      // Fall through to non-atomic replacement as last resort.
    }
    rmSync(link, { recursive: true, force: true });
    symlinkSync(target, link, "dir");
  }
}

function ensureRealDirectory(dir: string): void {
  try {
    const st = lstatSync(dir);
    if (st.isSymbolicLink() || !st.isDirectory()) {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // Directory does not exist yet.
  }
  mkdirSync(dir, { recursive: true });
}

/**
 * Ensure all unified DSH peer symlinks exist in `<workspaceRoot>/node_modules/`.
 * Scoped entries (`@scope`) are linked per package inside a real directory so
 * devDependencies installed under the same scope (e.g. `@types/react`,
 * `@deepseek-ai/dsh-client-store`) coexist with DSH host peers.
 * Returns the resolved `DSH_NODE_MODULES` path when found.
 */
export function ensurePeerSymlinks(workspaceRoot = WORKSPACE_ROOT): string | undefined {
  const lobePkg = process.env.LOBE_FILEICON_PACKAGE;
  if (lobePkg && existsSync(lobePkg)) {
    const lobeScope = join(workspaceRoot, "node_modules", "@lobehub");
    ensureRealDirectory(lobeScope);
    linkDirectoryAtomic(resolve(lobePkg), join(lobeScope, "assets-fileicon"));
  }

  const dshNm = resolveDshNodeModules();
  if (dshNm === undefined) return undefined;

  const peers = readDeclaredPeers(workspaceRoot);
  for (const entry of peers) {
    const target = join(dshNm, entry);
    if (!existsSync(target)) continue;
    if (entry.startsWith("@")) {
      const scopeDir = join(workspaceRoot, "node_modules", entry);
      ensureRealDirectory(scopeDir);
      for (const pkg of readdirSync(target)) {
        linkDirectoryAtomic(join(target, pkg), join(scopeDir, pkg));
      }
      continue;
    }
    linkDirectoryAtomic(target, join(workspaceRoot, "node_modules", entry));
  }
  return dshNm;
}

if (import.meta.main) {
  const dshNm = ensurePeerSymlinks(WORKSPACE_ROOT);
  if (dshNm === undefined) {
    console.warn(
      "dsh-wox: could not locate DSH node_modules (set DSH_NODE_MODULES or ensure `dsh` is on PATH)",
    );
  }
}
