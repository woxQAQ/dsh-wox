/**
 * Instance-scoped parent environment scrubbing, target/runner environment
 * validation, and PATH executable resolution cache.
 *
 * Isolates all `process.env`, filesystem executable probing, and monotonic
 * clock access behind {@link EnvHostPort} so `LocalSubprocessRuntime` instances
 * share no module-global state and detect any parent environment mutation
 * immediately without a partial key-list blind spot.
 */

import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { delimiter, extname, isAbsolute, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { inspect } from "node:util";
import {
  scrubbedParentEnv,
  SubprocessExecutableNotFoundError,
  type SubprocessSpawnSpec,
} from "@deepseek-ai/dsh-subprocess";
import { SUBPROCESS_CONTROL_ENV } from "@deepseek-ai/dsh-subprocess/control";
import { controlEnvironment } from "./control-spawn.ts";

const RUNNER_CONTROL_ENV_PREFIXES = ["NODE_", "TSX_"] as const;
const EXECUTABLE_CACHE_TTL_MS = 2_000;
const EXECUTABLE_CACHE_MAX_ENTRIES = 256;

/** Pre-scrubbed parent environment snapshot and its derived manager/runner bases. */
export interface ScrubbedBaseSnapshot {
  /** Exact parent keys/values observed when this snapshot was built. */
  readonly rawEntries: ReadonlyArray<readonly [string, string | undefined]>;
  /** Scrubbed parent environment containing only defined string entries. */
  readonly env: Readonly<Record<string, string>>;
  /** Pre-built manager environment (`LC_ALL=C`, without `SYSTEMD_LOG_TARGET`). */
  readonly managerEnv: Readonly<Record<string, string>>;
  /** Pre-built bootstrap runner environment (without `NODE_*`/`TSX_*`, `SYSTEMD_LOG_TARGET=null`). */
  readonly runnerEnv: Readonly<Record<string, string>>;
  /** Whether any key in `env` collides with `SUBPROCESS_CONTROL_ENV` (case-insensitively). */
  readonly hasControlEnv: boolean;
  /** Whether any key or value in `env` contains an embedded NUL byte. */
  readonly hasNullByte: boolean;
}

/** Internal seam isolating parent env, executable probing, cwd, platform, and clock. */
export interface EnvHostPort {
  readonly platform: NodeJS.Platform;
  readParentEnv(): Readonly<Record<string, string | undefined>>;
  scrubParentEnv(): Record<string, string>;
  isExecutableFile(path: string): Promise<boolean>;
  cwd(): string;
  now(): number;
}

async function defaultIsExecutableFile(path: string): Promise<boolean> {
  if (!(await stat(path)).isFile()) return false;
  await access(path, constants.X_OK);
  return true;
}

export const defaultEnvHostPort: EnvHostPort = {
  get platform(): NodeJS.Platform {
    return process.platform;
  },
  readParentEnv: () => process.env,
  scrubParentEnv: () => scrubbedParentEnv(),
  isExecutableFile: defaultIsExecutableFile,
  cwd: () => process.cwd(),
  now: () => performance.now(),
};

function sameRawEnv(
  raw: Readonly<Record<string, string | undefined>>,
  previous: ReadonlyArray<readonly [string, string | undefined]>,
): boolean {
  const keys = Object.keys(raw);
  if (keys.length !== previous.length) return false;
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    const entry = previous[i]!;
    if (entry[0] !== key || entry[1] !== raw[key]) return false;
  }
  return true;
}

function throwNullByteError(property: string, value: string, argument: boolean): never {
  const subject = argument ? `The argument '${property}'` : `The property '${property}'`;
  const error = new TypeError(
    `${subject} must be a string without null bytes. Received ${inspect(value)}`,
  );
  Object.assign(error, { code: "ERR_INVALID_ARG_VALUE" });
  throw error;
}

function validateNoNullByte(property: string, value: string, argument = false): void {
  if (value.includes("\0")) throwNullByteError(property, value, argument);
}

/**
 * Instance-scoped environment and PATH cache owned by one `LocalSubprocessRuntime`.
 */
export class HostEnvironmentCache {
  private base: ScrubbedBaseSnapshot | undefined;
  private readonly executableCache = new Map<
    string,
    { readonly path: string; readonly expiresAt: number }
  >();

  constructor(private readonly host: EnvHostPort = defaultEnvHostPort) {}

  /** Drop cached scrubbed environment and executable lookups. */
  invalidate(): void {
    this.base = undefined;
    this.executableCache.clear();
  }

