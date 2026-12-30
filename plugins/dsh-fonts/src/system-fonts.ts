/**
 * Cross-platform Host system font enumeration with accurate monospace detection.
 *
 * - Linux (and fontconfig-equipped POSIX): runs `fc-list` asynchronously and
 *   combines fontconfig `spacing` (`>= 90`, covering `FC_DUAL` CJK mono,
 *   `FC_MONO`, and `FC_CHARCELL`) with bounded async SFNT header inspection
 *   (`post.isFixedPitch`, `OS/2.panose`, `cmap`+`hmtx`) for variable/CJK fonts
 *   whose fontconfig cache omits spacing. Excludes color emoji, pure symbol/icon
 *   fonts (no Latin `en` coverage), and proportional Nerd Font variants (`Propo`)
 *   from monospace results while keeping all families in the general font list.
 * - macOS (`darwin`): queries AppKit `NSFontManager` via JXA (`osascript -l JavaScript`),
 *   reading native localized names and `isFixedPitch` / `NSFixedPitchFontMask`,
 *   falling back to `fc-list` if `osascript` is unavailable.
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { inspectSfntMonospace } from "./sfnt.ts";
import type { SystemFontInfo, SystemFontsResponse } from "./shared.ts";

const execFileAsync = promisify(execFile);

const FC_LIST_FORMAT = "%{family}\t%{spacing}\t%{color}\t%{symbol}\t%{lang}\t%{file}\t%{index}\n";
const COMMAND_TIMEOUT_MS = 10_000;
const COMMAND_MAX_BUFFER = 32 * 1024 * 1024;
const SFNT_PROBE_CONCURRENCY = 16;

const GARBAGE_ALIAS_RE = /^[_\-\s.]+$/u;
const PROPORTIONAL_NERD_RE = /\bpropo\b/iu;
const NON_ASCII_RE = /[^\x20-\x7e]/u;
const STYLE_SUFFIX_RE =
  /\s+(thin|hairline|extralight|extra\s*light|ultralight|ultra\s*light|light|book|regular|normal|medium|semibold|semi\s*bold|demibold|demi\s*bold|bold|extrabold|extra\s*bold|ultrabold|ultra\s*bold|black|heavy|italic|oblique|condensed|expanded|narrow|wide)(\s+(italic|oblique))?$/iu;

const MACOS_JXA_SCRIPT = `
ObjC.import('AppKit');
const fm = $.NSFontManager.sharedFontManager;
const families = fm.availableFontFamilies;
const count = families.count;
const results = [];
const FIXED_PITCH_MASK = 1 << 10;
for (let i = 0; i < count; i++) {
  const nsFamily = families.objectAtIndex(i);
  const family = ObjC.unwrap(nsFamily);
  if (!family) continue;
  const nsLocalized = fm.localizedNameForFamilyFace(nsFamily, $());
  const localized = nsLocalized ? ObjC.unwrap(nsLocalized) : '';
  let monospace = false;
  try {
    const font = fm.fontWithFamilyTraitsWeightSize(nsFamily, 0, 5, 12);
    if (font && !font.isNil()) {
      const traits = Number(fm.traitsOfFont(font));
      monospace = Boolean(font.isFixedPitch) || ((traits & FIXED_PITCH_MASK) !== 0);
    }
  } catch (e) {}
  results.push({
    family,
    localizedName: localized && localized !== family ? localized : undefined,
    monospace,
  });
}
JSON.stringify(results);
`.trim();

/** Intermediate per-family record aggregated across all faces reported by `fc-list`. */
export interface FontconfigFamilyCandidate {
  readonly family: string;
  readonly aliases: Set<string>;
  localizedName: string | undefined;
  spacingMono: boolean;
  hasLatin: boolean;
  allColor: boolean;
  allSymbol: boolean;
  probeFile: string | undefined;
  probeIndex: number;
}

function isRedundantStyleAlias(canonical: string, alias: string): boolean {
  const lowerCanon = canonical.toLowerCase();
  const lowerAlias = alias.toLowerCase();
  if (lowerAlias === lowerCanon) return true;
  if (lowerAlias.startsWith(`${lowerCanon} `)) {
    const rest = alias.slice(canonical.length);
    if (STYLE_SUFFIX_RE.test(rest)) return true;
  }
  return false;
}

