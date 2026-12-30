/**
 * Cordis plugin entry point registering `agy acp` as a DeepSeek Harness LLM
 * provider.
 */

import { spawn } from "node:child_process";
import type { Context } from "@deepseek-ai/cordis";
import type { Session } from "@deepseek-ai/dsh-session";
import type { SubprocessRuntime } from "@deepseek-ai/dsh-subprocess";
import type { AcpSpawner } from "./acp-client.ts";
import { AgyAdapter } from "./adapter.ts";
import { Config } from "./config.ts";
import type { ImageResolver } from "./protocol.ts";
import { AgyRuntime } from "./runtime.ts";
import { appendAgySessionEvent } from "./step-events.ts";

export { Config } from "./config.ts";
export { AgyAdapter } from "./adapter.ts";
export { AgyRuntime } from "./runtime.ts";

export const name = "llm-agy-acp";
export const inject = ["llm", "subprocess"];

interface ImageStore {
  readImageRequest(
    ref: unknown,
    target: {
      width: number;
      height: number;
      maxImageBytes: number;
      imageTargetBytes: number;
      maxBytes?: number;
    },
    signal?: AbortSignal,
  ): Promise<{ data: Uint8Array; mediaType: string }>;
}

const REQUEST_IMAGE_MAX_BYTES = 7 * 1024 * 1024;

function createSpawner(subprocess: SubprocessRuntime | undefined): AcpSpawner {
  if (subprocess !== undefined) {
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

export function apply(ctx: Context, config: Config): void {
  const subprocess = ctx.get("subprocess") as SubprocessRuntime | undefined;
  const attachments = (): ImageStore | undefined =>
    ctx.get("attachments") as ImageStore | undefined;

  const readImage: ImageResolver = async (block) => {
    const store = attachments();
    if (store === undefined) return undefined;
    const ref = block.attachment;
    const image = await store.readImageRequest(ref, {
      width: ref.width,
      height: ref.height,
      maxImageBytes: REQUEST_IMAGE_MAX_BYTES,
      imageTargetBytes: REQUEST_IMAGE_MAX_BYTES,
      maxBytes: REQUEST_IMAGE_MAX_BYTES,
    });
    return { data: Buffer.from(image.data).toString("base64"), mimeType: image.mediaType };
  };

  const runtime = new AgyRuntime({
    config,
    spawnAcp: createSpawner(subprocess),
    readImage,
    canReadImages: () => attachments() !== undefined,
    log: {
      info: (message) => ctx.logger.info(message),
      warn: (message) => ctx.logger.warn(message),
    },
    onModelsChanged: () => ctx.emit("llm/models-updated", config.provider),
    isSubagentSession: (sessionId) => {
      const sessions = ctx.get("sessions") as
        | { get?(id: string): { header?: { origin?: string; parentSession?: string } } | undefined }
        | undefined;
      const header = sessions?.get?.(sessionId)?.header;
      return header?.origin === "subagent" || header?.parentSession !== undefined;
    },
    appendSessionEvent: (sessionId, type, data) => {
      const sessions = ctx.get("sessions") as { get?(id: string): Session | undefined } | undefined;
      const session = sessions?.get?.(sessionId);
      if (session === undefined) return;
      try {
        appendAgySessionEvent(session, type, data);
      } catch (error: unknown) {
        ctx.logger.warn(
          `agy-acp: failed to append ${type} event: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    },
  });

  const fiberEntry = (ctx.fiber as { entry?: { options?: { id?: string } } }).entry;
  const settingsNs = fiberEntry?.options?.id ?? name;
  const adapter = new AgyAdapter(runtime);
  let disposed = false;
  let warmupTask: Promise<void> | undefined;

  const onEvent = (
    event: string,
    listener: (...args: unknown[]) => unknown,
  ): (() => void) | undefined => {
    const bus = ctx as unknown as {
      on?: (name: string, fn: (...args: unknown[]) => unknown) => () => void;
    };
    return typeof bus.on === "function" ? bus.on(event, listener) : undefined;
  };

  ctx.effect(function* () {
    yield async () => {
      disposed = true;
      await runtime.dispose();
      if (warmupTask !== undefined) await warmupTask;
    };
    const offSessionEvent = onEvent("session/event", (session, event) => {
      const sid = (session as { id?: unknown } | undefined)?.id;
      const type = (event as { type?: unknown } | undefined)?.type;
      if (typeof sid === "string" && type === "turn/end") {
        runtime.cancelSessionTurn(sid, "DSH turn ended");
      }
    });
    if (typeof offSessionEvent === "function") yield offSessionEvent;

    const offSessionDisposed = onEvent("session/disposed", (session) => {
      const sid = (session as { id?: unknown } | undefined)?.id;
      if (typeof sid === "string") {
        void runtime.stopSession(sid, { close: true, reason: "DSH session disposed" });
      }
    });
    if (typeof offSessionDisposed === "function") yield offSessionDisposed;

    const offAgentDisposed = onEvent("agent/disposed", (payload) => {
      const sid = (payload as { agent?: { id?: unknown } } | undefined)?.agent?.id;
      if (typeof sid === "string") {
        void runtime.stopSession(sid, { close: true, reason: "DSH agent disposed" });
      }
    });
    if (typeof offAgentDisposed === "function") yield offAgentDisposed;

    const offSessionStop = onEvent("workspace/session-stop", async (request) => {
      const ids = (request as { sessionIds: readonly string[] }).sessionIds;
      await Promise.all(
        ids.map((sid) => runtime.stopSession(sid, { close: true, reason: "DSH session stopped" })),
      );
    });
    if (typeof offSessionStop === "function") yield offSessionStop;

    const offConfigurable = ctx.llm.registerConfigurableProviders([
      {
        provider: config.provider,
        displayName: runtime.displayName(),
        settingsNs,
        settingsPath: [],
        nativeAuth: { env: [], oauth: true },
      },
    ]);
    if (typeof offConfigurable === "function") yield offConfigurable;
    const offAdapter = ctx.llm.registerAdapter([config.provider], adapter);
    if (typeof offAdapter === "function") yield offAdapter;
  }, "agy-acp: runtime");

  if (config.warmup) {
    warmupTask = runtime.warmup().catch((error: unknown) => {
      if (!disposed) {
        ctx.logger.warn(
          `agy-acp: warmup failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
  }
}