  /**
   * Return the scrubbed parent snapshot, recomputing immediately whenever any
   * key or value in the parent environment changes.
   */
  scrubbedBase(): ScrubbedBaseSnapshot {
    const rawParent = this.host.readParentEnv();
    if (this.base !== undefined && sameRawEnv(rawParent, this.base.rawEntries)) {
      return this.base;
    }
    const rawEntries: Array<readonly [string, string | undefined]> = Object.keys(rawParent).map(
      (key) => [key, rawParent[key]] as const,
    );
    const scrubbed = this.host.scrubParentEnv();
    const env: Record<string, string> = {};
    const runnerEnv: Record<string, string> = {};
    let hasControlEnv = false;
    let hasNullByte = false;
    for (const [key, value] of Object.entries(scrubbed)) {
      if (value === undefined) continue;
      env[key] = value;
      if (key.includes("\0") || value.includes("\0")) hasNullByte = true;
      const upper = key.toUpperCase();
      if (upper === SUBPROCESS_CONTROL_ENV) hasControlEnv = true;
      if (!RUNNER_CONTROL_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) {
        runnerEnv[key] = value;
      }
    }
    runnerEnv.SYSTEMD_LOG_TARGET = "null";
    const managerEnv: Record<string, string> = { ...env, LC_ALL: "C" };
    delete managerEnv.SYSTEMD_LOG_TARGET;
    this.base = {
      rawEntries,
      env,
      managerEnv,
      runnerEnv,
      hasControlEnv,
      hasNullByte,
    };
    return this.base;
  }

  /**
   * Build a child environment: explicit caller entries override the scrubbed
   * parent base using the host platform's environment-key semantics.
   */
  childEnv(extra?: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
    const env = this.scrubbedBase().env;
    if (this.host.platform !== "win32")
      return extra === undefined ? { ...env } : { ...env, ...extra };
    let entries: [string, string | undefined][] = Object.entries(env);
    for (const [key, value] of Object.entries(extra ?? {})) {
      const normalized = key.toUpperCase();
      entries = entries.filter(([inherited]) => inherited.toUpperCase() !== normalized);
      entries.push([key, value]);
    }
    return Object.fromEntries(entries);
  }

  /** Pre-built manager environment (`LC_ALL=C`, without `SYSTEMD_LOG_TARGET`). */
  managerEnvironment(): NodeJS.ProcessEnv {
    return this.scrubbedBase().managerEnv;
  }

  /** Quiet systemd environment (`LC_ALL=C`, `SYSTEMD_LOG_TARGET=null`). */
  quietSystemdEnvironment(): NodeJS.ProcessEnv {
    return this.childEnv({ LC_ALL: "C", SYSTEMD_LOG_TARGET: "null" });
  }

  /** Build the bootstrap-safe environment for the private native runner. */
  runnerEnvironment(selection: string, runnerEnvKey: string): NodeJS.ProcessEnv {
    return {
      ...this.scrubbedBase().runnerEnv,
      [runnerEnvKey]: selection,
    };
  }

  /**
   * Materialize and synchronously validate the final target environment.
   */
  targetEnvironment(
    spec: Pick<SubprocessSpawnSpec, "argv" | "cwd" | "env"> & {
      stdio?: SubprocessSpawnSpec["stdio"];
    },
  ): Record<string, string> {
    spec.argv.forEach((value, index) => {
      validateNoNullByte(index === 0 ? "file" : `args[${String(index - 1)}]`, value, true);
    });
    validateNoNullByte("options.cwd", spec.cwd);

    if (this.host.platform === "win32") {
      const env = Object.fromEntries(
        Object.entries(this.childEnv(spec.env)).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      );
      for (const [key, value] of Object.entries(env)) {
        validateNoNullByte(`options.env['${key}']`, key);
        validateNoNullByte(`options.env['${key}']`, value);
      }
      return controlEnvironment(env, spec.stdio?.control);
    }

    const base = this.scrubbedBase();
    const env: Record<string, string> = { ...base.env };
    if (spec.env !== undefined) {
      for (const [key, value] of Object.entries(spec.env)) {
        if (value === undefined) {
          delete env[key];
          continue;
        }
        validateNoNullByte(`options.env['${key}']`, key);
        validateNoNullByte(`options.env['${key}']`, value);
        if (key.toUpperCase() === SUBPROCESS_CONTROL_ENV) {
          throw new Error(
            `${SUBPROCESS_CONTROL_ENV} is reserved for subprocess control-channel setup`,
          );
        }
        env[key] = value;
      }
    }
    if (base.hasNullByte) {
      for (const [key, value] of Object.entries(env)) {
        validateNoNullByte(`options.env['${key}']`, key);
        validateNoNullByte(`options.env['${key}']`, value);
      }
    }
    if (base.hasControlEnv) {
      return controlEnvironment(env, spec.stdio?.control);
    }
    if (spec.stdio?.control === "pipe") env[SUBPROCESS_CONTROL_ENV] = "pipe";
    return env;
  }

