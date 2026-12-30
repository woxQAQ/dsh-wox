/**
 * Cordis plugin entry point registering `agy acp` as a DeepSeek Harness LLM
 * provider.
 */

import type { Context } from "@deepseek-ai/cordis";
import type { Session } from "@deepseek-ai/dsh-session";
import type { SubprocessRuntime } from "@deepseek-ai/dsh-subprocess";
import { createAgyAcpAdapter, createSubprocessSpawner } from "./adapter.ts";
import { Config } from "./config.ts";

export { AgyAcpAdapter, createAgyAcpAdapter } from "./adapter.ts";
export { Config } from "./config.ts";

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

export function apply(ctx: Context, config: Config): void {
  const subprocess = ctx.get("subprocess") as SubprocessRuntime | undefined;
  const attachments = (): ImageStore | undefined =>
    ctx.get("attachments") as ImageStore | undefined;
  const sessions = (): { get?(id: string): Session | undefined } | undefined =>
    ctx.get("sessions") as { get?(id: string): Session | undefined } | undefined;

  const adapter = createAgyAcpAdapter({
    config,
    ...(subprocess !== undefined ? { spawn: createSubprocessSpawner(subprocess) } : {}),
    images: {
      available: () => attachments() !== undefined,
      read: async (block) => {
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
      },
    },
    sessions: (sessionId) => sessions()?.get?.(sessionId),
    onModelsChanged: () => ctx.emit("llm/models-updated", config.provider),
    log: {
      info: (message) => ctx.logger.info(message),
      warn: (message) => ctx.logger.warn(message),
    },
  });

  const fiberEntry = (ctx.fiber as { entry?: { options?: { id?: string } } }).entry;
  const settingsNs = fiberEntry?.options?.id ?? name;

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
    yield () => adapter.dispose();

    const offs = [
      onEvent("session/event", (session, event) => {
        const sid = (session as { id?: unknown } | undefined)?.id;
        const type = (event as { type?: unknown } | undefined)?.type;
        if (typeof sid === "string" && type === "turn/end") {
          void adapter.notify({ kind: "turn-end", sessionId: sid, reason: "DSH turn ended" });
        }
      }),
      onEvent("session/disposed", (session) => {
        const sid = (session as { id?: unknown } | undefined)?.id;
        if (typeof sid === "string") {
          void adapter.notify({
            kind: "session-close",
            sessionIds: [sid],
            reason: "DSH session disposed",
          });
        }
      }),
      onEvent("agent/disposed", (payload) => {
        const sid = (payload as { agent?: { id?: unknown } } | undefined)?.agent?.id;
        if (typeof sid === "string") {
          void adapter.notify({
            kind: "session-close",
            sessionIds: [sid],
            reason: "DSH agent disposed",
          });
        }
      }),
      onEvent("workspace/session-stop", (request) =>
        adapter.notify({
          kind: "session-close",
          sessionIds: (request as { sessionIds: readonly string[] }).sessionIds,
          reason: "DSH session stopped",
        }),
      ),
      ctx.llm.registerConfigurableProviders([
        {
          provider: config.provider,
          displayName: adapter.providerInfo(config.provider).name,
          settingsNs,
          settingsPath: [],
          nativeAuth: { env: [], oauth: true },
        },
      ]),
      ctx.llm.registerAdapter([config.provider], adapter),
    ];

    for (const off of offs) {
      if (typeof off === "function") yield off;
    }
  }, "agy-acp: runtime");

  if (config.warmup) {
    void adapter.warmup();
  }
}
