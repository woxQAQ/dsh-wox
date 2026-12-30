/**
 * Linux user-systemd transient scope containment, capability selection,
 * cgroup v2 fast-path observation, and serialized asynchronous signalling.
 *
 * Consolidates scope probing, TTL confirmation, launch preparation, and
 * `SystemdScopeOwner` behind one deep module ({@link LinuxContainment}) and one
 * cohesive internal seam ({@link LinuxHostPort}).
 */

import { execFile, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { setTimeout as sleepMs } from "node:timers/promises";
import type {
  SubprocessOutcome,
  SubprocessSpawnSpec,
  SubprocessTerminalSpawnSpec,
} from "@deepseek-ai/dsh-subprocess";
import { controlPipe } from "./control-spawn.ts";
import type { HostEnvironmentCache } from "./host-env.ts";
import { loadLinuxExecve } from "./linux-execve.ts";
import type { BoundProcessOwner, ManagedProcessLaunch } from "./managed-owner.ts";
import {
  runnerInvocationAvailable,
  runnerStdio,
  spawnRunnerInvocation,
  SUBPROCESS_RUNNER_ENV,
  type RunnerInvocation,
} from "./runner-launch.ts";
import {
  cleanupLinuxLaunchFiles,
  cleanupLinuxLaunchFilesAsync,
  createLinuxLaunchFiles,
  deserializeRunnerError,
  readLinuxStartupError,
  type LinuxLaunchFiles,
} from "./runner-protocol.ts";

const SYSTEMCTL_TIMEOUT_MS = 5_000;
const DEFAULT_CONFIRM_TTL_MS = 2_000;
const SCOPE_INITIAL_POLL_INTERVAL_MS = 50;
const CGROUP_INITIAL_POLL_INTERVAL_MS = 15;
const CGROUP_MAX_POLL_INTERVAL_MS = 100;
const DEFAULT_CGROUP_ROOT = "/sys/fs/cgroup";
const DEFAULT_UNIX_SOCKET_TABLE = "/proc/net/unix";
const MISSING_UNIT = /\bunit\b[^\r\n]*(?:could not be found|not found|not loaded)/iu;
const LITERAL_ARGV_OPTION = "--expand-environment=no";
// systemd-run before v254 rejects the option; its scope mode passes argv to execvpe unexpanded.
const LITERAL_ARGV_OPTION_REJECTED = /unrecognized option\b.*expand-environment/u;
// The spelling before systemctl v252 and an unambiguous prefix of the later `--kill-whom`.
const KILL_ALL_MEMBERS = "--kill-who=all";
/** Flags bit that /proc/net/unix sets on a listening socket (__SO_ACCEPTCON). */
const UNIX_SOCKET_ACCEPTING = 0x10000;

/** systemd-run options that keep target argv literal; empty where scope mode never expands argv. */
export type LiteralArgvOptions = readonly string[];

/** Event that made containment probe: the first selection or one that invalidated the previous verdict. */
export type LinuxProbeTrigger = "first" | "scope-not-started" | "new-listener" | "launcher-changed";

/** One containment decision and the branch that produced it. */
export type LinuxContainmentDecision =
  | {
      readonly kind: "scope";
      readonly reason: "probe-available" | "manager-confirmed";
      readonly literalArgv: LiteralArgvOptions;
      readonly cgroupParentDir: string | undefined;
      readonly generation: number;
      readonly probe: LinuxProbeTrigger | undefined;
    }
  | {
      readonly kind: "fallback";
      readonly reason:
        | "probe-unavailable"
        | "manager-unconfirmed"
        | "no-listener"
        | "same-listener";
      readonly probe: LinuxProbeTrigger | undefined;
    };

export interface SystemctlResult {
  status: number | null;
  stdout: string;
  stderr: string;
  error?: Error;
}

export interface FileIdentityStat {
  isFile(): boolean;
  dev: number;
  ino: number;
  size: number;
  mtimeMs: number;
}

/** Internal seam isolating OS/systemd/cgroup/clock interactions for `LinuxContainment`. */
export interface LinuxHostPort {
  spawn: typeof spawn;
  spawnSync: typeof spawnSync;
  querySystemctl(
    command: string,
    args: readonly string[],
    env: NodeJS.ProcessEnv,
  ): Promise<SystemctlResult>;
  readText(path: string): string;
  exists(path: string): boolean;
  statIdentity(path: string): FileIdentityStat | undefined;
  sleep(delayMs: number, signal?: AbortSignal): Promise<void>;
  now(): number;
  readParentEnv(): Readonly<Record<string, string | undefined>>;
  cwd(): string;
  resolveRunnerInvocation(): RunnerInvocation;
  runnerAvailable(invocation: RunnerInvocation): boolean;
  loadLinuxExecve: typeof loadLinuxExecve;
  createLaunchFiles: typeof createLinuxLaunchFiles;
  readStartupError: typeof readLinuxStartupError;
  cleanupLaunchFiles: typeof cleanupLinuxLaunchFiles;
  cleanupLaunchFilesAsync: typeof cleanupLinuxLaunchFilesAsync;
  readonly systemdRun: string;
  readonly systemctl: string;
  readonly unixSocketTable: string;
  readonly cgroupRoot: string;
}

function defaultQuerySystemctl(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<SystemctlResult> {
  return new Promise((resolveResult) => {
    execFile(
      command,
      [...args],
      {
        encoding: "utf8",
        env,
        timeout: SYSTEMCTL_TIMEOUT_MS,
      },
      (error, stdout, stderr) => {
        const code = error === null ? 0 : (error as Error & { code?: string | number }).code;
        resolveResult({
          status: typeof code === "number" ? code : null,
          stdout,
          stderr,
          ...(error === null ? {} : { error }),
        });
      },
    );
  });
}

export const defaultLinuxHostPort: LinuxHostPort = {
  spawn,
  spawnSync,
  querySystemctl: defaultQuerySystemctl,
  readText: (path) => readFileSync(path, "utf8"),
  exists: existsSync,
  statIdentity: (path) => statSync(path, { throwIfNoEntry: false }),
  sleep: (delayMs, signal) => sleepMs(delayMs, undefined, { signal }),
  now: () => performance.now(),
  readParentEnv: () => process.env,
  cwd: () => process.cwd(),
  resolveRunnerInvocation: spawnRunnerInvocation,
  runnerAvailable: runnerInvocationAvailable,
  loadLinuxExecve,
  createLaunchFiles: createLinuxLaunchFiles,
  readStartupError: readLinuxStartupError,
  cleanupLaunchFiles: cleanupLinuxLaunchFiles,
  cleanupLaunchFilesAsync: cleanupLinuxLaunchFilesAsync,
  systemdRun: "systemd-run",
  systemctl: "systemctl",
  unixSocketTable: DEFAULT_UNIX_SOCKET_TABLE,
  cgroupRoot: DEFAULT_CGROUP_ROOT,
};

type ScopeCgroupState = "populated" | "empty" | "absent" | "unreadable";

type SelectorState =
  | { readonly kind: "unprobed"; readonly trigger: LinuxProbeTrigger }
  | {
      readonly kind: "available";
      readonly literalArgv: LiteralArgvOptions;
      readonly cgroupParentDir: string | undefined;
      readonly launcher: string | undefined;
      confirmedAt: number;
    }
  | { readonly kind: "unavailable"; readonly listener: string | undefined };

interface DirectRange {
  running(): boolean;
  /** True for group TERM delivery, direct signal submission, or proven direct-PID absence. */
  signal(signal: "SIGTERM" | "SIGKILL"): boolean;
  /** Direct exit/error settlement, independent of output drain and managed-range completion. */
  settled: Promise<unknown>;
}

/** A scope launch whose bootstrap never consumed its launch request, so its target never ran. */
export class LinuxScopeNotStartedError extends Error {
  override readonly name = "LinuxScopeNotStartedError";
}

/** Linux PTY invocation and owner for the exact one-shot scope/bootstrap. */
export interface LinuxTerminalScopeLaunch {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  bindOwner: (direct: DirectRange) => BoundProcessOwner;
  resolveOutcome: (outcome: SubprocessOutcome) => SubprocessOutcome;
  cleanup: () => void;
}

function unitStem(prefix: string): string {
  return `${prefix}-${String(process.pid)}-${randomBytes(6).toString("hex")}`;
}

function scopeArgs(
  unitBase: string,
  literalArgv: LiteralArgvOptions,
  invocation: RunnerInvocation,
  argv: readonly string[],
): string[] {
  return [
    "--user",
    "--scope",
    "--quiet",
    "--collect",
    ...literalArgv,
    `--unit=${unitBase}`,
    "--",
    ...invocation,
    "--",
    ...argv,
  ];
}

function readScopeCgroupState(host: LinuxHostPort, cgroupDir: string): ScopeCgroupState {
  let text: string;
  try {
    text = host.readText(join(cgroupDir, "cgroup.events"));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENODEV") return "absent";
    return "unreadable";
  }
  for (const line of text.split("\n")) {
    if (line === "populated 0") return "empty";
    if (line === "populated 1") return "populated";
  }
  return "unreadable";
}

function readScopeCgroupTaskCount(host: LinuxHostPort, cgroupDir: string): number | undefined {
  try {
    const raw = host.readText(join(cgroupDir, "pids.current")).trim();
    if (/^\d+$/u.test(raw)) return Number(raw);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENODEV") return 0;
  }
  const state = readScopeCgroupState(host, cgroupDir);
  if (state === "absent" || state === "empty") return 0;
  return undefined;
}

function parseControlGroupParentDir(
  host: LinuxHostPort,
  stdout: string,
  unit: string,
): string | undefined {
  let controlGroup: string | undefined;
  for (const line of stdout.split(/\r?\n/u)) {
    if (line.startsWith("ControlGroup=")) {
      controlGroup = line.slice("ControlGroup=".length).trim();
      break;
    }
  }
  const suffix = `/${unit}`;
  if (
    controlGroup === undefined ||
    !controlGroup.startsWith("/") ||
    !controlGroup.endsWith(suffix)
  ) {
    return undefined;
  }
  const parentRel = controlGroup.slice(0, -suffix.length);
  if (parentRel.length === 0) return undefined;
  const parentDir = join(host.cgroupRoot, parentRel);
  // Only cgroup v2 unified hierarchy exposes `cgroup.events` on the slice directory.
  return host.exists(join(parentDir, "cgroup.events")) ? parentDir : undefined;
}

function unixSocketListener(host: LinuxHostPort, path: string): string | undefined {
  let text: string;
  try {
    text = host.readText(host.unixSocketTable);
  } catch (_unreadableSocketTable) {
    return undefined;
  }
  const suffix = ` ${path}`;
  for (const line of text.split("\n")) {
    if (!line.endsWith(suffix)) continue;
    const fields = line.trim().split(/\s+/u);
    if (
      fields.slice(7).join(" ") === path &&
      (Number.parseInt(String(fields[3]), 16) & UNIX_SOCKET_ACCEPTING) !== 0
    ) {
      return String(fields[6]);
    }
  }
  return undefined;
}

class LinuxScopeStartup {
  readonly terminationSignals = new Set<NodeJS.Signals>();

  constructor(
    readonly files: LinuxLaunchFiles,
    private readonly kind: "subprocess" | "terminal",
    private readonly host: LinuxHostPort,
  ) {}

  resolveOutcome(outcome: SubprocessOutcome): SubprocessOutcome {
    const startup = this.host.readStartupError(this.files.startupErrorPath);
    if (startup !== undefined) throw deserializeRunnerError(startup.error);
    if (
      this.host.exists(this.files.requestPath) &&
      !(outcome.signal !== null && this.terminationSignals.has(outcome.signal))
    ) {
      throw new LinuxScopeNotStartedError(
        `${this.kind} scope exited before its bootstrap consumed the launch request; the provider probes native containment again before its next command`,
      );
    }
    return outcome;
  }
}

class SystemdScopeOwner implements BoundProcessOwner {
  private establishment: "pending" | "established" = "pending";
  private stopped = false;
  private terminationRequested = false;
  private observation: Promise<void> | undefined;
  private killFailure: Error | undefined;
  private directKillSettlement: Promise<void> | undefined;
  private wakeGeneration = 0;
  private wakeWaiter: { generation: number; resolve: () => void } | undefined;
  /** Serialized async `systemctl kill` queue; always resolves so one rejection never poisons later signals. */
  private pendingSignals: Promise<void> = Promise.resolve();

  constructor(
    private readonly unit: string,
    private readonly startup: LinuxScopeStartup,
    private readonly direct: DirectRange,
    private readonly host: LinuxHostPort,
    private readonly envCache: HostEnvironmentCache,
    private readonly cgroupDir: string | undefined = undefined,
  ) {
    // Wake any active observation poll as soon as the direct process exits so waitForExit()
    // does not sit idle waiting for the next poll interval.
    void this.direct.settled.then(
      () => {
        this.wakeObservation();
      },
      () => {
        this.wakeObservation();
      },
    );
  }

  inspectTaskCount(): number | undefined {
    // Prefer cgroup v2 `pids.current` / `cgroup.events` so terminal activity polls avoid blocking `spawnSync`.
    if (this.cgroupDir !== undefined) {
      const cgroupTasks = readScopeCgroupTaskCount(this.host, this.cgroupDir);
      if (cgroupTasks !== undefined) return cgroupTasks;
    }
    const result = this.host.spawnSync(
      this.host.systemctl,
      [
        "--user",
        "show",
        "--property=LoadState",
        "--property=ActiveState",
        "--property=TasksCurrent",
        this.unit,
      ],
      { encoding: "utf8", env: this.envCache.managerEnvironment(), timeout: SYSTEMCTL_TIMEOUT_MS },
    );
    if (result.error !== undefined || result.status !== 0 || typeof result.stdout !== "string")
      return undefined;
    const state = this.parseUnitState(result.stdout);
    return state.loadState === "loaded" && state.activeState === "active"
      ? state.tasksCurrent
      : undefined;
  }

  signal(signal: "SIGTERM" | "SIGKILL"): void {
    if (this.stopped) return;
    this.terminationRequested = true;
    const directRunning = this.direct.running();
    if (directRunning) this.startup.terminationSignals.add(signal);
    this.observeRequestConsumption();
    // Fast path: once the bootstrap consumed the launch request and the direct child
    // has exited, an absent or unpopulated cgroup v2 scope proves zero live descendants
    // remain anywhere in the scope subtree — no `systemctl kill` spawn is needed.
    if (!directRunning && this.establishment === "established" && this.cgroupDir !== undefined) {
      const cg = readScopeCgroupState(this.host, this.cgroupDir);
      if (cg === "absent" || cg === "empty") {
        this.stopped = true;
        this.wakeObservation();
        return;
      }
    }
    const directFallbackRequired = this.establishment === "pending";
    let directSignalled = false;
    if (directFallbackRequired && directRunning) directSignalled = this.direct.signal(signal);
    // Deliver `systemctl --user kill` asynchronously on the serialized queue so normal
    // termination never stalls the Host event loop while preserving SIGTERM -> SIGKILL ordering.
    this.pendingSignals = this.pendingSignals.then(async () => {
      if (this.stopped) return;
      let result: SystemctlResult;
      try {
        result = await this.host.querySystemctl(
          this.host.systemctl,
          ["--user", "kill", KILL_ALL_MEMBERS, `--signal=${signal}`, this.unit],
          this.envCache.managerEnvironment(),
        );
      } catch (error) {
        const err = error instanceof Error ? error : new Error(String(error));
        result = { status: null, stdout: "", stderr: err.message, error: err };
      }
      if (result.error === undefined && result.status === 0) {
        if (signal === "SIGKILL") {
          this.killFailure = undefined;
          this.directKillSettlement = undefined;
        }
        this.wakeObservation();
        return;
      }
      if (!directFallbackRequired && this.direct.running())
        directSignalled = this.direct.signal(signal);
      const output = `${result.stdout}\n${result.stderr}`;
      this.observeRequestConsumption();
      // Once the bootstrap consumed the launch request and the direct child exited, a missing
      // `--collect` transient scope proves every member in the cgroup has already exited.
      if (
        MISSING_UNIT.test(output) &&
        this.establishment === "established" &&
        !this.direct.running()
      ) {
        this.stopped = true;
        this.wakeObservation();
        return;
      }
      if (signal === "SIGKILL") {
        if (!MISSING_UNIT.test(output)) {
          this.killFailure =
            result.error ??
            new Error(
              `systemctl could not signal ${this.unit}: ${output.trim() || `exit ${String(result.status)}`}`,
            );
          // The direct outcome retains errors; this barrier only joins its physical settlement.
          this.directKillSettlement = directSignalled
            ? this.direct.settled.then(
                () => {},
                () => {},
              )
            : undefined;
        }
      }
      this.wakeObservation();
    });
  }

  terminateForHostExit(): void {
    if (this.stopped) return;
    const directRunning = this.direct.running();
    if (directRunning) {
      try {
        this.direct.signal("SIGKILL");
      } catch (_directSignalFailed) {
        // Host exit cannot report one range; the scope kill below remains the next attempt.
      }
    } else {
      this.observeRequestConsumption();
      if (this.establishment === "established" && this.cgroupDir !== undefined) {
        const cg = readScopeCgroupState(this.host, this.cgroupDir);
        if (cg === "absent" || cg === "empty") {
          this.stopped = true;
          return;
        }
      }
    }
    try {
      this.host.spawnSync(
        this.host.systemctl,
        ["--user", "kill", KILL_ALL_MEMBERS, "--signal=SIGKILL", this.unit],
        { env: this.envCache.managerEnvironment(), stdio: "ignore", timeout: SYSTEMCTL_TIMEOUT_MS },
      );
    } catch (_scopeKillFailed) {
      // Host exit cannot report one range; the runtime continues with the rest.
    }
  }

  private observeRequestConsumption(): void {
    if (this.establishment === "pending" && !this.host.exists(this.startup.files.requestPath)) {
      this.establishment = "established";
    }
  }

  private absentUnit(): boolean {
    this.observeRequestConsumption();
    if (this.establishment === "established") return false;
    if (!this.direct.running() && this.host.exists(this.startup.files.requestPath)) {
      return false;
    }
    if (this.killFailure !== undefined) throw this.killFailure;
    return true;
  }

  private emptyRange(tasksCurrent: number | undefined): boolean {
    return (
      this.terminationRequested &&
      tasksCurrent === 0 &&
      (!this.direct.running() || !this.host.exists(this.startup.files.requestPath))
    );
  }

  private async releaseEmptyRange(): Promise<void> {
    try {
      await this.host.querySystemctl(
        this.host.systemctl,
        ["--user", "stop", this.unit],
        this.envCache.managerEnvironment(),
      );
    } catch (_scopeStopFailed) {
      // The range is already empty; a failed cleanup leaves only the transient unit.
    }
  }

  private parseUnitState(stdout: string): {
    loadState: string;
    activeState: string;
    tasksCurrent: number | undefined;
  } {
    const values = new Map<string, string>();
    for (const line of stdout.split(/\r?\n/u)) {
      if (line === "") continue;
      const separator = line.indexOf("=");
      if (separator <= 0) {
        throw new Error(
          `systemctl returned malformed state for ${this.unit}: ${JSON.stringify(stdout.trim())}`,
        );
      }
      const name = line.slice(0, separator);
      if (values.has(name)) {
        throw new Error(`systemctl returned duplicate ${name} for ${this.unit}`);
      }
      values.set(name, line.slice(separator + 1));
    }
    const loadState = values.get("LoadState");
    const activeState = values.get("ActiveState");
    const reportedTasks = values.get("TasksCurrent");
    const tasksCurrent = reportedTasks === "[not set]" ? undefined : reportedTasks;
    if (
      values.size !== (reportedTasks === undefined ? 2 : 3) ||
      loadState === undefined ||
      activeState === undefined
    ) {
      throw new Error(
        `systemctl returned incomplete state for ${this.unit}: ${JSON.stringify(stdout.trim())}`,
      );
    }
    if (tasksCurrent !== undefined && !/^\d+$/u.test(tasksCurrent)) {
      throw new Error(
        `systemctl returned a non-numeric TasksCurrent for ${this.unit}: ${JSON.stringify(tasksCurrent)}`,
      );
    }
    return {
      loadState,
      activeState,
      tasksCurrent: tasksCurrent === undefined ? undefined : Number(tasksCurrent),
    };
  }

  private async rangeActive(): Promise<boolean> {
    await this.pendingSignals;
    if (this.stopped) return false;
    this.observeRequestConsumption();
    const generation = this.wakeGeneration;
    const directRunning = this.direct.running();
    // Cgroup v2 fast path: observe scope population directly via `cgroup.events`
    // without spawning `systemctl --user show` on the Host thread.
    if (this.cgroupDir !== undefined) {
      const cg = readScopeCgroupState(this.host, this.cgroupDir);
      if (cg === "absent") {
        if (this.establishment === "established") return false;
        if (generation !== this.wakeGeneration) return true;
        return this.absentUnit();
      }
      if (cg === "empty") {
        if (this.establishment === "established") {
          return directRunning;
        }
        if (this.emptyRange(0)) {
          await this.releaseEmptyRange();
          return false;
        }
        return true;
      }
      if (cg === "populated") {
        this.establishment = "established";
        if (generation !== this.wakeGeneration) return true;
        if (this.killFailure !== undefined) {
          if (directRunning && this.directKillSettlement !== undefined) {
            const settlement = this.directKillSettlement;
            this.directKillSettlement = undefined;
            await settlement;
            return this.rangeActive();
          }
          throw this.killFailure;
        }
        return true;
      }
      // `cg === 'unreadable'`: fall through to authoritative `systemctl --user show`.
    }
    const result = await this.host.querySystemctl(
      this.host.systemctl,
      [
        "--user",
        "show",
        this.unit,
        "--property=LoadState",
        "--property=ActiveState",
        "--property=TasksCurrent",
      ],
      this.envCache.managerEnvironment(),
    );
    const output = `${result.stdout}\n${result.stderr}`;
    if (result.status === 0) {
      const { loadState, activeState, tasksCurrent } = this.parseUnitState(result.stdout);
      if (loadState === "not-found" && activeState === "inactive") {
        if (this.establishment === "established") return false;
        if (generation !== this.wakeGeneration) return true;
        return this.absentUnit();
      }
      if (loadState !== "loaded") {
        if (generation !== this.wakeGeneration) return true;
        throw new Error(
          `systemctl returned unknown state for ${this.unit}: ${JSON.stringify({ loadState, activeState })}`,
        );
      }
      this.establishment = "established";
      if (activeState === "inactive" || activeState === "failed") return false;
      if (generation !== this.wakeGeneration) return true;
      if (!["active", "activating", "reloading", "deactivating"].includes(activeState)) {
        throw new Error(
          `systemctl returned unknown ActiveState for ${this.unit}: ${JSON.stringify(activeState)}`,
        );
      }
      if (this.emptyRange(tasksCurrent)) {
        await this.releaseEmptyRange();
        return false;
      }
      if (this.killFailure !== undefined) {
        if (directRunning && this.directKillSettlement !== undefined) {
          const settlement = this.directKillSettlement;
          this.directKillSettlement = undefined;
          await settlement;
          return this.rangeActive();
        }
        throw this.killFailure;
      }
      return true;
    }
    if (generation !== this.wakeGeneration) return true;
    if (!MISSING_UNIT.test(output)) {
      if (result.error !== undefined) throw result.error;
      throw new Error(
        `systemctl could not read ${this.unit}: ${output.trim() || `exit ${String(result.status)}`}`,
      );
    }
    return this.absentUnit();
  }

  private wakeObservation(): void {
    this.wakeGeneration += 1;
    this.wakeWaiter?.resolve();
    this.wakeWaiter = undefined;
  }

  private async waitForPoll(delayMs: number, generation: number): Promise<void> {
    if (generation !== this.wakeGeneration) return;
    const wake = Promise.withResolvers<void>();
    const waiter = { generation, resolve: wake.resolve };
    const sleepController = new AbortController();
    this.wakeWaiter = waiter;
    try {
      await Promise.race([this.host.sleep(delayMs, sleepController.signal), wake.promise]);
    } finally {
      sleepController.abort();
      if (this.wakeWaiter === waiter) this.wakeWaiter = undefined;
    }
  }

  async waitForExit(): Promise<void> {
    if (this.stopped) return;
    this.observation ??= (async () => {
      const useCgroupPoll = this.cgroupDir !== undefined;
      let pollIntervalMs = useCgroupPoll
        ? CGROUP_INITIAL_POLL_INTERVAL_MS
        : SCOPE_INITIAL_POLL_INTERVAL_MS;
      const maxPollIntervalMs = useCgroupPoll ? CGROUP_MAX_POLL_INTERVAL_MS : SYSTEMCTL_TIMEOUT_MS;
      let generation = this.wakeGeneration;
      while (await this.rangeActive()) {
        await this.waitForPoll(pollIntervalMs, generation);
        generation = this.wakeGeneration;
        if (this.establishment === "established") {
          pollIntervalMs = Math.min(pollIntervalMs * 2, maxPollIntervalMs);
        }
      }
      this.stopped = true;
    })().catch((error: unknown) => {
      this.observation = undefined;
      throw error;
    });
    await this.observation;
  }

  cleanup(): void {
    void this.host.cleanupLaunchFilesAsync(this.startup.files);
  }
}

function directOutcome(
  child: ReturnType<typeof spawn>,
  startup: LinuxScopeStartup,
): Promise<SubprocessOutcome> {
  return new Promise((resolveOutcome, rejectOutcome) => {
    let settled = false;
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      rejectOutcome(error);
    });
    child.once("exit", (exitCode, signal) => {
      if (settled) return;
      settled = true;
      try {
        resolveOutcome(startup.resolveOutcome({ exitCode, signal }));
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        rejectOutcome(failure);
      }
    });
  });
}

