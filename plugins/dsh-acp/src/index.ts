/**
 * Cordis Host entry point for `dsh-acp`:
 * - Exposes `ctx.acp` (`AcpService`) so concrete agent plugins (e.g. `dsh-acp-agy`)
 *   register their `AcpAgentSpec` + optional `AcpDialect`.
 * - Wraps stock `@deepseek-ai/dsh-agent-loop` through an isolated `agents` proxy
 *   so ordinary DSH presets run unmodified on `ReactLoopAgent` while `acp:*`
 *   presets run on `AcpAgentDriver`.
 * - Mirrors every registered ACP agent into `ctx.agentPresets` (when mounted)
 *   and serves authenticated Host HTTP/SSE routes for the browser UI.
 */

import type {} from "@deepseek-ai/dsh-agent-preset-registry";
import { Context, Service } from "@deepseek-ai/cordis";
import type { AgentFactory, AgentRegistry } from "@deepseek-ai/dsh-agent";
import AgentLoop from "@deepseek-ai/dsh-agent-loop";
import type { Session } from "@deepseek-ai/dsh-session";
import type { SubprocessRuntime } from "@deepseek-ai/dsh-subprocess";
import type { ContentBlock } from "@deepseek-ai/dsh-llm";
import { z } from "zod";
import { Config } from "./config.ts";
import { AcpAgentDriver } from "./driver/acp-driver.ts";
import type { InboxProjectionLike } from "./driver/inbox.ts";
import { registerAcpHttpRoutes } from "./http-api.ts";
import { createNodeSpawner, createSubprocessSpawner } from "./protocol/spawner.ts";
import { AgentFactoryRouter, runtimeFromLog } from "./router.ts";
import {
  ACP_PLUGIN_NAME,
  acpAgentIdFromPreset,
  presetIdForAcpAgent,
  type AcpAgentSummary,
  type AcpCapabilitySnapshot,
  type AcpPermissionOutcome,
  type AcpSessionSnapshot,
} from "./shared.ts";
import { createMemoryAcpStore, openAcpStore, type AcpStore } from "./storage.ts";
import type { AcpAgentRegistration, AcpService } from "./types.ts";

export * from "./types.ts";
export { Config } from "./config.ts";
export { AcpClient } from "./protocol/client.ts";
export { JsonRpcPeer, JsonRpcClosedError, JsonRpcRemoteError } from "./protocol/jsonrpc.ts";
export { createNodeSpawner, createSubprocessSpawner } from "./protocol/spawner.ts";
export { normalizeSessionOptions, inferOptionRole } from "./capabilities.ts";
export { AcpAgent } from "./driver/acp-agent.ts";
export { AcpAgentDriver } from "./driver/acp-driver.ts";
export { AgentFactoryRouter } from "./router.ts";

declare module "@deepseek-ai/dsh-session-projection/types" {
  interface SessionProjectionMap {
    acpRuntime: string | null;
  }
}

interface ImageStoreLike {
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

interface AgentPresetRegistryLike {
  register(definition: {
    readonly id: string;
    readonly name?: string;
    readonly description?: string;
    readonly order?: number;
    readonly plugins: readonly unknown[];
  }): Promise<() => Promise<void>>;
}

const REQUEST_IMAGE_MAX_BYTES = 7 * 1024 * 1024;
const EMPTY_INBOX: InboxProjectionLike = {
  queues: { "next-turn": [], "next-step": [] },
  claim: { pending: [], interrupted: [] },
};

function readSessionInboxState(session: Session): InboxProjectionLike {
  const readonlyView = (
    session as unknown as {
      readonlyView?: () => { getState?: (key: string) => { value?: unknown } | undefined };
    }
  ).readonlyView?.();
  const entry = readonlyView?.getState?.("inbox");
  const state = entry?.value as InboxProjectionLike | undefined;
  return state ?? EMPTY_INBOX;
}

function createFactoryCapturingAgentsProxy(
  realAgents: AgentRegistry,
  onSetFactory: (factory: AgentFactory) => () => void,
): AgentRegistry {
  // Expose a plain wrapper without Cordis tracker/original symbols so
  // `loopCtx.provide('agents', ...)` does not unwrap back to `realAgents`.
  return new Proxy(Object.create(null) as AgentRegistry, {
    get(_target, prop) {
      if (prop === "setFactory") {
        return (factory: AgentFactory) => onSetFactory(factory);
      }
      if (typeof prop === "symbol") return undefined;
      const value = Reflect.get(realAgents, prop, realAgents);
      return typeof value === "function" ? value.bind(realAgents) : value;
    },
  });
}

interface RegisteredEntry {
  readonly registration: AcpAgentRegistration;
  presetDispose?: Promise<() => Promise<void>> | undefined;
}

export class AcpRuntimeService extends Service implements AcpService {
  static inject = [
    "agents",
    "sessions",
    "llm",
    "tools",
    "systemPrompt",
    "sessionProjections",
    "sessionData",
  ];
  static Config = Config;

