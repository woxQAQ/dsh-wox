/**
 * Process spawning adapters for `agy acp --process-per-session`.
 *
 * Isolates OS process-group lifecycle (Node `child_process` fallback) and DSH
 * `SubprocessRuntime` integration behind the single `AcpSpawner` seam.
 */

import { spawn } from "node:child_process";
import type { Readable, Writable } from "node:stream";
import type { SubprocessRuntime } from "@deepseek-ai/dsh-subprocess";

export interface AcpChild {
  stdin: Writable;
  stdout: Readable;
  exited: Promise<{ code: number | null; signal: string | null }>;
  waitForExit?: () => Promise<unknown>;
  terminate(): void;
  stderrTail(): string;
}

export type AcpSpawner = (
  argv: readonly string[],
  cwd: string,
  env?: Readonly<NodeJS.ProcessEnv>,
) => AcpChild;

/** Adapt DSH's `SubprocessRuntime` onto the `AcpSpawner` seam. */
export function createSubprocessSpawner(subprocess: SubprocessRuntime): AcpSpawner {
  return (argv, cwd, env) => {
    const handle = subprocess.spawn({
      argv,
      cwd,
      stdio: { stdin: "pipe", stdout: "pipe", stderr: { maxBytes: 64 * 1024 } },
      graceMs: 5_000,
      env,
    });
    if (handle.stdin === undefined || handle.stdout === undefined) {
      throw new Error("agy-acp: subprocess missing piped stdio");
    }
    return {
      stdin: handle.stdin,
      stdout: handle.stdout,
      exited: handle.done.then(
        (outcome) => ({ code: outcome.exitCode, signal: outcome.signal }),
        (error: unknown) => ({
          code: null,
          signal: error instanceof Error ? error.message : String(error),
        }),
      ),
      waitForExit: () => handle.waitForExit(),
      terminate: () => handle.terminate(),
      stderrTail: () => handle.collected.stderr?.readFrom(0).text ?? "",
    };
  };
}

/** Default Node `child_process` spawner with process-group SIGTERM -> SIGKILL escalation. */
export function createNodeSpawner(): AcpSpawner {
  return (argv, cwd, env) => {
    const [cmd, ...args] = argv;
    if (cmd === undefined) throw new Error("agy-acp: empty argv");
    const detached = process.platform !== "win32";
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
      detached,
    });
    let stderr = "";
    let closed = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-64 * 1024);
    });
    const signalChild = (sig: NodeJS.Signals): void => {
      if (detached && child.pid !== undefined) {
        try {
          process.kill(-child.pid, sig);
          return;
        } catch {
          // Fall back to direct child kill if the group is gone.
        }
      }
      try {
        child.kill(sig);
      } catch {
        // Ignore already-exited child.
      }
    };
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      const done = (result: { code: number | null; signal: string | null }): void => {
        if (closed) return;
        closed = true;
        if (killTimer !== undefined) {
          clearTimeout(killTimer);
          killTimer = undefined;
        }
        resolve(result);
      };
      child.once("close", (code, signal) => done({ code, signal }));
      child.once("error", (error) => done({ code: null, signal: error.message }));
    });
    return {
      stdin: child.stdin,
      stdout: child.stdout,
      exited,
      terminate: () => {
        if (closed) return;
        signalChild("SIGTERM");
        if (killTimer === undefined) {
          killTimer = setTimeout(() => {
            killTimer = undefined;
            if (!closed) signalChild("SIGKILL");
          }, 5_000);
          killTimer.unref?.();
        }
      },
      stderrTail: () => stderr,
    };
  };
}