/**
 * Send a direct-process signal, distinguishing an absent PID from failed delivery.
 */
export function signalLinuxDirectProcess(pid: number, send: () => boolean): boolean {
  try {
    if (send()) return true;
  } catch (_signalFailed) {
    /* A failed signal still permits an independent absence observation. */
  }
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

function signalChildGroup(child: ReturnType<typeof spawn>, signal: "SIGTERM" | "SIGKILL"): boolean {
  let groupSignalled = false;
  try {
    groupSignalled = process.kill(-(child.pid as number), signal);
  } catch (_groupSignalFailed) {
    /* A missing or inaccessible group still permits a direct-process attempt. */
  }
  if (groupSignalled && signal === "SIGTERM") return true;
  return signalLinuxDirectProcess(child.pid as number, () =>
    process.kill(child.pid as number, signal),
  );
}

/**
 * Deep module owning Linux transient-scope capability selection, TTL confirmation,
 * ordinary/terminal scope launch, and cgroup v2 fast-path lifecycle management.
 */
export class LinuxContainment {
  private state: SelectorState = { kind: "unprobed", trigger: "first" };
  private generation = 0;

  constructor(
    private readonly envCache: HostEnvironmentCache,
    private readonly host: LinuxHostPort = defaultLinuxHostPort,
    private readonly confirmTtlMs: number = DEFAULT_CONFIRM_TTL_MS,
  ) {}

  /** Choose Linux scope vs fallback containment for the next launch. */
  select(): LinuxContainmentDecision {
    const state = this.state;
    if (state.kind === "unprobed") return this.probe(state.trigger);
    if (state.kind === "available") {
      const now = this.host.now();
      if (this.confirmTtlMs > 0 && now - state.confirmedAt < this.confirmTtlMs) {
        return {
          kind: "scope",
          reason: "manager-confirmed",
          literalArgv: state.literalArgv,
          cgroupParentDir: state.cgroupParentDir,
          generation: this.generation,
          probe: undefined,
        };
      }
      if (this.launcherIdentity() !== state.launcher) return this.probe("launcher-changed");
      if (this.confirmManager()) {
        state.confirmedAt = now;
        return {
          kind: "scope",
          reason: "manager-confirmed",
          literalArgv: state.literalArgv,
          cgroupParentDir: state.cgroupParentDir,
          generation: this.generation,
          probe: undefined,
        };
      }
      return { kind: "fallback", reason: "manager-unconfirmed", probe: undefined };
    }
    const listener = this.managerListener();
    if (listener === undefined)
      return { kind: "fallback", reason: "no-listener", probe: undefined };
    if (listener === state.listener)
      return { kind: "fallback", reason: "same-listener", probe: undefined };
    return this.probe("new-listener");
  }

  /** Record that a launch under `generation` exited before its bootstrap consumed the launch request. */
  reportStartFailure(generation: number): void {
    if (generation === this.generation)
      this.state = { kind: "unprobed", trigger: "scope-not-started" };
  }

  /** Launch one ordinary subprocess inside a transient user scope. */
  launchOrdinary(
    spec: SubprocessSpawnSpec,
    targetEnv: Record<string, string>,
    decision: Extract<LinuxContainmentDecision, { kind: "scope" }>,
  ): ManagedProcessLaunch {
    const invocation = this.host.resolveRunnerInvocation();
    const stdio = runnerStdio(spec, false);
    const files = this.host.createLaunchFiles({
      cwd: spec.cwd,
      env: targetEnv,
      pipeFds: stdio.slice(0, 3).flatMap((disposition, fd) => (disposition === "pipe" ? [fd] : [])),
      ...(spec.stdio.control === undefined ? {} : { control: spec.stdio.control }),
    });
    const startup = new LinuxScopeStartup(files, "subprocess", this.host);
    const unitBase = unitStem("dsh-subprocess");
    const unit = `${unitBase}.scope`;
    const cgroupDir =
      decision.cgroupParentDir === undefined ? undefined : join(decision.cgroupParentDir, unit);
    let child: ReturnType<typeof spawn>;
    try {
      child = this.host.spawn(
        this.host.systemdRun,
        scopeArgs(unitBase, decision.literalArgv, invocation, spec.argv),
        {
          cwd: this.host.cwd(),
          env: this.envCache.runnerEnvironment(files.requestPath, SUBPROCESS_RUNNER_ENV),
          stdio,
          detached: true,
        },
      );
    } catch (error) {
      this.host.cleanupLaunchFiles(files);
      throw error;
    }
    const direct = directOutcome(child, startup);
    const owner = new SystemdScopeOwner(
      unit,
      startup,
      {
        running: () =>
          child.pid !== undefined && child.exitCode === null && child.signalCode === null,
        signal: (signal) => signalChildGroup(child, signal),
        settled: direct,
      },
      this.host,
      this.envCache,
      cgroupDir,
    );
    return {
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      control: controlPipe(child, spec.stdio.control),
      direct,
      owner,
    };
  }

  /** Prepare one Linux PTY scope using the same launch request and bootstrap core. */
  prepareTerminal(
    spec: SubprocessTerminalSpawnSpec,
    targetEnv: Record<string, string>,
    decision: Extract<LinuxContainmentDecision, { kind: "scope" }>,
  ): LinuxTerminalScopeLaunch {
    const invocation = this.host.resolveRunnerInvocation();
    const files = this.host.createLaunchFiles({ cwd: spec.cwd, env: targetEnv });
    const startup = new LinuxScopeStartup(files, "terminal", this.host);
    const unitBase = unitStem("dsh-terminal");
    const unit = `${unitBase}.scope`;
    const cgroupDir =
      decision.cgroupParentDir === undefined ? undefined : join(decision.cgroupParentDir, unit);
    return {
      command: this.host.systemdRun,
      args: scopeArgs(unitBase, decision.literalArgv, invocation, spec.argv),
      cwd: this.host.cwd(),
      env: this.envCache.runnerEnvironment(files.requestPath, SUBPROCESS_RUNNER_ENV),
      bindOwner: (direct) =>
        new SystemdScopeOwner(unit, startup, direct, this.host, this.envCache, cgroupDir),
      resolveOutcome: (outcome) => startup.resolveOutcome(outcome),
      cleanup: () => {
        this.host.cleanupLaunchFiles(files);
      },
    };
  }

  private probe(trigger: LinuxProbeTrigger): LinuxContainmentDecision {
    this.generation += 1;
    // Read before probing: a manager that starts during a failed probe then counts as a new listener.
    const listener = this.managerListener();
    const launcher = this.launcherIdentity();
    const capabilities = this.probeNative();
    if (capabilities === undefined) {
      this.state = { kind: "unavailable", listener };
      return { kind: "fallback", reason: "probe-unavailable", probe: trigger };
    }
    this.state = {
      kind: "available",
      literalArgv: capabilities.literalArgv,
      cgroupParentDir: capabilities.cgroupParentDir,
      launcher,
      confirmedAt: this.host.now(),
    };
    return {
      kind: "scope",
      reason: "probe-available",
      literalArgv: capabilities.literalArgv,
      cgroupParentDir: capabilities.cgroupParentDir,
      generation: this.generation,
      probe: trigger,
    };
  }

  private probeNative():
    | { literalArgv: LiteralArgvOptions; cgroupParentDir: string | undefined }
    | undefined {
    try {
      this.host.loadLinuxExecve();
      const invocation = this.host.resolveRunnerInvocation();
      if (!this.host.runnerAvailable(invocation)) return undefined;
    } catch {
      return undefined;
    }
    const attempt = (
      literalArgv: LiteralArgvOptions,
    ): { created: boolean; stderr: string; cgroupParentDir: string | undefined } => {
      const unitBase = unitStem("dsh-subprocess-probe");
      const unit = `${unitBase}.scope`;
      const result = this.host.spawnSync(
        this.host.systemdRun,
        [
          "--user",
          "--scope",
          "--quiet",
          "--collect",
          ...literalArgv,
          `--unit=${unitBase}`,
          "--",
          this.host.systemctl,
          "--user",
          "show",
          unit,
          "--property=ActiveState",
          "--property=ControlGroup",
        ],
        {
          encoding: "utf8",
          env: this.envCache.quietSystemdEnvironment(),
          stdio: ["ignore", "pipe", "pipe"],
          timeout: SYSTEMCTL_TIMEOUT_MS,
        },
      );
      const created = result.error === undefined && result.status === 0;
      const cgroupParentDir =
        created && typeof result.stdout === "string"
          ? parseControlGroupParentDir(this.host, result.stdout, unit)
          : undefined;
      return {
        created,
        stderr: typeof result.stderr === "string" ? result.stderr : "",
        cgroupParentDir,
      };
    };
    const current = attempt([LITERAL_ARGV_OPTION]);
    if (current.created)
      return { literalArgv: [LITERAL_ARGV_OPTION], cgroupParentDir: current.cgroupParentDir };
    if (!LITERAL_ARGV_OPTION_REJECTED.test(current.stderr)) return undefined;
    const fallback = attempt([]);
    return fallback.created
      ? { literalArgv: [], cgroupParentDir: fallback.cgroupParentDir }
      : undefined;
  }

  private managerListener(): string | undefined {
    const runtimeDirectory = this.host.readParentEnv().XDG_RUNTIME_DIR;
    if (runtimeDirectory === undefined || runtimeDirectory === "") return undefined;
    return unixSocketListener(this.host, join(runtimeDirectory, "systemd", "private"));
  }

  private confirmManager(): boolean {
    if (this.managerListener() !== undefined) return true;
    const result = this.host.spawnSync(
      this.host.systemctl,
      ["--user", "show", "--property=Version", "--value"],
      { env: this.envCache.managerEnvironment(), stdio: "ignore", timeout: SYSTEMCTL_TIMEOUT_MS },
    );
    return result.error === undefined && result.status === 0;
  }

  private launcherIdentity(): string | undefined {
    const command = this.host.systemdRun;
    const pathEnv = this.host.readParentEnv().PATH ?? "";
    const candidates = command.includes("/")
      ? [command]
      : pathEnv
          .split(":")
          .filter((directory) => directory !== "")
          .map((directory) => join(directory, command));
    for (const candidate of candidates) {
      let stats: FileIdentityStat | undefined;
      try {
        stats = this.host.statIdentity(candidate);
      } catch (_unreadableCandidate) {
        continue;
      }
      if (stats?.isFile() === true) {
        return `${String(stats.dev)}:${String(stats.ino)}:${String(stats.size)}:${String(stats.mtimeMs)}`;
      }
    }
    return undefined;
  }
}