  private readonly registrations = new Map<string, RegisteredEntry>();
  private store: AcpStore = createMemoryAcpStore();
  private driver!: AcpAgentDriver;
  private router!: AgentFactoryRouter;
  private presetsRegistry: AgentPresetRegistryLike | undefined;

  constructor(
    ctx: Context,
    private readonly config: Config,
  ) {
    super(ctx, ACP_PLUGIN_NAME);
  }

  protected async [Service.init](): Promise<void> {
    const ctx = this.ctx;

    const storageDomain = ctx.get("storageDomain") as Parameters<typeof openAcpStore>[0];
    this.store = await openAcpStore(storageDomain, (msg) => ctx.logger.warn(msg));

    const runtimeSchema = z.string().nullable();
    await ctx.sessionProjections.register({
      key: "acpRuntime",
      stateVersion: 1,
      stateSchema: runtimeSchema,
      init: () => null,
      apply: (state, event) => (event.ignorable ? (runtimeFromLog([event]) ?? state) : state),
      wire: { viewSchema: runtimeSchema, view: (state) => state },
    });

    const subprocess = ctx.get("subprocess") as SubprocessRuntime | undefined;
    const spawner =
      subprocess !== undefined ? createSubprocessSpawner(subprocess) : createNodeSpawner();

    const readImage = async (
      block: Extract<ContentBlock, { type: "image" }>,
    ): Promise<{ readonly data: string; readonly mimeType: string } | undefined> => {
      const store = ctx.get("attachments") as ImageStoreLike | undefined;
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

    this.driver = new AcpAgentDriver({
      ctx,
      spawn: spawner,
      store: this.store,
      getAgent: (id) => this.registrations.get(id)?.registration,
      readInbox: readSessionInboxState,
      readImage,
      handshakeTimeoutMs: this.config.handshakeTimeoutMs,
      sessionTimeoutMs: this.config.sessionTimeoutMs,
      idleSessionTtlMs: this.config.idleSessionTtlMs,
      cancelGraceMs: this.config.cancelGraceMs,
    });

    this.router = new AgentFactoryRouter(ctx, this.driver, this.store, (id) =>
      this.registrations.has(id),
    );

    // Mount stock `@deepseek-ai/dsh-agent-loop` with an isolated `agents` proxy
    // that hands its factory to our router while preserving `ctx.agentLoop`,
    // `inbox` / `modelSelection` projections, and prompt variables globally.
    const realAgents = ctx.agents;
    const loopCtx = ctx.isolate("agents");
    const agentsProxy = createFactoryCapturingAgentsProxy(realAgents, (factory) =>
      this.router.captureNativeFactory(factory),
    );
    await loopCtx.plugin({
      name: "dsh-acp:agents-proxy",
      apply(proxyCtx) {
        proxyCtx.provide("agents", agentsProxy);
      },
    });
    await loopCtx.plugin(AgentLoop, {
      maxParallelToolCalls: this.config.maxParallelToolCalls,
    });

    // Register the multi-driver router on the real `ctx.agents` factory slot.
    ctx.effect(() => realAgents.setFactory(this.router.asAgentFactory()), "dsh-acp: setFactory");

    // Watch blank-session preset switches across `native <-> acp` and `acp:a <-> acp:b`.
    ctx.on("session/event", (session, event) => {
      if (event.type === "agent-preset/selected") {
        this.router.handlePresetSelected(session, event.data.agentPreset);
      }
    });

    // Sync ACP agent registrations with `ctx.agentPresets` whenever mounted.
    ctx.inject(["agentPresets"], (presetCtx) => {
      const registry = presetCtx.get("agentPresets") as AgentPresetRegistryLike | undefined;
      if (registry === undefined) return;
      this.presetsRegistry = registry;
      for (const entry of this.registrations.values()) {
        this.mountPreset(entry, registry);
      }
      presetCtx.effect(() => () => {
        if (this.presetsRegistry === registry) this.presetsRegistry = undefined;
      });
    });

    // Expose authenticated Host HTTP/SSE endpoints when web transport is active.
    ctx.inject(["connection"], (connCtx) => {
      connCtx.effect(() => registerAcpHttpRoutes(connCtx, this), "dsh-acp: http routes");
    });

    // Register custom stdio ACP agents declared in plugin config.
    for (const custom of this.config.customAgents) {
      ctx.effect(
        () =>
          this.registerAgent({
            source: "custom",
            spec: {
              id: custom.id,
              name: custom.name,
              ...(custom.description !== undefined ? { description: custom.description } : {}),
              command: custom.command,
              args: custom.args,
              env: custom.env,
              processMode: custom.processMode,
              ...(custom.order !== undefined ? { order: custom.order } : {}),
            },
          }),
        `dsh-acp: custom agent ${custom.id}`,
      );
    }

    ctx.effect(
      () => async () => {
        await this.driver.dispose();
        await this.store.close();
      },
      "dsh-acp: teardown",
    );
  }

  registerAgent(registration: AcpAgentRegistration): () => void {
    const id = registration.spec.id.trim();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) {
      throw new Error(
        `dsh-acp: invalid agent id "${registration.spec.id}" (expected lowercase letters, digits, hyphens)`,
      );
    }
    if (this.registrations.has(id)) {
      throw new Error(`dsh-acp: duplicate ACP agent registration "${id}"`);
    }

    const normalized: AcpAgentRegistration = {
      ...registration,
      source: registration.source ?? "plugin",
      spec: { ...registration.spec, id },
    };
    const entry: RegisteredEntry = { registration: normalized };
    this.registrations.set(id, entry);

    if (this.presetsRegistry !== undefined) {
      this.mountPreset(entry, this.presetsRegistry);
    }

    let disposed = false;
    return () => {
      if (disposed) return;
      disposed = true;
      if (this.registrations.get(id) === entry) {
        this.registrations.delete(id);
      }
      const presetDispose = entry.presetDispose;
      entry.presetDispose = undefined;
      if (presetDispose !== undefined) {
        void presetDispose.then((off) => off()).catch(() => undefined);
      }
      void this.driver.stopSharedClient(id);
    };
  }

