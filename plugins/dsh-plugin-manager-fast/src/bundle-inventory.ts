/**
 * Deep module owning bundle inventory scanning, overlay patch composition,
 * localized plugin metadata reading, and generation-guarded caching.
 *
 * Consolidates the former `OverlayPatchCache`, `FastPluginMetaReader`,
 * `PluginManager.metas`, and `readBundles()` behind one narrow interface
 * ({@link BundleInventoryReader}) and one internal seam ({@link InventoryHost}).
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Context } from "@deepseek-ai/cordis";
import type { PatchOptions } from "@deepseek-ai/cordis-plugin-include";
import { ModuleLoader, type EntryOptions } from "@deepseek-ai/cordis-plugin-loader";
import {
  assertBundlePlatform,
  bundlePatchPaths,
  composeEntries,
  evaluatePluginCompatibility,
  getDshRuntimeVersion,
  loadOverlayPatches,
  readProfileManifest,
  readProfileVersionExemptions,
  resolveBundleDir,
  UnsupportedBundlePlatformError,
  type ProfileContext,
  type ProfileManifest,
  type RuntimeResolution,
} from "@deepseek-ai/dsh-app-boot";
import { pluginEntryId } from "@deepseek-ai/dsh-host-plugin-inventory";
import { OFFICIAL_ON_DEMAND_CATALOG, OPTIONAL_BUNDLES } from "@deepseek-ai/dsh-official-bundles";
import type { LocalizedText, PluginLocalizedMeta } from "@deepseek-ai/dsh-package-manifest";
import { bundleManifest } from "@deepseek-ai/dsh-plugin-manager/operations";
import type {
  BundleInfo,
  BundleRowInfo,
  ManagementError,
  PluginEntryId,
} from "@deepseek-ai/dsh-plugin-manager/types";
import { readProfileState } from "./error.ts";
import { incompatiblePlugin, ManagementFailure } from "./failure.ts";
import { dependencySpec } from "./install-spec.ts";
import { officialBundleInstallTarget } from "./official-install-target.ts";
import { flatten } from "./patch.ts";

const LANGUAGE_ID = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;
const MAX_ICON_BYTES = 256 * 1024;
const LIST_BUNDLES_SLICE_MS = 8;
const MAX_SNAPSHOT_RETRIES = 3;

const ICON_MEDIA_TYPES = new Map([
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
]);

type DisplayFields = Record<"title" | "description", string | undefined>;

interface CachedJsonObject {
  readonly mtimeMs: number;
  readonly size: number;
  readonly value: Record<string, unknown>;
}

interface CachedFilePatches {
  readonly mtimeMs: number;
  readonly size: number;
  readonly patches: readonly PatchOptions[];
}

export interface BundlePatchSnapshot {
  readonly patches: readonly PatchOptions[];
  readonly rows: readonly EntryOptions[];
  readonly overrides: readonly string[];
}

interface CachedBundleSnapshot {
  readonly signature: string;
  readonly snapshot: BundlePatchSnapshot;
}

interface PackageBoundary {
  readonly dir: string;
  readonly manifest: Record<string, unknown>;
}

export interface InventoryDirEntry {
  readonly name: string;
  isFile(): boolean;
}

export interface InventoryStat {
  readonly mtimeMs: number;
  readonly size: number;
  isFile(): boolean;
}

export interface InventoryProfileSnapshot {
  readonly manifest: ProfileManifest;
  readonly exemptions: Record<string, string[]>;
  readonly installation: { dependencies?: Record<string, string> };
}

/** Internal seam isolating filesystem, ESM resolution, Cordis loader, and slicing for `BundleInventoryReader`. */
export interface InventoryHost {
  readonly profileDir: string;
  readonly installAnchor: string;
  readonly platform: NodeJS.Platform;
  stat(path: string): InventoryStat;
  readText(path: string): string;
  readBytes(path: string): Buffer;
  exists(path: string): boolean;
  readdir(dir: string): readonly InventoryDirEntry[];
  realpath(path: string): string;
  resolveResource(specifier: string, parentURL: string): string;
  loadOverlayPatches(file: string): readonly PatchOptions[];
  readProfileState(): InventoryProfileSnapshot;
  bundleManifest(name: string): ProfileManifest | undefined;
  resolveBundleDir(name: string): string;
  liveEntries(): ReadonlyMap<string, { entryId: PluginEntryId; baseUrl: string | undefined }>;
  runtimeVersion(): string;
  now(): number;
  yieldSlice(): Promise<void>;
  hasPluginPackages(): boolean;
  resolution(): RuntimeResolution | undefined;
  isManagementBundle(name: string): boolean;
  markManagementBundle(name: string, rows: readonly EntryOptions[]): boolean;
}