  /**
   * Resolve an executable command through an absolute path or cached PATH scan.
   */
  async resolveExecutable(
    command: string,
    env?: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ): Promise<string> {
    if (command.length === 0) throw new Error("subprocess-local: executable must be non-empty");
    signal?.throwIfAborted();
    const platform = this.host.platform;
    const absolute = isAbsolute(command);
    if (!absolute && (command.includes("/") || (platform === "win32" && command.includes("\\")))) {
      throw new Error(
        `subprocess-local: command ${JSON.stringify(command)} is a relative path; use an absolute path or a bare PATH name`,
      );
    }
    if (absolute) {
      let executable = false;
      try {
        executable = await this.host.isExecutableFile(command);
      } catch (_unusableCandidate) {
        // Unreadable or missing absolute path receives the stable not-found error below.
      }
      signal?.throwIfAborted();
      if (executable) return command;
      throw new SubprocessExecutableNotFoundError(
        `subprocess-local: command ${JSON.stringify(command)} is not an executable file`,
      );
    }

    const pathValue = this.resolveEnvVar(env, "PATH") ?? "";
    const pathExtValue =
      platform === "win32" && extname(command) === ""
        ? (this.resolveEnvVar(env, "PATHEXT") ?? ".COM;.EXE;.BAT;.CMD")
        : "";
    const pathDelim = platform === "win32" ? ";" : delimiter;
    const hasRelativePathEntry = pathValue
      .split(pathDelim)
      .some((dir) => dir === "" || !isAbsolute(dir));
    const cwd = hasRelativePathEntry ? this.host.cwd() : "";
    const cacheKey = `${command}\0${pathValue}\0${pathExtValue}\0${cwd}`;
    const cached = this.executableCache.get(cacheKey);
    if (cached !== undefined && this.host.now() < cached.expiresAt) {
      let stillExecutable = false;
      try {
        stillExecutable = await this.host.isExecutableFile(cached.path);
      } catch (_staleCacheEntry) {
        // Evict and rescan PATH below if the cached executable disappeared or lost execute permission.
      }
      signal?.throwIfAborted();
      if (stillExecutable) return cached.path;
      this.executableCache.delete(cacheKey);
    }

    const candidates = this.executableCandidates(command, pathValue, pathExtValue, pathDelim);
    for (const candidate of candidates) {
      signal?.throwIfAborted();
      let executable = false;
      try {
        executable = await this.host.isExecutableFile(candidate);
      } catch (_unusableCandidate) {
        // A missing or inaccessible candidate leaves the next PATH candidate to try.
      }
      signal?.throwIfAborted();
      if (executable) {
        if (this.executableCache.size >= EXECUTABLE_CACHE_MAX_ENTRIES) {
          const oldest = this.executableCache.keys().next().value;
          if (oldest !== undefined) this.executableCache.delete(oldest);
        }
        this.executableCache.set(cacheKey, {
          path: candidate,
          expiresAt: this.host.now() + EXECUTABLE_CACHE_TTL_MS,
        });
        return candidate;
      }
    }
    signal?.throwIfAborted();
    throw new SubprocessExecutableNotFoundError(
      `subprocess-local: command ${JSON.stringify(command)} was not found on PATH`,
    );
  }

  private executableCandidates(
    command: string,
    path: string,
    pathExt: string,
    pathDelim: string,
  ): string[] {
    const extensions = pathExt.length > 0 ? pathExt.split(";") : [""];
    const cwd = this.host.cwd();
    return path
      .split(pathDelim)
      .flatMap((directory) =>
        extensions.map((extension) => resolve(cwd, directory, command + extension)),
      );
  }

  private resolveEnvVar(
    override: Readonly<Record<string, string>> | undefined,
    name: "PATH" | "PATHEXT",
  ): string | undefined {
    const win32 = this.host.platform === "win32";
    if (override !== undefined) {
      if (Object.hasOwn(override, name)) return override[name];
      if (win32) {
        const normalized = name.toUpperCase();
        const match = Object.entries(override).find(([key]) => key.toUpperCase() === normalized);
        if (match !== undefined) return match[1];
      }
    }
    const parent = this.host.readParentEnv();
    const exact = parent[name];
    if (exact !== undefined || !win32) return exact;
    const normalized = name.toUpperCase();
    return Object.entries(parent).find(([key]) => key.toUpperCase() === normalized)?.[1];
  }
}