function hasEnglishCoverage(langField: string): boolean {
  if (langField === "") return false;
  return /(?:^|\|)en(?:\||$)/u.test(langField);
}

/**
 * Parse raw `fc-list` output produced with {@link FC_LIST_FORMAT} into deduplicated
 * per-family candidates ready for optional SFNT monospace verification.
 */
export function parseFontconfigOutput(raw: string): FontconfigFamilyCandidate[] {
  const byFamily = new Map<string, FontconfigFamilyCandidate>();

  for (const line of raw.split("\n")) {
    if (line === "") continue;
    const parts = line.split("\t");
    const rawFamilies = parts[0] ?? "";
    const spacingStr = parts[1] ?? "";
    const colorStr = parts[2] ?? "";
    const symbolStr = parts[3] ?? "";
    const langStr = parts[4] ?? "";
    const filePath = parts[5] ?? "";
    const indexStr = parts[6] ?? "";

    const familyNames = rawFamilies
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== "" && !GARBAGE_ALIAS_RE.test(name));
    const canonical = familyNames[0];
    if (canonical === undefined) continue;

    let candidate = byFamily.get(canonical);
    if (candidate === undefined) {
      candidate = {
        family: canonical,
        aliases: new Set<string>(),
        localizedName: undefined,
        spacingMono: false,
        hasLatin: false,
        allColor: true,
        allSymbol: true,
        probeFile: undefined,
        probeIndex: 0,
      };
      byFamily.set(canonical, candidate);
    }

    for (let i = 1; i < familyNames.length; i += 1) {
      const alias = familyNames[i]!;
      if (isRedundantStyleAlias(canonical, alias)) continue;
      candidate.aliases.add(alias);
      if (candidate.localizedName === undefined && NON_ASCII_RE.test(alias)) {
        candidate.localizedName = alias;
      }
    }

    if (colorStr !== "True") candidate.allColor = false;
    if (symbolStr !== "True") candidate.allSymbol = false;
    if (hasEnglishCoverage(langStr)) candidate.hasLatin = true;

    const spacing = Number(spacingStr);
    if (Number.isFinite(spacing) && spacing >= 90) {
      candidate.spacingMono = true;
    }

    // Prefer a regular/non-collection or first readable face path for SFNT probing.
    if (candidate.probeFile === undefined && filePath !== "") {
      candidate.probeFile = filePath;
      candidate.probeIndex = Number.parseInt(indexStr, 10) || 0;
    }
  }

  return [...byFamily.values()];
}

/**
 * Parse JSON stdout from our macOS AppKit JXA enumerator into sorted {@link SystemFontInfo} items.
 */
export function parseAppKitOutput(raw: string): SystemFontInfo[] {
  const parsed = JSON.parse(raw) as unknown;
  if (!Array.isArray(parsed)) return [];

  const seen = new Set<string>();
  const result: SystemFontInfo[] = [];
  for (const item of parsed) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item as { family?: unknown; localizedName?: unknown; monospace?: unknown };
    if (typeof rec.family !== "string") continue;
    const family = rec.family.trim();
    if (family === "" || seen.has(family)) continue;
    seen.add(family);

    const localized =
      typeof rec.localizedName === "string" &&
      rec.localizedName.trim() !== "" &&
      rec.localizedName.trim() !== family
        ? rec.localizedName.trim()
        : undefined;
    const monospace = rec.monospace === true && !PROPORTIONAL_NERD_RE.test(family);
    result.push({
      family,
      aliases: localized !== undefined ? [localized] : [],
      monospace,
      ...(localized !== undefined ? { localizedName: localized } : {}),
    });
  }

  return sortFonts(result);
}

function sortFonts(fonts: readonly SystemFontInfo[]): SystemFontInfo[] {
  return [...fonts].sort((a, b) =>
    a.family.localeCompare(b.family, undefined, { sensitivity: "base" }),
  );
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex;
      nextIndex += 1;
      results[idx] = await worker(items[idx]!);
    }
  });
  await Promise.all(runners);
  return results;
}