  listAgents(): readonly AcpAgentSummary[] {
    return [...this.registrations.values()]
      .sort(
        (a, b) =>
          (a.registration.spec.order ?? 50) - (b.registration.spec.order ?? 50) ||
          a.registration.spec.id.localeCompare(b.registration.spec.id),
      )
      .map(({ registration }) => {
        const caps = this.store.getCapabilities(registration.spec.id);
        return {
          id: registration.spec.id,
          presetId: presetIdForAcpAgent(registration.spec.id),
          name: registration.spec.name,
          ...(registration.spec.description !== undefined
            ? { description: registration.spec.description }
            : {}),
          source: registration.source ?? "plugin",
          processMode: registration.spec.processMode ?? "per-session",
          ...(caps !== undefined ? { capabilities: caps } : {}),
        };
      });
  }

  getAgent(id: string): AcpAgentRegistration | undefined {
    return this.registrations.get(id)?.registration;
  }

  createSession(agentId: string, workspaceId: string): Promise<string> {
    return this.router.createSession(agentId, workspaceId);
  }

  agentIdForPreset(presetId: string | null | undefined): string | undefined {
    const id = acpAgentIdFromPreset(presetId);
    return id !== undefined && this.registrations.has(id) ? id : undefined;
  }

  probeAgent(id: string, cwd?: string): Promise<AcpCapabilitySnapshot> {
    return this.driver.probeAgent(id, cwd);
  }

  getSessionSnapshot(sessionId: string): AcpSessionSnapshot {
    return this.driver.getSessionSnapshot(sessionId);
  }

  setSessionConfigOption(
    sessionId: string,
    configId: string,
    value: string,
  ): Promise<AcpSessionSnapshot> {
    return this.driver.setSessionConfigOption(sessionId, configId, value);
  }

  answerPermission(
    sessionId: string,
    requestId: string,
    outcome: AcpPermissionOutcome,
  ): Promise<void> {
    return this.driver.answerPermission(sessionId, requestId, outcome);
  }

  subscribeSession(
    sessionId: string,
    listener: (snapshot: AcpSessionSnapshot) => void,
  ): () => void {
    return this.driver.subscribeSession(sessionId, listener);
  }

  private mountPreset(entry: RegisteredEntry, registry: AgentPresetRegistryLike): void {
    if (entry.presetDispose !== undefined) return;
    const { spec } = entry.registration;
    entry.presetDispose = registry
      .register({
        id: presetIdForAcpAgent(spec.id),
        name: `${spec.name} (ACP)`,
        description:
          spec.description ??
          `External coding agent "${spec.name}" driven directly over Agent Client Protocol (ACP).`,
        order: spec.order ?? 50,
        plugins: [],
      })
      .catch((error) => {
        this.ctx.logger.warn(
          `dsh-acp: failed to register preset for "${spec.id}": ${error instanceof Error ? error.message : String(error)}`,
        );
        return async () => undefined;
      });
  }
}

export const name = ACP_PLUGIN_NAME;
export default AcpRuntimeService;
