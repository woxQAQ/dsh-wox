/**
 * Drop-in optimized LocalSubprocessRuntime bundle for DeepSeek Harness (dsh).
 *
 * Delegates environment scrubbing & PATH caching to {@link HostEnvironmentCache}
 * and Linux transient-scope containment to {@link LinuxContainment}, removing
 * module-global caches and scratch-field decision channels.
 */

import { userInfo } from "node:os";
import type { Duplex } from "node:stream";
import { Context } from "@deepseek-ai/cordis";
import type * as NodePty from "node-pty";
import type { IPtyForkOptions, IWindowsPtyForkOptions } from "node-pty";
import { createLazyRequire } from "@deepseek-ai/dsh-lazy-require";
import { SubprocessRuntime, SubprocessError } from "@deepseek-ai/dsh-subprocess";
import type {
  SubprocessHandle,
  SubprocessSpawnSpec,
  SubprocessTerminalHandle,
  SubprocessTerminalEnvironment,
  SubprocessTerminalSpawnSpec,
} from "@deepseek-ai/dsh-subprocess";
import {
  logSpillFailure,
  prepareManagedProcessBinding,
} from "@deepseek-ai/dsh-subprocess-local/output";
import {
  bindManagedProcess,
  spawnSubprocess,
  validateSubprocessSpec,
  type LocalSubprocessHandle,
  type SpawnInternals,
} from "./spawn.ts";
import { HostEnvironmentCache } from "./host-env.ts";
import {
  LinuxContainment,
  LinuxScopeNotStartedError,
  signalLinuxDirectProcess,
  type LinuxContainmentDecision,
  type LinuxTerminalScopeLaunch,
} from "./linux-containment.ts";
import { launchWindowsJob, probeWindowsJob } from "./windows-job.ts";
import { createProcessInspector, type ProcessInspector } from "./process-inspector.ts";
import { LocalTerminalHandle } from "./terminal.ts";
import { prepareShellActivity } from "./shell-activity.ts";

const requireNodePty = createLazyRequire<typeof NodePty>("node-pty", import.meta.url);

/** Load node-pty, reporting a missing or unloadable native module as `SUBPROCESS_PTY_UNAVAILABLE`. */
function loadNodePty(): typeof NodePty {
  try {
    return requireNodePty();
  } catch (error) {
    throw new SubprocessError(
      `subprocess-local: terminals are unavailable because node-pty cannot be loaded: ${String(error)}`,
      "SUBPROCESS_PTY_UNAVAILABLE",
      { cause: error },
    );
  }
}

type ContainmentSelection =
  | {
      readonly kind: "linux-scope";
      readonly decision: Extract<LinuxContainmentDecision, { kind: "scope" }>;
    }
  | { readonly kind: "windows-job" }
  | { readonly kind: "fallback" };

/**
 * Local subprocess provider with instance-scoped environment/PATH caching and
 * non-blocking Linux cgroup v2 / async `systemctl` containment.
 */
export class LocalSubprocessRuntime extends SubprocessRuntime {
  private live = new Set<LocalSubprocessHandle>();
  private terminals = new Set<LocalTerminalHandle>();
  private controlChannels = new Set<Duplex>();
  internals: SpawnInternals = {};
  private fallbackWarningIssued = false;
  private readonly envCache = new HostEnvironmentCache();
  private readonly linuxContainment = new LinuxContainment(this.envCache);
  terminalInspector: ProcessInspector | undefined;

  constructor(ctx: Context) {
    super(ctx);
    ctx.effect(() => {
      const onHostExit = (): void => {
        this.terminateForHostExit();
      };
      process.prependListener("exit", onHostExit);
      return async () => {
        await this.disposeManagedProcesses();
        process.off("exit", onHostExit);
      };
    }, "local subprocess teardown");
  }

  private readonly reportSpillFailure = logSpillFailure(this.ctx.logger, "subprocess-local");

