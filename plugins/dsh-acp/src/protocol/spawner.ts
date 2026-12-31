/**
 * Subprocess spawner seam for ACP agents: prefers DSH's managed `ctx.subprocess`
 * service when composed (giving process-tree containment and clean teardown)
 * and falls back to Node's `child_process.spawn` in standalone/test runs.
 */

import { spawn as nodeSpawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { SubprocessRuntime } from "@deepseek-ai/dsh-subprocess";

export interface AcpChild {
  readonly stdin: Writable;
  readonly stdout: Readable;
  readonly stderr: Readable | null;
  readonly exit: Promise<{ code: number | null; signal: string | null }>;
  kill(signal?: NodeJS.Signals): void;
}

export interface AcpSpawnSpec {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
}

export type AcpSpawner = (spec: AcpSpawnSpec) => AcpChild;

export function createNodeSpawner(): AcpSpawner {
  return ({ argv, cwd, env }) => {
    const [command, ...args] = argv;
    if (!command) throw new Error("ACP spawner requires a non-empty command");
    const child = nodeSpawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const exit = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      child.once("exit", (code, signal) => resolve({ code, signal }));
      child.once("error", () => resolve({ code: 1, signal: null }));
    });
    return {
      stdin: child.stdin,
      stdout: child.stdout,
      stderr: child.stderr,
      exit,
      kill: (signal = "SIGTERM") => {
        try {
          child.kill(signal);
        } catch {
          // Process already exited.
        }
      },
    };
  };
}

export function createSubprocessSpawner(runtime: SubprocessRuntime): AcpSpawner {
  return ({ argv, cwd, env }) => {
    const handle = runtime.spawn({
      argv: [...argv],
      cwd,
      ...(env !== undefined && Object.keys(env).length > 0 ? { env: { ...env } } : {}),
      stdio: { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
      graceMs: 3_000,
    });
    if (handle.stdin === undefined || handle.stdout === undefined) {
      handle.terminate();
      throw new Error("DSH subprocess did not attach stdio pipes");
    }
    const exit = handle.done.then(
      (outcome) => ({
        code: outcome.exitCode ?? null,
        signal: outcome.signal ?? null,
      }),
      () => ({ code: 1, signal: null }),
    );
    return {
      stdin: handle.stdin,
      stdout: handle.stdout,
      stderr: handle.stderr ?? null,
      exit,
      kill: () => {
        handle.terminate();
      },
    };
  };
}
