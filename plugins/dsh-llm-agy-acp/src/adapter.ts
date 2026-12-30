/**
 * Deep external module exposing Antigravity ACP as a DeepSeek Harness
 * `LlmAdapter` with minimal lifecycle controls (`warmup`, `notify`, `dispose`).
 *
 * Owns the shared `agy acp --process-per-session` process, loopback HTTP MCP
 * bridge, dynamic model catalog, and pooled `Conversation` state machines.
 */

import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { LlmAdapter, LlmError, resolveRetryPolicy } from "@deepseek-ai/dsh-llm";
import type {
  ContentBlock,
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  ReasoningEffortId,
  ResolvedRetryPolicy,
  StreamChunk,
} from "@deepseek-ai/dsh-llm";
import type { Session } from "@deepseek-ai/dsh-session";
import { AcpClient, type AcpAvailableModel, type AcpConfigOption } from "./acp-client.ts";
import { EFFORT_NAMES, ModelCatalog, nearestEffort } from "./catalog.ts";
import { Config, current, DEFAULT_CONTEXT_WINDOW, type Effort } from "./config.ts";
import { Conversation, type ConversationHost } from "./conversation.ts";
import { McpBridge } from "./mcp-bridge.ts";
import type { ImageResolver, ResolvedImage } from "./prompt-codec.ts";
import { createNodeSpawner, type AcpSpawner } from "./spawner.ts";
import { appendAgySessionEvent, type AgySessionEvent } from "./step-events.ts";

export {
  createNodeSpawner,
  createSubprocessSpawner,
  type AcpChild,
  type AcpSpawner,
} from "./spawner.ts";
export type { AgySessionEvent } from "./step-events.ts";

export type ImageBlock = Extract<ContentBlock, { type: "image" }>;

/**
 * Image attachment seam:
 * - A plain resolver function automatically advertises image modality.
 * - `{ available, read }` supports hosts where attachment storage attaches dynamically.
 */
export type ImageSource =
  | ImageResolver
  | {
      readonly available: () => boolean;
      readonly read: ImageResolver;
    };

/**
 * DSH session host seam:
 * - Pass `(sessionId) => Session | undefined` in Cordis to automatically detect
 *   subagents from `session.header` and persist durable step/todo records.
 * - Pass `{ onEvent?, isSubagent? }` in headless/test callers.
 */
export type SessionHost =
  | ((sessionId: string) => Session | undefined)
  | {
      readonly onEvent?: ((sessionId: string, event: AgySessionEvent) => void) | undefined;
      readonly isSubagent?: ((sessionId: string) => boolean) | undefined;
    };

/** External DSH lifecycle signals routed to the adapter pool. */
export type AgyLifecycleEvent =
  | { readonly kind: "turn-end"; readonly sessionId: string; readonly reason?: string }
  | {
      readonly kind: "session-close";
      readonly sessionIds: readonly string[];
      readonly reason?: string;
    };

export interface AgyLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface AgyAcpAdapterOptions {
  readonly config?: Partial<Config> | undefined;
  readonly spawn?: AcpSpawner | undefined;
  readonly images?: ImageSource | undefined;
  readonly sessions?: SessionHost | undefined;
  readonly onModelsChanged?: (() => void) | undefined;
  readonly log?: AgyLogger | undefined;
  readonly clientVersion?: string | undefined;
  /** Grace window (ms) after `session/cancel` before force-closing an unresponsive worker. */
  readonly cancelGraceMs?: number | undefined;
}

const HANDSHAKE_TIMEOUT_MS = 30_000;
const SESSION_TIMEOUT_MS = 30_000;
const DEFAULT_CANCEL_GRACE_MS = 3_000;