  private terminateForHostExit(): void {
    for (const handle of this.live) {
      try {
        handle.terminateForHostExit();
      } catch (_ordinaryRangeTerminationFailed) {
        // Host exit cannot await or report one target; continue with the rest.
      }
    }
    for (const terminal of this.terminals) {
      try {
        terminal.terminateForHostExit();
      } catch (_terminalTerminationFailed) {
        // One terminal must not prevent final termination of another target.
      }
    }
  }

  private async disposeManagedProcesses(): Promise<void> {
    const pending: Promise<unknown>[] = [];
    for (const handle of this.live) {
      handle.terminate();
      pending.push(
        Promise.all([handle.done.catch(() => {}), handle.waitForExit()]).then(() => {
          this.live.delete(handle);
        }),
      );
    }
    for (const terminal of this.terminals) {
      pending.push(
        terminal.terminate().then(() => {
          this.terminals.delete(terminal);
        }),
      );
    }
    const outcomes = await Promise.allSettled(pending);
    await Promise.all(
      [...this.controlChannels].map(
        (control) =>
          new Promise<void>((resolveClose) => {
            control.once("close", () => {
              resolveClose();
            });
            control.destroy();
          }),
      ),
    );
    this.controlChannels.clear();
    const failures: unknown[] = [];
    for (const outcome of outcomes) {
      if (outcome.status === "rejected") failures.push(outcome.reason);
    }
    if (failures.length > 0) this.terminateForHostExit();
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) throw new AggregateError(failures, "local subprocess teardown failed");
  }

  resolveExecutable(
    command: string,
    env?: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ): Promise<string> {
    return this.envCache.resolveExecutable(command, env, signal);
  }

  spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
    validateSubprocessSpec(spec);
    const env = this.envCache.targetEnvironment(spec);
    const containment = this.selectContainmentMode("ordinary");
    let handle: LocalSubprocessHandle;
    const internals: SpawnInternals = {
      ...this.internals,
      onSpillFailure: this.reportSpillFailure,
    };
    if (containment.kind === "fallback") {
      handle = spawnSubprocess(spec, this.envCache, internals);
    } else {
      const binding = prepareManagedProcessBinding(internals);
      const launch =
        containment.kind === "windows-job"
          ? launchWindowsJob(spec, env, this.envCache)
          : this.linuxContainment.launchOrdinary(spec, env, containment.decision);
      handle = bindManagedProcess(spec, launch, binding);
      if (containment.kind === "linux-scope") {
        this.watchLinuxScopeStart(handle.done, containment.decision.generation);
      }
    }
    this.live.add(handle);
    const control = handle.control;
    if (control !== undefined) {
      this.controlChannels.add(control);
      control.once("close", () => {
        this.controlChannels.delete(control);
      });
    }
    const release = (): Promise<void> =>
      handle.waitForExit().then(() => {
        this.live.delete(handle);
      });
    void handle.done.then(release, release).catch(() => {});
    return handle;
  }

  private watchLinuxScopeStart(done: Promise<unknown>, generation: number): void {
    void done.catch((error: unknown) => {
      if (error instanceof LinuxScopeNotStartedError) {
        this.linuxContainment.reportStartFailure(generation);
      }
    });
  }

  private selectContainmentMode(kind: "ordinary" | "terminal"): ContainmentSelection {
    const platform = this.internals.platform ?? process.platform;
    let fallbackReason: string | undefined;
    if (platform === "linux") {
      const decision = this.linuxContainment.select();
      const probe = decision.probe === undefined ? "" : `, probed after ${decision.probe}`;
      this.ctx.logger.debug(
        `linux native containment: ${decision.kind} (${decision.reason}${probe})`,
      );
      if (decision.kind === "scope") {
        return { kind: "linux-scope", decision };
      }
      fallbackReason = "the current user-systemd scope or private bootstrap is unavailable";
    }
    if (kind === "ordinary" && platform === "win32" && probeWindowsJob()) {
      return { kind: "windows-job" };
    }
    this.warnFallback(platform, kind, fallbackReason);
    return { kind: "fallback" };
  }

  private warnFallback(
    platform: NodeJS.Platform,
    kind: "ordinary" | "terminal",
    selectedReason?: string,
  ): void {
    if (this.fallbackWarningIssued) return;
    this.fallbackWarningIssued = true;
    const reason =
      selectedReason ??
      (platform === "darwin"
        ? "macOS has no supported persistent process-range owner"
        : platform === "win32"
          ? kind === "terminal"
            ? "Windows ConPTY remains outside Job containment"
            : "the Win32 Job runner is unavailable"
          : `platform ${platform} has no native managed range`);
    this.ctx.logger.warn(
      `subprocess-local is using weaker process-tree containment because ${reason}; descendants that escape the process group or direct-parent tree are not guaranteed to terminate or delay waitForExit()`,
    );
  }

  async terminalEnvironment(signal?: AbortSignal): Promise<SubprocessTerminalEnvironment> {
    signal?.throwIfAborted();
    const platform = process.platform === "win32" ? "windows" : "posix";
    const defaultShell =
      platform === "windows"
        ? process.env.ComSpec || undefined
        : process.env.SHELL || userInfo().shell || undefined;
    return { platform, ...(defaultShell === undefined ? {} : { defaultShell }) };
  }

  async spawnTerminal(spec: SubprocessTerminalSpawnSpec): Promise<SubprocessTerminalHandle> {
    const file = spec.argv[0];
    if (file === undefined || file.length === 0) {
      throw new SubprocessError(
        "subprocess-local: terminal argv must contain a program",
        "SUBPROCESS_INVALID_ARGV",
      );
    }
    spec.signal?.throwIfAborted();
    const inspector = this.terminalInspector ?? createProcessInspector();
    const containment = this.selectContainmentMode("terminal");
    const env = this.envCache.targetEnvironment(spec);
    const platform = this.internals.platform ?? process.platform;
    const activity = prepareShellActivity(spec, env, platform);
    const launch =
      activity === undefined ? spec : { ...spec, argv: activity.argv, env: activity.env };
    const options: IPtyForkOptions | IWindowsPtyForkOptions = {
      name: spec.terminalType,
      rows: spec.rows,
      cols: spec.cols,
      cwd: spec.cwd,
      env: { ...(activity?.env ?? env), TERM: spec.terminalType },
      ...(platform === "win32" ? { useConptyDll: true } : {}),
    };
    let scope: LinuxTerminalScopeLaunch | undefined;
    let terminal: NodePty.IPty;
    try {
      scope =
        containment.kind !== "linux-scope"
          ? undefined
          : this.linuxContainment.prepareTerminal(
              launch,
              { ...(activity?.env ?? env), PWD: spec.cwd, TERM: spec.terminalType },
              containment.decision,
            );
      if (scope !== undefined) {
        options.cwd = scope.cwd;
        options.env = scope.env;
      }
      terminal = loadNodePty().spawn(
        scope?.command ?? file,
        scope?.args ?? launch.argv.slice(1),
        options,
      );
    } catch (error) {
      scope?.cleanup();
      activity?.dispose();
      throw error;
    }
    let handle: LocalTerminalHandle | undefined;
    const directSettlement = Promise.withResolvers<void>();
    const owner = scope?.bindOwner({
      running: () => handle?.running ?? true,
      settled: directSettlement.promise,
      signal: (signal) =>
        signalLinuxDirectProcess(terminal.pid, () => process.kill(terminal.pid, signal)),
    });
    handle = new LocalTerminalHandle(
      terminal,
      inspector,
      spec.graceMs,
      platform,
      owner,
      scope?.resolveOutcome,
      activity,
      () => {
        this.terminals.delete(handle as LocalTerminalHandle);
      },
      spec.shellActivity === true,
    );
    this.terminals.add(handle);
    if (containment.kind === "linux-scope") {
      this.watchLinuxScopeStart(handle.done, containment.decision.generation);
    }
    const release = async (): Promise<void> => {
      directSettlement.resolve();
      if (spec.shellActivity === true) return;
      await handle.terminate();
      this.terminals.delete(handle);
    };
    void handle.done.then(release, release).catch(() => {});
    return handle;
  }
}

export default LocalSubprocessRuntime;