const EMPTY_SNAPSHOT: BundlePatchSnapshot = {
  patches: [],
  rows: [],
  overrides: [],
};

function defaultResolveResource(specifier: string, parentURL: string): string {
  const loader = ModuleLoader.fromInternal();
  if (loader === undefined) throw new Error("Plugin metadata requires the Node module resolver");
  const result =
    loader.version === "v2"
      ? loader.resolveSync(parentURL, { specifier, attributes: {} })
      : loader.resolveSync(specifier, parentURL, {});
  return fileURLToPath(result.url);
}

/** Production adapter wiring {@link InventoryHost} to `node:fs`, Cordis, and `@deepseek-ai/dsh-app-boot`. */
export function createNodeInventoryHost(options: {
  ctx: Context;
  profile: ProfileContext;
  isManagementBundle: (name: string) => boolean;
  markManagementBundle: (name: string, rows: readonly EntryOptions[]) => boolean;
}): InventoryHost {
  const { ctx, profile } = options;
  return {
    profileDir: profile.dir,
    installAnchor: profile.installAnchor,
    platform: process.platform,
    stat: (path) => statSync(path),
    readText: (path) => readFileSync(path, "utf8"),
    readBytes: (path) => readFileSync(path),
    exists: existsSync,
    readdir: (dir) => readdirSync(dir, { withFileTypes: true }),
    realpath: (path) => realpathSync(path),
    resolveResource: defaultResolveResource,
    loadOverlayPatches: (file) => loadOverlayPatches("dsh", file),
    readProfileState: () =>
      readProfileState(() => ({
        manifest: readProfileManifest("dsh", profile.dir),
        exemptions: readProfileVersionExemptions(profile.dir),
        installation: JSON.parse(readFileSync(profile.installAnchor, "utf8")) as {
          dependencies?: Record<string, string>;
        },
      })),
    bundleManifest: (name) => bundleManifest(name, profile.dir, profile.installAnchor),
    resolveBundleDir: (name) => resolveBundleDir("dsh", name, profile.installAnchor, profile.dir),
    liveEntries: () => {
      const live = new Map<string, { entryId: PluginEntryId; baseUrl: string | undefined }>();
      for (const entry of ctx.loader.entries()) {
        if (typeof entry.options.id === "string") {
          live.set(entry.options.id, {
            entryId: pluginEntryId(entry.id),
            baseUrl: entry.parent.tree.ctx.baseUrl,
          });
        }
      }
      return live;
    },
    runtimeVersion: getDshRuntimeVersion,
    now: () => performance.now(),
    yieldSlice: () => new Promise((done) => setImmediate(done)),
    hasPluginPackages: () => ctx.get("pluginPackages") !== undefined,
    resolution: () => ctx.get("pluginPackages")?.resolution,
    isManagementBundle: options.isManagementBundle,
    markManagementBundle: options.markManagementBundle,
  };
}