const AGY_RETRY_POLICY: ResolvedRetryPolicy = resolveRetryPolicy(
  {
    mode: "normal",
    maxRetries: 3,
    retryableCodes: ["EMPTY_RESPONSE", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT"],
    backoff: {
      initialDelayMs: 1_500,
      maxDelayMs: 12_000,
      jitterRatio: 0.15,
    },
  },
  "llm-agy-acp.retryPolicy",
);

const NOOP_LOGGER: AgyLogger = {
  info: () => undefined,
  warn: () => undefined,
};

interface NormalizedImages {
  readonly available: () => boolean;
  readonly read: ImageResolver | undefined;
}

interface NormalizedSessions {
  readonly isSubagent: (sessionId: string) => boolean;
  readonly hasSink: (sessionId: string) => boolean;
  readonly emit: (sessionId: string, event: AgySessionEvent) => void;
}

function normalizeImages(source: ImageSource | undefined): NormalizedImages {
  if (source === undefined) {
    return { available: () => false, read: undefined };
  }
  if (typeof source === "function") {
    return { available: () => true, read: source };
  }
  return { available: source.available, read: source.read };
}

function normalizeSessions(host: SessionHost | undefined, log: AgyLogger): NormalizedSessions {
  if (host === undefined) {
    return {
      isSubagent: () => false,
      hasSink: () => false,
      emit: () => undefined,
    };
  }
  if (typeof host === "function") {
    return {
      isSubagent: (sessionId) => {
        const header = (
          host(sessionId) as { header?: { origin?: string; parentSession?: string } } | undefined
        )?.header;
        return header?.origin === "subagent" || header?.parentSession !== undefined;
      },
      hasSink: (sessionId) => host(sessionId) !== undefined,
      emit: (sessionId, event) => {
        const session = host(sessionId);
        if (session === undefined) return;
        try {
          appendAgySessionEvent(session, event);
        } catch (error: unknown) {
          log.warn(
            `agy-acp: failed to append ${event.type} event: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      },
    };
  }
  const onEvent = host.onEvent;
  const isSubagent = host.isSubagent;
  return {
    isSubagent: (sessionId) => isSubagent?.(sessionId) ?? false,
    hasSink: () => onEvent !== undefined,
    emit: (sessionId, event) => {
      onEvent?.(sessionId, event);
    },
  };
}

export class AgyAcpAdapter extends LlmAdapter implements AsyncDisposable {
  private readonly config: Config;
  private readonly spawnAcp: AcpSpawner;
  private readonly images: NormalizedImages;
  private readonly sessions: NormalizedSessions;
  private readonly log: AgyLogger;
  private readonly onModelsChanged: (() => void) | undefined;
  private readonly clientVersion: string;
  private readonly cancelGraceMsValue: number;

  private readonly catalog = new ModelCatalog();
  private readonly conversations = new Map<string, Conversation>();
  private readonly conversationHost: ConversationHost;
  private readonly reaper: ReturnType<typeof setInterval>;

  private client: AcpClient | undefined;
  private initializingClient: AcpClient | undefined;
  private startingClient: Promise<AcpClient> | undefined;
  private bridge: McpBridge | undefined;
  private warmingCatalog: Promise<void> | undefined;
  private warmupTask: Promise<void> | undefined;
  private disposed = false;

  constructor(options: AgyAcpAdapterOptions = {}) {
    super();
    const defaults = (Config as unknown as (input: Record<string, unknown>) => Config)({});
    this.config = options.config !== undefined ? { ...defaults, ...options.config } : defaults;
    this.spawnAcp = options.spawn ?? createNodeSpawner();
    this.log = options.log ?? NOOP_LOGGER;
    this.images = normalizeImages(options.images);
    this.sessions = normalizeSessions(options.sessions, this.log);
    this.onModelsChanged = options.onModelsChanged;
    this.clientVersion = options.clientVersion ?? "0.1.0";
    this.cancelGraceMsValue = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;

    this.conversationHost = {
      catalog: this.catalog,
      ensureClient: () => this.ensureClient(),
      mountMcpTenant: (serverName, handler) => this.ensureBridge().mountTenant(serverName, handler),
      evictIfOverCapacity: (keepKey) => this.evictIfOverCapacity(keepKey),
      onConfigOptions: (opts, available) => this.observeCatalog(opts, available),
      defaultCwd: () => homedir(),
      defaultEffort: () => this.defaultEffort(),
      parkSettleMs: () => this.config.parkSettleMs,
      mcpParkTimeoutMs: () => this.config.mcpParkTimeoutMs,
      cancelGraceMs: () => this.cancelGraceMsValue,
      mirrorNativeTools: () => current(this.config.mirrorNativeTools),
      traceNativeTools: () => current(this.config.traceNativeTools),
      canAcceptImages: () => this.canAcceptImages(),
      readImage: this.images.read,
      emitSessionEvent: (sessionId, event) => {
        this.sessions.emit(sessionId, event);
        return true;
      },
      hasSessionEventSink: (sessionId) => this.sessions.hasSink(sessionId),
      logInfo: (message) => this.log.info(message),
      logWarn: (message) => this.log.warn(message),
    };

    this.reaper = setInterval(() => {
      void this.reapIdleSessions();
    }, 30_000);
    this.reaper.unref?.();
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: current(this.config.displayName) || "Antigravity" };
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return AGY_RETRY_POLICY;
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    await this.ensureCatalog();
    const modalities = this.canAcceptImages() ? (["text", "image"] as const) : (["text"] as const);
    return this.catalog.list().map((model) => ({
      provider,
      id: model.id,
      name: model.name,
      description: "Local Antigravity CLI via ACP",
      inputModalities: modalities,
    }));
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    await this.ensureCatalog();
    const entry = this.catalog.find(model);
    const efforts = this.catalog.effortsFor(model);
    const defaultEffort =
      efforts.length > 0 ? nearestEffort(this.defaultEffort(), efforts) : undefined;
    const modalities = this.canAcceptImages() ? (["text", "image"] as const) : (["text"] as const);

    return {
      provider,
      id: model,
      name: entry?.name ?? model,
      inputModalities: modalities,
      context: { contextWindow: this.contextWindow() },
      ...(efforts.length > 0
        ? {
            reasoning: {
              efforts: efforts.map((id) => ({
                id: id as ReasoningEffortId,
                name: EFFORT_NAMES[id],
              })),
              ...(defaultEffort !== undefined
                ? { defaultEffort: defaultEffort as ReasoningEffortId }
                : {}),
            },
          }
        : {}),
      systemPromptUpdate: "in-history",
      toolUpdate: "in-history",
    };
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return {
      [Symbol.asyncIterator]: () => this.runStream(options),
    };
  }

  private async *runStream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    this.assertActive();
    const conv = this.getOrCreateConversation(options);
    yield* conv.runStep(options);
  }

  private assertActive(): void {
    if (this.disposed) {
      throw new LlmError("Antigravity ACP provider is disposed", "TRANSPORT");
    }
  }

  /**
   * Idempotent, non-throwing catalog probe. Safe to fire-and-forget at plugin
   * startup; `dispose()` awaits any in-flight warmup before returning.
   */
  warmup(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.warmupTask ??= this.ensureCatalog()
      .catch((error: unknown) => {
        if (!this.disposed) {
          this.log.warn(
            `agy-acp: warmup failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      })
      .finally(() => {
        this.warmupTask = undefined;
      });
    return this.warmupTask;
  }

  /** Respond to external DSH turn/session lifecycle notifications. */
  async notify(event: AgyLifecycleEvent): Promise<void> {
    if (this.disposed) return;
    if (event.kind === "turn-end") {
      this.conversations.get(event.sessionId)?.cancelTurn(event.reason ?? "Session turn ended");
      return;
    }
    const reason = event.reason ?? "Session stopped";
    const matches: Conversation[] = [];
    for (const sessionId of event.sessionIds) {
      const prefix = `${sessionId}:`;
      for (const [key, conv] of this.conversations) {
        if (key === sessionId || key.startsWith(prefix)) matches.push(conv);
      }
    }
    await Promise.all(
      matches.map(async (conv) => {
        await conv.close(reason);
        if (!conv.busy) this.conversations.delete(conv.key);
      }),
    );
  }

  /** Idempotently stop timers, active turns, ACP process, MCP bridge, and any in-flight warmup. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.reaper);

    const closing = [...this.conversations.values()].map((conv) => conv.close("Provider disposed"));
    this.conversations.clear();

    const client = this.initializingClient ?? this.client;
    this.client = undefined;
    const bridge = this.bridge;
    this.bridge = undefined;

    await Promise.allSettled([...closing, client?.stop(), bridge?.close(), this.startingClient]);
    if (this.warmupTask !== undefined) {
      await this.warmupTask;
    }
  }

  [Symbol.asyncDispose](): Promise<void> {
    return this.dispose();
  }

  private defaultEffort(): Effort {
    return current(this.config.defaultEffort);
  }

  private contextWindow(): number {
    const configured = current(this.config.contextWindow);
    return configured > 0 ? configured : DEFAULT_CONTEXT_WINDOW;
  }

  private canAcceptImages(): boolean {
    if (!this.images.available()) return false;
    return this.client === undefined || this.client.supportsImageInput;
  }

  private ensureCatalog(): Promise<void> {
    if (this.catalog.observed) return Promise.resolve();
    this.warmingCatalog ??= this.discoverCatalog().finally(() => {
      this.warmingCatalog = undefined;
    });
    return this.warmingCatalog;
  }

  private async discoverCatalog(): Promise<void> {
    const client = await this.ensureClient();
    const session = await client.openSession(
      { cwd: homedir() },
      { onUpdate: () => undefined },
      SESSION_TIMEOUT_MS,
    );
    this.observeCatalog(session.configOptions, session.availableModels);
    await session.close();
  }

  private observeCatalog(
    options: readonly AcpConfigOption[] | undefined,
    available?: readonly AcpAvailableModel[] | undefined,
  ): void {
    if (this.catalog.observe(options, available)) {
      this.onModelsChanged?.();
    }
  }

  private ensureClient(): Promise<AcpClient> {
    this.assertActive();
    if (this.client?.alive === true) return Promise.resolve(this.client);
    this.startingClient ??= this.startClient().finally(() => {
      this.startingClient = undefined;
    });
    return this.startingClient;
  }

  private async startClient(): Promise<AcpClient> {
    const argv = [
      this.config.command || "agy",
      "acp",
      "--process-per-session",
      ...this.config.extraArgs,
    ];
    const contextWindow = current(this.config.contextWindow);
    const env: NodeJS.ProcessEnv =
      contextWindow > 0 ? { AGY_CLI_AUTO_COMPACT_OVERRIDE: String(contextWindow) } : {};

    const client = new AcpClient({
      argv,
      cwd: homedir(),
      env,
      spawn: this.spawnAcp,
      clientName: "dsh-llm-agy-acp",
      clientVersion: this.clientVersion,
      log: (message) => this.log.warn(message),
    });

    client.onExit(() => {
      if (this.client === client) this.client = undefined;
    });

    this.initializingClient = client;
    try {
      await client.start(HANDSHAKE_TIMEOUT_MS);
      this.assertActive();
    } catch (error) {
      if (!this.disposed) await client.stop(1_000);
      throw error;
    } finally {
      this.initializingClient = undefined;
    }
    this.client = client;
    return client;
  }

  private ensureBridge(): McpBridge {
    this.assertActive();
    this.bridge ??= new McpBridge({
      keepAliveMs: this.config.keepAliveMs,
      log: (message) => this.log.warn(message),
    });
    return this.bridge;
  }

  private getOrCreateConversation(options: GenerateOptions): Conversation {
    const sessionId = options.sessionId ?? `ephemeral:${randomBytes(6).toString("hex")}`;
    const purpose = options.purpose;
    const key = purpose !== undefined ? `${sessionId}:${purpose}` : sessionId;
    let conv = this.conversations.get(key);
    if (conv !== undefined) return conv;

    const isSubagent =
      options.sessionId !== undefined && this.sessions.isSubagent(options.sessionId);
    conv = new Conversation(key, purpose !== undefined || isSubagent, this.conversationHost);
    this.conversations.set(key, conv);
    return conv;
  }

  private async evictIfOverCapacity(keepKey: string): Promise<void> {
    const cap = this.config.maxLiveSessions;
    const all = [...this.conversations.values()];
    const activeCount = all.filter((c) => c.hasLiveSession).length;
    if (activeCount < cap) return;

    const evictable = all.filter((c) => c.hasLiveSession && c.canReapOrEvict && c.key !== keepKey);
    if (evictable.length === 0) return;
    evictable.sort((a, b) => a.lastUsed - b.lastUsed);
    await evictable[0]!.close("LRU eviction");
  }

  private async reapIdleSessions(): Promise<void> {
    const now = Date.now();
    for (const [key, conv] of this.conversations) {
      if (!conv.canReapOrEvict) continue;
      const ttl = conv.isAuxiliary
        ? this.config.auxiliarySessionTtlMs
        : this.config.idleSessionTtlMs;
      if (now - conv.lastUsed < ttl) continue;
      await conv.close("Idle session timeout");
      if (!conv.busy) this.conversations.delete(key);
    }
  }
}

export function createAgyAcpAdapter(options?: AgyAcpAdapterOptions): AgyAcpAdapter {
  return new AgyAcpAdapter(options);
}

export type { ResolvedImage };
