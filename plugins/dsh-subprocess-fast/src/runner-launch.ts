/** Parent-side invocation and stdio descriptors for the private native runner. */

import type { StdioOptions } from "node:child_process";
import { accessSync, constants as fsConstants } from "node:fs";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import type { SubprocessSpawnSpec } from "@deepseek-ai/dsh-subprocess";
import { SUBPROCESS_CONTROL_FD } from "@deepseek-ai/dsh-subprocess/control";

/** The one private environment variable consumed before target state is restored. */
export const SUBPROCESS_RUNNER_ENV = "DSH_SUBPROCESS_RUNNER" as const;

/** Sentinel used by the packaged bootstrap for the Windows IPC runner. */
export const WINDOWS_RUNNER_SELECTION = "windows" as const;

/** Non-empty command tuple used to launch the private runner entry. */
export type RunnerInvocation = [string, ...string[]];

/**
 * Resolve the packaged or installed upstream runner entry.
 */
export function spawnRunnerInvocation(): RunnerInvocation {
  if ("pkg" in process) return [process.execPath];
  return [
    process.execPath,
    fileURLToPath(import.meta.resolve("@deepseek-ai/dsh-subprocess-local/runner")),
  ];
}

/**
 * Check the concrete runner executable and entry paths without executing a probe mode.
 */
export function runnerInvocationAvailable(
  invocation: RunnerInvocation = spawnRunnerInvocation(),
): boolean {
  try {
    if (isAbsolute(invocation[0])) accessSync(invocation[0], fsConstants.X_OK);
    const entry = invocation.at(-1);
    if (entry !== undefined && entry !== invocation[0] && isAbsolute(entry)) {
      accessSync(entry, fsConstants.R_OK);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Build direct Linux target stdio, or isolated Windows runner stdio with IPC
 * on fd 3 and target carriers on fd 4 through fd 6; optional control uses fd 7.
 */
export function runnerStdio(
  spec: SubprocessSpawnSpec,
  ipc: boolean,
  stdinCarrier: "pipe" | number = "pipe",
): Exclude<StdioOptions, string> {
  const targetStdio: StdioOptions = [
    spec.stdio.stdin === "ignore" ? "ignore" : "pipe",
    spec.stdio.stdout === "inherit" ? "inherit" : "pipe",
    spec.stdio.stderr === "inherit" ? "inherit" : "pipe",
  ];
  if (!ipc) {
    if (spec.stdio.control === "pipe") {
      while (targetStdio.length < SUBPROCESS_CONTROL_FD) targetStdio.push("ignore");
      targetStdio.push("overlapped");
    }
    return targetStdio;
  }
  const runner: StdioOptions = [
    "ignore",
    "ignore",
    "ignore",
    "ipc",
    stdinCarrier,
    spec.stdio.stdout === "inherit" ? 1 : "pipe",
    spec.stdio.stderr === "inherit" ? 2 : "pipe",
  ];
  if (spec.stdio.control === "pipe") runner.push("overlapped");
  return runner;
}