function bundleSelection(manifest: ProfileManifest): string[] {
  const bundles = manifest.dsh?.profile?.bundles;
  return Array.isArray(bundles)
    ? bundles.filter((item): item is string => typeof item === "string")
    : [];
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function managementError(error: unknown): ManagementError {
  if (error instanceof UnsupportedBundlePlatformError)
    return { code: "unsupported-platform", platforms: [...error.platforms] };
  if (!(error instanceof ManagementFailure))
    return { code: "operation-error", diagnostic: messageOf(error) };
  return {
    code: error.code,
    ...(error.incompatible === undefined ? {} : { incompatible: error.incompatible }),
  };
}

function barePackageName(specifier: string): string | undefined {
  if (
    specifier.length === 0 ||
    specifier.startsWith(".") ||
    specifier.startsWith("/") ||
    specifier.startsWith("#")
  ) {
    return undefined;
  }
  if (/^[A-Za-z][A-Za-z\d+.-]*:/u.test(specifier)) return undefined;
  if (specifier.startsWith("@")) {
    const slash = specifier.indexOf("/");
    if (slash <= 1) return undefined;
    const next = specifier.indexOf("/", slash + 1);
    const name = next === -1 ? specifier : specifier.slice(0, next);
    return name.length > slash + 1 ? name : undefined;
  }
  const slash = specifier.indexOf("/");
  return slash === -1 ? specifier : specifier.slice(0, slash);
}

function missingResource(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return (
    code === "ERR_PACKAGE_PATH_NOT_EXPORTED" ||
    code === "ERR_MODULE_NOT_FOUND" ||
    code === "MODULE_NOT_FOUND" ||
    code === "ENOENT" ||
    code === "ENOTDIR"
  );
}

function objectOf(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${path} must be an object`);
  }
  return value as Record<string, unknown>;
}

function textOf(value: unknown, path: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "")
    throw new Error(`${path} must be a non-empty string`);
  return value;
}

function fallbackText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function localizedText(
  field: keyof DisplayFields,
  dictionaries: Map<string, DisplayFields>,
  fallback: string | undefined,
  finalFallback: string,
): LocalizedText | undefined {
  const entries = [...dictionaries].flatMap(([language, fields]): [string, string][] => {
    const value = fields[field];
    return value === undefined ? [] : [[language, value]];
  });
  if (entries.length === 0) return fallback;
  return { en: fallback ?? finalFallback, ...Object.fromEntries(entries) };
}

/**
 * Deep module owning bundle inventory reads, overlay patch composition,
 * localized plugin metadata resolution, and unified generation-based caching.
 */
export class BundleInventoryReader {
  private readonly patchFiles = new Map<string, CachedFilePatches>();
  private readonly bundleSnapshots = new Map<string, CachedBundleSnapshot>();
  private readonly jsonCache = new Map<string, CachedJsonObject>();
  /** Maps `startDir\0packageName` to its `package.json` path (manifest contents always stay stat-validated via `jsonCache`). */
  private readonly packageRootPaths = new Map<string, string | null>();
  private readonly metas = new Map<string, PluginLocalizedMeta | undefined>();
  private metasResolution: RuntimeResolution | undefined;
  private generation = 0;

  constructor(private readonly host: InventoryHost) {}

  /** Clear all cached inventory data and advance the generation so in-flight scans retry on fresh state. */
  invalidate(): void {
    this.generation += 1;
    this.patchFiles.clear();
    this.bundleSnapshots.clear();
    this.jsonCache.clear();
    this.packageRootPaths.clear();
    this.metas.clear();
  }

  /**
   * Read display metadata for one configured plugin or bundle package.
   * Returns `undefined` when `pluginPackages` is absent and `requirePluginPackages` is true.
   */
  readMeta(
    specifier: string,
    parentURL: string,
    requirePluginPackages = true,
  ): PluginLocalizedMeta | undefined {
    if (requirePluginPackages && !this.host.hasPluginPackages()) return undefined;
    this.syncResolution();
    const key = JSON.stringify([specifier, parentURL]);
    if (requirePluginPackages && this.metas.has(key)) return this.metas.get(key);
    const meta = this.readMetaUncached(specifier, parentURL);
    if (requirePluginPackages && meta?.error === undefined) this.metas.set(key, meta);
    return meta;
  }

  /** Read and compose every overlay patch declared by `info.dsh.bundle` under `dir`. */
  readBundlePatch(dir: string, info: ProfileManifest): BundlePatchSnapshot {
    const bundle = info.dsh?.bundle;
    if (bundle === undefined) return EMPTY_SNAPSHOT;
    const patchPaths = bundlePatchPaths(dir, bundle);
    if (patchPaths.length === 0) return EMPTY_SNAPSHOT;

    const sigParts: string[] = [];
    const allPatches: PatchOptions[] = [];
    for (const file of patchPaths) {
      const patches = this.loadPatchFile(file);
      const entry = this.patchFiles.get(file);
      sigParts.push(`${file}:${String(entry?.mtimeMs ?? -1)}:${String(entry?.size ?? -1)}`);
      allPatches.push(...patches);
    }
    const signature = sigParts.join("|");
    const cached = this.bundleSnapshots.get(dir);
    if (cached !== undefined && cached.signature === signature) {
      return cached.snapshot;
    }

    const rows = flatten(composeEntries([allPatches.filter((item) => item.insert !== undefined)]));
    const declared = new Set<string>();
    for (const row of rows) {
      if (typeof row.id === "string" && typeof row.name === "string" && row.group !== true) {
        declared.add(row.id);
      }
    }
    const overrides = [
      ...new Set(
        allPatches.flatMap((item) =>
          item.insert === undefined && typeof item.id === "string" && !declared.has(item.id)
            ? [item.id]
            : [],
        ),
      ),
    ];
    const snapshot: BundlePatchSnapshot = { patches: allPatches, rows, overrides };
    this.bundleSnapshots.set(dir, { signature, snapshot });
    return snapshot;
  }

  /**
   * Read the bundle inventory before update eligibility, yielding between CPU slices.
   * Restarts cleanly if `invalidate()` or a runtime resolution swap fires during a yield
   * so callers never observe a torn pre-/post-mutation snapshot.
   */
  async listBundles(only?: ReadonlySet<string>): Promise<Omit<BundleInfo, "update">[]> {
    for (let attempt = 0; attempt <= MAX_SNAPSHOT_RETRIES; attempt += 1) {
      this.syncResolution();
      const startGeneration = this.generation;
      const result = await this.scanBundlesOnce(only, startGeneration);
      if (result !== "restarted") return result;
    }
    // Bounded retry fallback: perform one final pass under the current generation.
    this.syncResolution();
    const finalResult = await this.scanBundlesOnce(only, undefined);
    return finalResult === "restarted" ? [] : finalResult;
  }

  private syncResolution(): void {
    const current = this.host.resolution();
    if (current !== this.metasResolution) {
      this.metasResolution = current;
      this.metas.clear();
      this.jsonCache.clear();
      this.packageRootPaths.clear();
      this.generation += 1;
    }
  }

  private async scanBundlesOnce(
    only: ReadonlySet<string> | undefined,
    expectedGeneration: number | undefined,
  ): Promise<Omit<BundleInfo, "update">[] | "restarted"> {
    const { manifest, exemptions, installation } = this.host.readProfileState();
    const selected = bundleSelection(manifest);
    const recorded = manifest.dependencies ?? {};
    const dependencies = Object.keys(recorded);
    const catalog = new Map(OFFICIAL_ON_DEMAND_CATALOG.map((entry) => [entry.packageName, entry]));
    const names = [
      ...new Set([
        ...selected,
        ...dependencies,
        ...Object.keys(installation.dependencies ?? {}),
        ...catalog.keys(),
      ]),
    ].filter((name) => only?.has(name) ?? true);
    const live = this.host.liveEntries();
    const bundles: Omit<BundleInfo, "update">[] = [];
    const runtimeVersion = this.host.runtimeVersion();

    let sliceStart = this.host.now();
    const maybeYield = async (): Promise<boolean> => {
      if (this.host.now() - sliceStart >= LIST_BUNDLES_SLICE_MS) {
        await this.host.yieldSlice();
        this.syncResolution();
        sliceStart = this.host.now();
        if (expectedGeneration !== undefined && this.generation !== expectedGeneration) {
          return true;
        }
      }
      return false;
    };

    for (const name of names) {
      if (await maybeYield()) return "restarted";
      const installed = dependencies.includes(name);
      const optional = OPTIONAL_BUNDLES.some((bundle) => bundle === name);
      const enabled = selected.includes(name);
      const shipped = Object.hasOwn(installation.dependencies ?? {}, name);
      const offered = catalog.get(name);
      const official = optional || offered !== undefined;
      let target: Pick<BundleInfo, "installTarget"> = {};
      let targetError: ManagementError | undefined;
      if (offered !== undefined) {
        try {
          target = {
            installTarget: officialBundleInstallTarget(
              name,
              this.host.installAnchor,
              runtimeVersion,
            ),
          };
        } catch (error) {
          targetError = managementError(error);
        }
      }
      const catalogMeta = offered === undefined ? {} : { meta: offered.meta };
      if (offered !== undefined && !installed && !shipped) {
        let platformError: ManagementError | undefined;
        try {
          assertBundlePlatform(offered.platforms, this.host.platform);
        } catch (error) {
          platformError = managementError(error);
        }
        const error =
          platformError ?? targetError ?? (enabled ? { code: "not-bundle" as const } : undefined);
        bundles.push({
          name,
          official,
          availability: "missing",
          ...catalogMeta,
          ...target,
          enabled,
          installed,
          optional,
          ...(platformError?.code === "unsupported-platform" ? { listedByDefault: false } : {}),
          removable: enabled,
          rows: [],
          overrides: [],
          ...(error === undefined ? {} : { error }),
        });
        continue;
      }
      const owned = installed && !shipped;
      const removable = owned || (enabled && !installed && !shipped);
      const sourceOf = (packageName?: string): { source?: string } =>
        owned
          ? {
              source: dependencySpec(
                name,
                recorded[name] as string,
                this.host.profileDir,
                packageName,
              ),
            }
          : {};
      let readOnlyReason: "management-required" | undefined = this.host.isManagementBundle(name)
        ? "management-required"
        : undefined;
      let availability: BundleInfo["availability"] = "missing";
      let version: string | undefined;
      let listing: Pick<BundleInfo, "listedByDefault"> = {};
      try {
        const info = this.host.bundleManifest(name);
        availability = shipped ? "installation" : "profile";
        if (info === undefined) {
          if (enabled || offered !== undefined) {
            bundles.push({
              name,
              official,
              availability,
              ...catalogMeta,
              ...target,
              ...sourceOf(),
              enabled,
              installed,
              optional,
              removable: removable && readOnlyReason === undefined,
              ...(readOnlyReason === undefined ? {} : { readOnlyReason }),
              error: targetError ?? { code: "not-bundle" },
              rows: [],
              overrides: [],
            });
          }
          continue;
        }
        const dir = this.host.resolveBundleDir(name);
        let snapshot: BundlePatchSnapshot | undefined;
        let snapshotError: unknown;
        try {
          snapshot = this.readBundlePatch(dir, info);
          if (readOnlyReason === undefined && this.host.markManagementBundle(name, snapshot.rows)) {
            readOnlyReason = "management-required";
          }
        } catch (error) {
          snapshotError = error;
        }
        version = info.version;
        const listedByDefault = info.dsh?.bundle?.listedByDefault;
        const listingDiagnostic =
          listedByDefault === undefined || typeof listedByDefault === "boolean"
            ? undefined
            : "dsh.bundle.listedByDefault must be a boolean";
        if (typeof listedByDefault === "boolean") listing = { listedByDefault };
        const compatibility = evaluatePluginCompatibility(info, exemptions);
        if (compatibility !== undefined && !compatibility.exempted) {
          throw new ManagementFailure("incompatible-version", [incompatiblePlugin(compatibility)]);
        }
        const [metaName, metaBase] = [
          info.name ?? name,
          pathToFileURL(join(dir, "package.json")).href,
        ];
        const read: BundleInfo["meta"] =
          offered?.meta ?? this.readMeta(metaName, metaBase, this.host.hasPluginPackages());
        const meta =
          listingDiagnostic === undefined
            ? read
            : {
                ...read,
                error:
                  read?.error === undefined
                    ? listingDiagnostic
                    : `${read.error}; ${listingDiagnostic}`,
              };
        let platformError: ManagementError | undefined;
        try {
          assertBundlePlatform(info.dsh?.bundle?.platforms, this.host.platform);
        } catch (error) {
          platformError = managementError(error);
        }
        if (platformError?.code === "unsupported-platform") listing = { listedByDefault: false };
        const error = platformError ?? targetError;
        if (snapshotError !== undefined) throw snapshotError;

        const declared = await this.declaredRowsFromSnapshot(dir, snapshot!, live, maybeYield);
        if (declared === "restarted") return "restarted";
        bundles.push({
          name,
          official,
          availability,
          ...listing,
          ...target,
          ...(version === undefined ? {} : { version }),
          ...(info.description === undefined || info.description === ""
            ? {}
            : { description: info.description }),
          ...(meta === undefined ? {} : { meta }),
          ...sourceOf(info.name),
          enabled,
          installed,
          optional,
          removable: removable && readOnlyReason === undefined,
          ...(readOnlyReason === undefined ? {} : { readOnlyReason }),
          ...declared,
          ...(error === undefined ? {} : { error }),
        });
      } catch (error) {
        if (enabled || installed || optional || offered !== undefined) {
          bundles.push({
            name,
            official,
            availability,
            ...listing,
            ...catalogMeta,
            ...target,
            ...(version === undefined ? {} : { version }),
            ...sourceOf(),
            enabled,
            installed,
            optional,
            removable: removable && readOnlyReason === undefined,
            ...(readOnlyReason === undefined ? {} : { readOnlyReason }),
            error: targetError ?? managementError(error),
            rows: [],
            overrides: [],
          });
        }
      }
    }
    if (expectedGeneration !== undefined && this.generation !== expectedGeneration) {
      return "restarted";
    }
    return bundles;
  }

  private async declaredRowsFromSnapshot(
    dir: string,
    snapshot: BundlePatchSnapshot,
    live: ReadonlyMap<string, { entryId: PluginEntryId; baseUrl: string | undefined }>,
    maybeYield: () => Promise<boolean>,
  ): Promise<Pick<BundleInfo, "rows" | "overrides"> | "restarted"> {
    const rows: BundleRowInfo[] = [];
    const fallbackBase = pathToFileURL(join(dir, "package.json")).href;
    for (const row of snapshot.rows) {
      if (typeof row.id !== "string" || typeof row.name !== "string" || row.group === true)
        continue;
      if (await maybeYield()) return "restarted";
      const active = live.get(row.id);
      const entryId = active?.entryId;
      const base = active?.baseUrl ?? fallbackBase;
      const meta = this.readMeta(row.name, base);
      rows.push({
        rowId: row.id,
        moduleName: row.name,
        ...(entryId === undefined ? {} : { entryId }),
        ...(meta === undefined ? {} : { meta }),
      });
    }
    return { rows, overrides: [...snapshot.overrides] };
  }

  private loadPatchFile(file: string): readonly PatchOptions[] {
    let mtimeMs: number;
    let size: number;
    try {
      const stats = this.host.stat(file);
      mtimeMs = stats.mtimeMs;
      size = stats.size;
    } catch {
      this.patchFiles.delete(file);
      return this.host.loadOverlayPatches(file);
    }

    const cached = this.patchFiles.get(file);
    if (cached !== undefined && cached.mtimeMs === mtimeMs && cached.size === size) {
      return cached.patches;
    }

    const patches = this.host.loadOverlayPatches(file);
    this.patchFiles.set(file, { mtimeMs, size, patches });
    return patches;
  }

  private optionalResourcePath(specifier: string, parentURL: string): string | undefined {
    try {
      return this.host.resolveResource(specifier, parentURL);
    } catch (error) {
      if (missingResource(error)) return undefined;
      throw error;
    }
  }

  private readMetaUncached(specifier: string, parentURL: string): PluginLocalizedMeta | undefined {
    const packageName = barePackageName(specifier);
    if (packageName === undefined) return undefined;
    try {
      const englishPath = this.optionalResourcePath(`${specifier}/locale/en.json`, parentURL);
      const manifestPath =
        packageName === specifier
          ? this.optionalResourcePath(`${specifier}/package.json`, parentURL)
          : undefined;
      const manifest = manifestPath === undefined ? undefined : this.readJsonObject(manifestPath);
      const boundary =
        manifestPath !== undefined && manifest !== undefined
          ? { dir: dirname(manifestPath), manifest }
          : englishPath === undefined
            ? undefined
            : this.findOwningPackage(dirname(englishPath), packageName);
      const dictionaries =
        englishPath === undefined
          ? new Map<string, DisplayFields>()
          : this.dictionariesOf(englishPath, specifier, packageName, parentURL, boundary);
      const title = localizedText("title", dictionaries, fallbackText(manifest?.name), specifier);
      const description = localizedText(
        "description",
        dictionaries,
        fallbackText(manifest?.description),
        "",
      );
      const text = {
        ...(title === undefined ? {} : { title }),
        ...(description === undefined ? {} : { description }),
      };
      let icon: string | undefined;
      try {
        icon = this.iconOf(specifier, packageName, parentURL, manifestPath, manifest?.icon);
      } catch (error) {
        return { ...text, error: `Plugin metadata for ${specifier}: ${String(error)}` };
      }
      if (title === undefined && description === undefined && icon === undefined) return undefined;
      return { ...text, ...(icon === undefined ? {} : { icon }) };
    } catch (error) {
      return { error: `Plugin metadata for ${specifier}: ${String(error)}` };
    }
  }

  private readJsonObject(file: string): Record<string, unknown> {
    let mtimeMs: number | undefined;
    let size: number | undefined;
    try {
      const stats = this.host.stat(file);
      mtimeMs = stats.mtimeMs;
      size = stats.size;
      const cached = this.jsonCache.get(file);
      if (cached !== undefined && cached.mtimeMs === mtimeMs && cached.size === size) {
        return cached.value;
      }
    } catch {
      this.jsonCache.delete(file);
    }

    let contents: unknown;
    try {
      contents = JSON.parse(this.host.readText(file));
    } catch (error) {
      throw new Error(`${file}: ${String(error)}`);
    }
    const obj = objectOf(contents, file);
    if (mtimeMs !== undefined && size !== undefined) {
      this.jsonCache.set(file, { mtimeMs, size, value: obj });
    }
    return obj;
  }

  private findOwningPackage(startDir: string, packageName: string): PackageBoundary | undefined {
    const cacheKey = `${startDir}\0${packageName}`;
    const cachedPath = this.packageRootPaths.get(cacheKey);
    if (cachedPath !== undefined) {
      if (cachedPath === null) return undefined;
      try {
        const manifest = this.readJsonObject(cachedPath);
        if (manifest.name === packageName) {
          return { dir: dirname(cachedPath), manifest };
        }
      } catch {
        // Cached manifest was deleted or modified; fall through to re-discover.
      }
      this.packageRootPaths.delete(cacheKey);
    }

    for (let directory = startDir; ; directory = dirname(directory)) {
      const manifestPath = join(directory, "package.json");
      if (this.host.exists(manifestPath)) {
        try {
          const manifest = this.readJsonObject(manifestPath);
          if (manifest.name === packageName) {
            this.packageRootPaths.set(cacheKey, manifestPath);
            return { dir: directory, manifest };
          }
        } catch {
          // Ignore unreadable ancestor package.json and continue walking up.
        }
      }
      if (dirname(directory) === directory) {
        this.packageRootPaths.set(cacheKey, null);
        return undefined;
      }
    }
  }

  private hasDirectLocaleWildcardExport(
    boundary: PackageBoundary | undefined,
    specifier: string,
    packageName: string,
    englishPath: string,
  ): boolean {
    if (boundary === undefined) return false;
    const exportsField = boundary.manifest.exports;
    if (typeof exportsField !== "object" || exportsField === null || Array.isArray(exportsField))
      return false;
    const subpath = specifier === packageName ? "" : specifier.slice(packageName.length);
    const exportKey = `.${subpath}/locale/*.json`;
    const target = (exportsField as Record<string, unknown>)[exportKey];
    if (typeof target !== "string" || !target.startsWith("./") || !target.endsWith("/*.json"))
      return false;
    const expectedDir = resolve(boundary.dir, target.slice(0, -"/*.json".length));
    try {
      return this.host.realpath(expectedDir) === this.host.realpath(dirname(englishPath));
    } catch {
      return false;
    }
  }

  private dictionariesOf(
    englishPath: string,
    specifier: string,
    packageName: string,
    parentURL: string,
    boundary: PackageBoundary | undefined,
  ): Map<string, DisplayFields> {
    const localeDir = dirname(englishPath);
    const directWildcard = this.hasDirectLocaleWildcardExport(
      boundary,
      specifier,
      packageName,
      englishPath,
    );
    const dictionaries = new Map<string, DisplayFields>();
    for (const entry of this.host.readdir(localeDir)) {
      if (!entry.name.endsWith(".json")) continue;
      const resource = `${specifier}/locale/${entry.name}`;
      const language = entry.name.slice(0, -5);
      if (!LANGUAGE_ID.test(language))
        throw new Error(`${resource} must use a language id as its filename`);
      const id = language.toLowerCase();
      if (dictionaries.has(id)) throw new Error(`${resource} duplicates locale ${id}`);
      let file: string;
      if (directWildcard && entry.isFile()) {
        file = join(localeDir, entry.name);
      } else {
        file = this.host.resolveResource(resource, parentURL);
        if (dirname(file) !== localeDir) {
          throw new Error(
            `${resource}: ${file} must share the English locale directory ${localeDir}`,
          );
        }
      }
      const parsed = this.readJsonObject(file);
      const meta = parsed.meta === undefined ? undefined : objectOf(parsed.meta, `${file}: meta`);
      dictionaries.set(id, {
        title: textOf(meta?.title, `${file}: meta.title`),
        description: textOf(meta?.description, `${file}: meta.description`),
      });
    }
    return dictionaries;
  }

  private iconOf(
    specifier: string,
    packageName: string,
    parentURL: string,
    manifestPath: string | undefined,
    value: unknown,
  ): string | undefined {
    const icon = manifestPath === undefined ? undefined : textOf(value, `${manifestPath}: icon`);
    let target: string;
    let label: string;
    if (manifestPath !== undefined && icon !== undefined) {
      if (isAbsolute(icon) || win32.isAbsolute(icon) || /^[A-Za-z][A-Za-z\d+.-]*:/u.test(icon)) {
        throw new Error(`${manifestPath}: icon must be a relative file path`);
      }
      label = manifestPath;
      const root = this.host.realpath(dirname(manifestPath));
      target = resolve(root, icon);
      const local = relative(root, this.host.realpath(target));
      if (local === ".." || local.startsWith(`..${sep}`) || isAbsolute(local)) {
        throw new Error(`${label}: icon must remain inside its manifest directory`);
      }
    } else {
      const exported = this.optionalResourcePath(`${specifier}/icon`, parentURL);
      if (exported === undefined) return undefined;
      target = label = exported;
      const owner = this.findOwningPackage(dirname(this.host.realpath(target)), packageName);
      if (owner === undefined) {
        throw new Error(
          `${this.host.realpath(target)}: icon must remain inside its package directory`,
        );
      }
    }
    const mediaType = ICON_MEDIA_TYPES.get(extname(target).toLowerCase());
    if (mediaType === undefined) throw new Error(`${label}: icon must be SVG, PNG, JPEG, or WebP`);
    const file = this.host.realpath(target);
    const stat = this.host.stat(file);
    if (!stat.isFile()) throw new Error(`${label}: icon must be a regular file`);
    if (stat.size > MAX_ICON_BYTES) throw new Error(`${label}: icon exceeds 256 KiB`);
    const bytes = this.host.readBytes(file);
    if (bytes.length > MAX_ICON_BYTES) throw new Error(`${label}: icon exceeds 256 KiB`);
    return `data:${mediaType};base64,${bytes.toString("base64")}`;
  }
}