export interface EnumerateFontsOptions {
  readonly platform?: NodeJS.Platform;
  readonly runCommand?: (cmd: string, args: readonly string[]) => Promise<string>;
  readonly probeSfnt?: (filePath: string, faceIndex: number) => Promise<boolean>;
  readonly now?: () => number;
}

async function defaultRunCommand(cmd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync(cmd, [...args], {
    encoding: "utf8",
    timeout: COMMAND_TIMEOUT_MS,
    maxBuffer: COMMAND_MAX_BUFFER,
  });
  return stdout;
}

async function enumerateViaFontconfig(
  runCommand: (cmd: string, args: readonly string[]) => Promise<string>,
  probeSfnt: (filePath: string, faceIndex: number) => Promise<boolean>,
): Promise<SystemFontInfo[]> {
  const stdout = await runCommand("fc-list", [`--format=${FC_LIST_FORMAT}`]);
  const candidates = parseFontconfigOutput(stdout);

  const fonts = await mapWithConcurrency(
    candidates,
    SFNT_PROBE_CONCURRENCY,
    async (candidate): Promise<SystemFontInfo> => {
      const eligibleForMono =
        candidate.hasLatin &&
        !candidate.allColor &&
        !candidate.allSymbol &&
        !PROPORTIONAL_NERD_RE.test(candidate.family);

      let monospace = false;
      if (eligibleForMono) {
        if (candidate.spacingMono) {
          monospace = true;
        } else if (candidate.probeFile !== undefined) {
          monospace = await probeSfnt(candidate.probeFile, candidate.probeIndex);
        }
      }

      const aliases = [...candidate.aliases].sort((a, b) => a.localeCompare(b));
      return {
        family: candidate.family,
        aliases,
        monospace,
        ...(candidate.localizedName !== undefined
          ? { localizedName: candidate.localizedName }
          : {}),
      };
    },
  );

  return sortFonts(fonts);
}

async function enumerateViaAppKit(
  runCommand: (cmd: string, args: readonly string[]) => Promise<string>,
): Promise<SystemFontInfo[]> {
  const stdout = await runCommand("osascript", ["-l", "JavaScript", "-e", MACOS_JXA_SCRIPT]);
  return parseAppKitOutput(stdout);
}

/** Enumerate all installed system fonts along with monospace classification. */
export async function enumerateSystemFonts(
  options: EnumerateFontsOptions = {},
): Promise<SystemFontsResponse> {
  const platform = options.platform ?? process.platform;
  const runCommand = options.runCommand ?? defaultRunCommand;
  const probeSfnt = options.probeSfnt ?? inspectSfntMonospace;
  const now = options.now ?? Date.now;

  if (platform === "darwin") {
    try {
      const fonts = await enumerateViaAppKit(runCommand);
      if (fonts.length > 0) {
        return { fonts, platform, source: "appkit", cachedAt: now() };
      }
    } catch {
      // Fall through to fontconfig if available on macOS (e.g. Nix/Homebrew).
    }
  }

  try {
    const fonts = await enumerateViaFontconfig(runCommand, probeSfnt);
    return { fonts, platform, source: "fontconfig", cachedAt: now() };
  } catch {
    return { fonts: [], platform, source: "none", cachedAt: now() };
  }
}

/**
 * Host service caching the enumerated system font list with single-flight
 * deduplication and on-demand refresh.
 */
export class SystemFontService {
  private cached: SystemFontsResponse | undefined;
  private inFlight: Promise<SystemFontsResponse> | undefined;

  constructor(
    private readonly enumerate: () => Promise<SystemFontsResponse> = () => enumerateSystemFonts(),
  ) {}

  async getFonts(options?: { readonly refresh?: boolean }): Promise<SystemFontsResponse> {
    if (!options?.refresh && this.cached !== undefined) {
      return this.cached;
    }
    if (!options?.refresh && this.inFlight !== undefined) {
      return this.inFlight;
    }
    const task = this.enumerate()
      .then((response) => {
        this.cached = response;
        return response;
      })
      .finally(() => {
        if (this.inFlight === task) this.inFlight = undefined;
      });
    this.inFlight = task;
    return task;
  }

  invalidate(): void {
    this.cached = undefined;
  }
}
