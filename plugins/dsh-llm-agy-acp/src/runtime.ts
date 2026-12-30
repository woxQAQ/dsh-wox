/**
 * Core runtime owning the long-lived `agy acp --process-per-session` process,
 * loopback HTTP MCP bridge, live model catalog, and per-conversation ACP
 * sessions.
 */

import { randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { LlmError } from "@deepseek-ai/dsh-llm";
import type { GenerateOptions, RequestMessage, StreamChunk } from "@deepseek-ai/dsh-llm";
import {
  AcpClient,
  type AcpConfigOption,
  type AcpPermissionOutcome,
  type AcpPermissionRequest,
  type AcpSpawner,
} from "./acp-client.ts";
import { ModelCatalog, nearestEffort } from "./catalog.ts";
import {
  asEffort,
  current,
  DEFAULT_CONTEXT_WINDOW,
  EFFORTS,
  type Config,
  type Effort,
} from "./config.ts";
import { JsonRpcClosedError, JsonRpcRemoteError } from "./jsonrpc.ts";
import {
  McpBridge,
  type BridgeCallRequest,
  type BridgeTool,
  type BridgeToolResult,
} from "./mcp-bridge.ts";
import type { AgySessionEventType, SessionEventAppender } from "./step-events.ts";
import {
  buildPromptBlocks,
  CALL_TOOL,
  CALL_TOOL_NAME,
  consumeToolDelta,
  digest,
  evaluatePermission,
  MCP_SERVER_NAME,
  prepareRequest,
  recordReportedToolCall,
  type ImageResolver,
  type NativeSandboxMode,
  type ReportedToolCall,
} from "./protocol.ts";
import { AcpTurn, type ParkedCall } from "./turn.ts";

export interface AgyRuntimeOptions {
  config: Config;
  spawnAcp: AcpSpawner;
  readImage?: ImageResolver | undefined;
  canReadImages?: () => boolean;
  log: {
    info(message: string): void;
    warn(message: string): void;
  };
  onModelsChanged?: () => void;
  isSubagentSession?: (sessionId: string) => boolean;
  appendSessionEvent?: SessionEventAppender | undefined;
  clientVersion?: string;
  /** Grace window (ms) after `session/cancel` before force-closing an unresponsive ACP session. */
  cancelGraceMs?: number;
}

interface InFlightPrompt {
  readonly sessionId: string;
  readonly promise: Promise<void>;
}

interface ConversationSession {
  readonly key: string;
  readonly isAuxiliary: boolean;
  sessionId: string | undefined;
  tenantKey: string | undefined;
  tenantSecret: string | undefined;
  cwd: string | undefined;
  sandboxMode: NativeSandboxMode | undefined;
  writableRoots: readonly string[];
  systemDigest: string | undefined;
  configOptions: AcpConfigOption[];
  advertisedTools: BridgeTool[];
  advertisedToolNames: Set<string>;
  /** Exact set of DSH tools directly callable on the current step (guards against PTC/unknown calls). */
  activeToolNames: Set<string>;
  /** Whether `dsh_call_tool` is advertised on this session's MCP endpoint. */
  exposeCallTool: boolean;
  knownTools: Map<string, string>;
  reportedToolCalls: Map<string, ReportedToolCall>;
  knownMessageIds: string[] | undefined;
  /** Tool call ids whose results `agy` has actually received (via MCP SSE or deferred handoff). */
  deliveredToolIds: Set<string>;
  /** Tool calls handed to DSH whose parked MCP wait detached before DSH returned their results. */
  deferredToolCalls: Map<string, string>;
  model: string | undefined;
  effort: Effort | undefined;
  turn: AcpTurn | undefined;
  inFlightPrompt: InFlightPrompt | undefined;
  cancelTimer: ReturnType<typeof setTimeout> | undefined;
  queue: Promise<void>;
  busy: boolean;
  lastUsed: number;
}

const HANDSHAKE_TIMEOUT_MS = 30_000;
const SESSION_TIMEOUT_MS = 30_000;
const DEFAULT_CANCEL_GRACE_MS = 3_000;

export class AgyRuntime {
  readonly catalog = new ModelCatalog();
  private client: AcpClient | undefined;
  private startingClient: Promise<AcpClient> | undefined;
  private bridge: McpBridge | undefined;
  private warmingCatalog: Promise<void> | undefined;
  private readonly conversations = new Map<string, ConversationSession>();
  private readonly tenants = new Map<string, ConversationSession>();
  private readonly reaper: ReturnType<typeof setInterval>;
  private disposed = false;

  constructor(private readonly options: AgyRuntimeOptions) {
    this.reaper = setInterval(() => {
      void this.reapIdleSessions();
    }, 30_000);
    this.reaper.unref?.();
  }

  displayName(): string {
    return current(this.options.config.displayName) || "Antigravity";
  }

  defaultEffort(): Effort {
    return current(this.options.config.defaultEffort);
  }

  contextWindow(): number {
    const configured = current(this.options.config.contextWindow);
    return configured > 0 ? configured : DEFAULT_CONTEXT_WINDOW;
  }

  canAcceptImages(): boolean {
    const hostCapable = this.options.canReadImages?.() ?? false;
    if (!hostCapable) return false;
    return this.client === undefined || this.client.supportsImageInput;
  }

  async warmup(): Promise<void> {
    if (this.disposed) return;
    await this.ensureCatalog();
  }

  async ensureCatalog(): Promise<void> {
    if (this.catalog.observed) return;
    this.warmingCatalog ??= this.discoverCatalog().finally(() => {
      this.warmingCatalog = undefined;
    });
    return this.warmingCatalog;
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.reaper);
    for (const conv of this.conversations.values()) {
      this.clearCancelTimer(conv);
      conv.turn?.cancel(new LlmError("Provider disposed", "ABORTED"));
      conv.turn = undefined;
      this.detachTenant(conv);
    }
    this.conversations.clear();
    this.tenants.clear();
    const client = this.client;
    this.client = undefined;
    const bridge = this.bridge;
    this.bridge = undefined;
    await Promise.all([client?.stop(), bridge?.close()]);
  }

  /**
   * Cancel any live or parked ACP turn owned by a DSH main session (e.g. when
   * DSH closes a turn after a tool error/conclusion or user stop). Auxiliary
   * sessions such as `session-title` are left untouched.
   */
  cancelSessionTurn(sessionId: string, reason = "Session turn ended"): void {
    const conv = this.conversations.get(sessionId);
    if (conv === undefined) return;
    conv.deferredToolCalls.clear();
    if (conv.turn === undefined || conv.turn.finished) return;
    conv.turn.cancel(new LlmError(reason, "ABORTED"));
  }

  /**
   * Cancel any active ACP turns belonging to `sessionId` (including auxiliary
   * sessions) and optionally close their backing ACP sessions immediately.
   */
  async stopSession(
    sessionId: string,
    options: { close?: boolean; reason?: string } = {},
  ): Promise<void> {
    const reason = options.reason ?? "Session stopped";
    const prefix = `${sessionId}:`;
    const matches: ConversationSession[] = [];
    for (const [key, conv] of this.conversations) {
      if (key === sessionId || key.startsWith(prefix)) matches.push(conv);
    }
    for (const conv of matches) {
      conv.deferredToolCalls.clear();
      if (conv.turn !== undefined && !conv.turn.finished) {
        conv.turn.cancel(new LlmError(reason, "ABORTED"));
      }
    }
    if (options.close === true) {
      await Promise.all(
        matches.map(async (conv) => {
          await this.resetConversationSession(conv);
          if (!conv.busy) this.conversations.delete(conv.key);
        }),
      );
    }
  }

  renderStepsEnabled(): boolean {
    return current(this.options.config.mirrorNativeTools);
  }

  stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    const runtime = this;
    return {
      async *[Symbol.asyncIterator]() {
        yield* runtime.runStream(options);
      },
    };
  }

  private async *runStream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    if (this.disposed) {
      throw new LlmError("Antigravity ACP provider is disposed", "TRANSPORT");
    }
    if (isAborted(options.signal)) {
      yield abortedFinishChunk();
      return;
    }
    const conv = this.getOrCreateConversation(options);
    // Serialize calls belonging to the same conversation while allowing other
    // sessions (subagents, titles, compaction) to run concurrently.
    const previous = conv.queue;
    let releaseQueue!: () => void;
    conv.queue = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });
    const ready = await waitForPromiseOrAbort(previous, options.signal);
    if (!ready || isAborted(options.signal)) {
      void previous.finally(releaseQueue);
      yield abortedFinishChunk();
      return;
    }
    conv.busy = true;
    conv.lastUsed = Date.now();

    try {
      yield* this.executeTurnStep(conv, options);
    } finally {
      conv.busy = false;
      conv.lastUsed = Date.now();
      releaseQueue();
    }
  }

  private async *executeTurnStep(
    conv: ConversationSession,
    options: GenerateOptions,
  ): AsyncGenerator<StreamChunk> {
    const prepared = prepareRequest(options);
    conv.activeToolNames = new Set(prepared.activeToolNames);

    // Case 1: Resume a live ACP turn parked awaiting DSH MCP or mirror tool results.
    if (conv.turn !== undefined && !conv.turn.finished && conv.turn.hasPendingDshResults()) {
      const liveTurn = conv.turn;
      if (isAborted(options.signal)) {
        liveTurn.cancel(new LlmError("Request aborted", "ABORTED"));
        yield abortedFinishChunk();
        return;
      }
      const deliveredIds = await liveTurn.deliverToolResults(
        prepared.messages,
        this.options.readImage,
      );
      if (isAborted(options.signal)) {
        liveTurn.cancel(new LlmError("Request aborted", "ABORTED"));
        if (conv.turn === liveTurn) conv.turn = undefined;
        yield abortedFinishChunk();
        return;
      }
      if (liveTurn.detachedForDeferred) {
        // The parked MCP turn detached (disconnect/pre-timeout) while we were
        // resolving results; fall through to Case 2 so the results are delivered
        // out-of-band without losing them or replaying stale timeout text.
        if (conv.turn === liveTurn) conv.turn = undefined;
      } else if (liveTurn.abandoned) {
        if (conv.turn === liveTurn) conv.turn = undefined;
        yield abortedFinishChunk();
        return;
      } else if (deliveredIds.length > 0) {
        for (const id of deliveredIds) conv.deliveredToolIds.add(id);
        this.recordKnownMessageIds(conv, prepared.messages);
        try {
          yield* liveTurn.pumpStep({
            signal: options.signal,
            parkSettleMs: this.options.config.parkSettleMs,
          });
        } finally {
          if (liveTurn.finished) {
            if (conv.turn === liveTurn) conv.turn = undefined;
          }
        }
        return;
      } else {
        // Incoming messages did not answer our parked calls (e.g. session rewound);
        // cancel the live turn and rebuild cleanly.
        liveTurn.cancel(new LlmError("Superseded by new request", "ABORTED"));
        if (conv.turn === liveTurn) conv.turn = undefined;
        await this.resetConversationSession(conv);
      }
    }

    if (isAborted(options.signal)) {
      yield abortedFinishChunk();
      return;
    }

    // If a prior turn was cancelled, give `agy` a brief window to finish
    // settling its in-flight `session/prompt` before reusing the session; if it
    // remains wedged, close and replace the session cleanly.
    await this.waitForInFlightPrompt(conv, options.signal);
    if (isAborted(options.signal)) {
      yield abortedFinishChunk();
      return;
    }

    // Case 2: Start a fresh prompt turn on either the existing session or a new session.
    const client = await this.ensureClient();
    if (isAborted(options.signal)) {
      yield abortedFinishChunk();
      return;
    }
    const desiredCwd = prepared.sessionContext.cwd ?? homedir();
    conv.sandboxMode = prepared.sessionContext.sandboxMode;
    conv.writableRoots = computeWritableRoots(prepared.sessionContext, desiredCwd);

    const plan = planPrompt(
      conv,
      prepared.systemDigest,
      desiredCwd,
      prepared.messages,
      options.provider,
    );
    let toolDelta = "";

    try {
      if (plan.rebuild || conv.sessionId === undefined) {
        await this.openConversationSession(conv, client, {
          cwd: desiredCwd,
          systemAppend: prepared.systemAppend,
          systemDigest: prepared.systemDigest,
          tools: prepared.supplementalTools,
          exposeCallTool: prepared.hasDeferredTools,
          signal: options.signal,
        });
      } else {
        toolDelta = consumeToolDelta(
          conv.advertisedToolNames,
          conv.knownTools,
          prepared.supplementalTools,
        );
      }

      const sessionId = conv.sessionId!;
      const requestedEffort = asEffort(options.reasoningEffort) ?? this.defaultEffort();
      await this.applyModelAndEffort(
        conv,
        client,
        sessionId,
        options.model,
        requestedEffort,
        options.signal,
      );
    } catch (error) {
      if (isAborted(options.signal)) {
        yield abortedFinishChunk();
        return;
      }
      throw error;
    }

    const sessionId = conv.sessionId!;
    const blocks = await buildPromptBlocks({
      history: plan.history,
      messages: plan.input,
      deferredToolNames: conv.deferredToolCalls,
      toolDelta,
      imageResolver: this.options.readImage,
      allowImages: this.canAcceptImages(),
    });

    if (isAborted(options.signal)) {
      yield abortedFinishChunk();
      return;
    }

    const appender = this.options.appendSessionEvent;
    const dshSessionId = options.sessionId;
    const emitSessionEvent =
      !conv.isAuxiliary &&
      dshSessionId !== undefined &&
      appender !== undefined &&
      this.renderStepsEnabled()
        ? (type: AgySessionEventType, data: Record<string, unknown>) =>
            appender(dshSessionId, type, data)
        : undefined;

    let turn!: AcpTurn;
    turn = new AcpTurn({
      turnTag: randomBytes(4).toString("hex"),
      sessionCwd: desiredCwd,
      emitSessionEvent,
      traceNativeTools: current(this.options.config.traceNativeTools),
      mcpParkTimeoutMs: this.options.config.mcpParkTimeoutMs,
      onCancel: () => this.onTurnCancelled(conv, turn, sessionId),
      onParkedDetach: (pending, reason, detachOpts) =>
        this.onTurnParkedDetached(conv, turn, sessionId, pending, reason, detachOpts),
    });
    conv.turn = turn;
    for (const msg of plan.input) {
      if (msg.role === "tool") conv.deliveredToolIds.add(msg.toolCallId);
    }
    conv.deferredToolCalls.clear();
    this.recordKnownMessageIds(conv, prepared.messages);

    let inFlight!: InFlightPrompt;
    const promptPromise = client.prompt(sessionId, blocks).then(
      (result) => {
        if (conv.inFlightPrompt === inFlight) {
          conv.inFlightPrompt = undefined;
          this.clearCancelTimer(conv);
        }
        turn.pushDone(result);
      },
      (error: unknown) => {
        if (conv.inFlightPrompt === inFlight) {
          conv.inFlightPrompt = undefined;
          this.clearCancelTimer(conv);
        }
        turn.pushError(mapAcpError(error));
      },
    );
    inFlight = { sessionId, promise: promptPromise };
    conv.inFlightPrompt = inFlight;

    try {
      yield* turn.pumpStep({
        signal: options.signal,
        parkSettleMs: this.options.config.parkSettleMs,
      });
    } catch (error) {
      if (conv.turn === turn) conv.turn = undefined;
      if (error instanceof JsonRpcClosedError || !client.alive) {
        conv.sessionId = undefined;
      }
      throw mapAcpError(error);
    } finally {
      if (turn.finished) {
        if (conv.turn === turn) conv.turn = undefined;
      }
    }
  }

  private async ensureClient(): Promise<AcpClient> {
    if (this.client?.alive === true) return this.client;
    this.startingClient ??= this.startClient().finally(() => {
      this.startingClient = undefined;
    });
    return this.startingClient;
  }

  private async startClient(): Promise<AcpClient> {
    const argv = [
      this.options.config.command || "agy",
      "acp",
      "--process-per-session",
      ...this.options.config.extraArgs,
    ];
    const contextWindow = current(this.options.config.contextWindow);
    const env: NodeJS.ProcessEnv = (contextWindow > 0 ? { AGY_CLI_AUTO_COMPACT_OVERRIDE: String(contextWindow) } : {});

    const client = new AcpClient({
      argv,
      cwd: homedir(),
      env,
      spawn: this.options.spawnAcp,
      clientName: "dsh-llm-agy-acp",
      clientVersion: this.options.clientVersion ?? "0.1.0",
      log: (message) => this.options.log.warn(message),
    });

    client.onExit((error) => {
      if (this.client === client) this.client = undefined;
      for (const conv of this.conversations.values()) {
        conv.sessionId = undefined;
        conv.turn?.pushError(mapAcpError(error));
      }
    });

    try {
      await client.start(HANDSHAKE_TIMEOUT_MS);
    } catch (error) {
      await client.stop(1_000);
      throw mapAcpError(error);
    }
    this.client = client;
    return client;
  }

  private async ensureBridge(): Promise<McpBridge> {
    if (this.bridge !== undefined) return this.bridge;
    const bridge = new McpBridge(
      {
        authorize: (tenantKey, bearerToken) => {
          const conv = this.tenants.get(tenantKey);
          return (
            conv !== undefined && bearerToken !== undefined && conv.tenantSecret === bearerToken
          );
        },
        listTools: (tenantKey) => {
          const conv = this.tenants.get(tenantKey);
          if (conv === undefined) return [];
          return conv.exposeCallTool
            ? [...conv.advertisedTools, CALL_TOOL]
            : [...conv.advertisedTools];
        },
        callTool: (request) => this.handleBridgeToolCall(request),
      },
      {
        keepAliveMs: this.options.config.keepAliveMs,
        log: (message) => this.options.log.warn(message),
      },
    );
    await bridge.start();
    this.bridge = bridge;
    return bridge;
  }

  private async handleBridgeToolCall(request: BridgeCallRequest): Promise<BridgeToolResult> {
    const conv = this.tenants.get(request.tenantKey);
    if (conv === undefined || conv.turn === undefined || conv.turn.finished) {
      return {
        content: [{ type: "text", text: "No active DeepSeek Harness turn for this tool call." }],
        isError: true,
      };
    }

    let toolName = request.name;
    let toolArgs = request.arguments;
    if (toolName === CALL_TOOL_NAME) {
      const target = typeof toolArgs.name === "string" ? toolArgs.name : "";
      if (target.length === 0) {
        return {
          content: [{ type: "text", text: 'dsh_call_tool requires a non-empty "name" string.' }],
          isError: true,
        };
      }
      toolName = target;
      const inner = toolArgs.arguments;
      toolArgs =
        inner !== null && typeof inner === "object" && !Array.isArray(inner)
          ? (inner as Record<string, unknown>)
          : {};
    }

    // Never park an unadvertised or PTC-hidden tool into DSH (which would surface
    // as a red UNKNOWN_TOOL card); answer directly on MCP with the callable list.
    if (!conv.activeToolNames.has(toolName)) {
      const callable = [...conv.activeToolNames];
      const hint =
        callable.length > 0
          ? `Directly callable harness tools: ${callable.join(", ")}.`
          : "No direct harness tools are currently active on this turn.";
      return {
        content: [{ type: "text", text: `Tool "${toolName}" is not directly callable. ${hint}` }],
        isError: true,
      };
    }

    const turn = conv.turn;
    const parked = turn.park(toolName, toolArgs);
    if (request.signal.aborted) {
      turn.markCallDisconnected(parked);
      return { content: [{ type: "text", text: "Tool call aborted by agent." }], isError: true };
    }
    return await new Promise<BridgeToolResult>((resolve, reject) => {
      const onAbort = (): void => {
        turn.markCallDisconnected(parked);
        resolve({
          content: [{ type: "text", text: "Tool call disconnected before result arrived." }],
          isError: true,
        });
      };
      request.signal.addEventListener("abort", onAbort, { once: true });
      parked.result.promise.then(
        (res) => {
          request.signal.removeEventListener("abort", onAbort);
          resolve(res);
        },
        (err: Error) => {
          request.signal.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }

  private async discoverCatalog(): Promise<void> {
    const client = await this.ensureClient();
    const session = await client.newSession(
      { cwd: homedir(), mcpServers: [] },
      { onUpdate: () => undefined },
      SESSION_TIMEOUT_MS,
    );
    const changed = this.catalog.observe(session.configOptions, session.models?.availableModels);
    await client.closeSession(session.sessionId);
    if (changed) this.options.onModelsChanged?.();
  }

  private async openConversationSession(
    conv: ConversationSession,
    client: AcpClient,
    spec: {
      cwd: string;
      systemAppend: string;
      systemDigest: string;
      tools: BridgeTool[];
      exposeCallTool: boolean;
      signal?: AbortSignal | undefined;
    },
  ): Promise<void> {
    await this.resetConversationSession(conv);
    await this.evictIfOverCapacity(conv.key);

    conv.advertisedTools = spec.tools;
    conv.advertisedToolNames = new Set(spec.tools.map((t) => t.name));
    conv.exposeCallTool = spec.exposeCallTool;
    conv.knownTools = new Map(spec.tools.map((t) => [t.name, digest(t)]));
    conv.reportedToolCalls.clear();
    conv.deliveredToolIds.clear();
    conv.deferredToolCalls.clear();
    conv.knownMessageIds = undefined;
    conv.cwd = spec.cwd;
    conv.systemDigest = spec.systemDigest;
    conv.model = undefined;
    conv.effort = undefined;

    const attachMcp = client.supportsHttpMcp && (spec.tools.length > 0 || spec.exposeCallTool);
    const mcpServers: Array<{
      type: "http";
      name: string;
      url: string;
      headers: Array<{ name: string; value: string }>;
    }> = [];

    if (attachMcp) {
      const bridge = await this.ensureBridge();
      const tenantKey = randomBytes(16).toString("hex");
      const tenantSecret = randomBytes(24).toString("hex");
      conv.tenantKey = tenantKey;
      conv.tenantSecret = tenantSecret;
      this.tenants.set(tenantKey, conv);
      mcpServers.push({
        type: "http",
        name: MCP_SERVER_NAME,
        url: `${bridge.url}/${tenantKey}`,
        headers: [{ name: "Authorization", value: `Bearer ${tenantSecret}` }],
      });
    }

    const params: Record<string, unknown> = {
      cwd: spec.cwd,
      mcpServers,
      ...(spec.systemAppend.length > 0 && client.supportsSystemPromptAppend
        ? { _meta: { antigravity: { systemPrompt: { append: spec.systemAppend } } } }
        : {}),
    };

    try {
      const result = await client.newSession(
        params,
        {
          onUpdate: (update) => {
            if (
              update.sessionUpdate === "config_option_update" &&
              Array.isArray(update.configOptions)
            ) {
              conv.configOptions = update.configOptions;
              if (this.catalog.observe(update.configOptions)) {
                this.options.onModelsChanged?.();
              }
            }
            if (recordReportedToolCall(conv.reportedToolCalls, update) === "conflict") {
              this.options.log.warn(
                `agy-acp: conflicting tool identity for ${String(update.toolCallId)}`,
              );
            }
            conv.turn?.onUpdate(update);
          },
          onPermission: (request) => this.handlePermission(conv, request),
        },
        SESSION_TIMEOUT_MS,
        spec.signal,
      );
      if (spec.signal?.aborted === true || this.disposed) {
        this.detachTenant(conv);
        await client.closeSession(result.sessionId);
        throw new LlmError("Request aborted", "ABORTED");
      }
      conv.sessionId = result.sessionId;
      conv.configOptions = result.configOptions ?? [];
      if (this.catalog.observe(result.configOptions, result.models?.availableModels)) {
        this.options.onModelsChanged?.();
      }
    } catch (error) {
      this.detachTenant(conv);
      throw mapAcpError(error);
    }
  }

  private handlePermission(
    conv: ConversationSession,
    request: AcpPermissionRequest,
  ): AcpPermissionOutcome {
    return evaluatePermission(
      {
        sessionId: conv.sessionId,
        tenantKey: conv.tenantKey,
        turnLive: conv.turn !== undefined && !conv.turn.finished,
        sandboxMode: conv.sandboxMode,
        sessionCwd: conv.cwd,
        writableRoots: conv.writableRoots,
        reportedToolCalls: conv.reportedToolCalls,
        advertisedToolNames: conv.advertisedToolNames,
      },
      request,
      {
        hasHandshake: (key) => this.bridge?.hasHandshake(key) ?? false,
        warn: (msg) => this.options.log.warn(msg),
      },
    );
  }

  private async applyModelAndEffort(
    conv: ConversationSession,
    client: AcpClient,
    sessionId: string,
    model: string,
    effort: Effort,
    signal?: AbortSignal,
  ): Promise<void> {
    const modelOption = findConfigOption(conv.configOptions, "model");
    if (modelOption?.options !== undefined && !modelOption.options.some((o) => o.value === model)) {
      throw new LlmError(
        `Antigravity ACP does not offer model "${model}"; available: ${modelOption.options.map((o) => o.value).join(", ")}`,
        "UNKNOWN_MODEL",
      );
    }

    if ((modelOption?.currentValue ?? conv.model) !== model) {
      conv.configOptions = await client
        .setConfigOption(sessionId, modelOption?.id ?? "model", model, signal)
        .catch((err: unknown) => {
          throw mapAcpError(err);
        });
    }
    conv.model = model;

    const selectable = this.catalog.effortsFor(model);
    const levelOption = findConfigOption(conv.configOptions, "thought_level");
    if (selectable.length > 0 && levelOption !== undefined) {
      const offered =
        levelOption.options
          ?.map((o) => o.value)
          .filter((v): v is Effort => (EFFORTS as readonly string[]).includes(v)) ?? [];
      const targetEffort = offered.length > 0 ? nearestEffort(effort, offered) : effort;
      if ((levelOption.currentValue ?? conv.effort) !== targetEffort) {
        conv.configOptions = await client
          .setConfigOption(sessionId, levelOption.id, targetEffort, signal)
          .catch((err: unknown) => {
            throw mapAcpError(err);
          });
      }
      conv.effort = targetEffort;
    }
  }

  private getOrCreateConversation(options: GenerateOptions): ConversationSession {
    const sessionId = options.sessionId ?? `ephemeral:${randomBytes(6).toString("hex")}`;
    const purpose = options.purpose;
    const key = purpose !== undefined ? `${sessionId}:${purpose}` : sessionId;
    let conv = this.conversations.get(key);
    if (conv !== undefined) return conv;

    const isSubagent =
      options.sessionId !== undefined &&
      (this.options.isSubagentSession?.(options.sessionId) ?? false);
    conv = {
      key,
      isAuxiliary: purpose !== undefined || isSubagent,
      sessionId: undefined,
      tenantKey: undefined,
      tenantSecret: undefined,
      cwd: undefined,
      sandboxMode: undefined,
      writableRoots: [],
      systemDigest: undefined,
      configOptions: [],
      advertisedTools: [],
      advertisedToolNames: new Set(),
      activeToolNames: new Set(),
      exposeCallTool: false,
      knownTools: new Map(),
      reportedToolCalls: new Map(),
      knownMessageIds: undefined,
      deliveredToolIds: new Set(),
      deferredToolCalls: new Map(),
      model: undefined,
      effort: undefined,
      turn: undefined,
      inFlightPrompt: undefined,
      cancelTimer: undefined,
      queue: Promise.resolve(),
      busy: false,
      lastUsed: Date.now(),
    };
    this.conversations.set(key, conv);
    return conv;
  }

  private cancelGraceMs(): number {
    return this.options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
  }

  private clearCancelTimer(conv: ConversationSession): void {
    if (conv.cancelTimer !== undefined) {
      clearTimeout(conv.cancelTimer);
      conv.cancelTimer = undefined;
    }
  }

  private armCancelTimer(
    conv: ConversationSession,
    inFlight: InFlightPrompt,
    sessionId: string,
  ): void {
    this.clearCancelTimer(conv);
    const graceMs = this.cancelGraceMs();
    if (graceMs <= 0) return;
    conv.cancelTimer = setTimeout(() => {
      conv.cancelTimer = undefined;
      if (this.disposed) return;
      if (conv.inFlightPrompt !== inFlight || conv.sessionId !== sessionId) return;
      this.options.log.warn(
        `agy-acp: session ${sessionId} did not settle within ${graceMs}ms after session/cancel; closing worker`,
      );
      void this.resetConversationSession(conv);
    }, graceMs);
    conv.cancelTimer.unref?.();
  }

  private onTurnCancelled(conv: ConversationSession, turn: AcpTurn, sessionId: string): void {
    if (conv.turn === turn) conv.turn = undefined;
    if (this.client?.alive === true) {
      this.client.cancel(sessionId);
    }
    const inFlight = conv.inFlightPrompt;
    if (inFlight === undefined || inFlight.sessionId !== sessionId) return;
    this.armCancelTimer(conv, inFlight, sessionId);
  }

  private onTurnParkedDetached(
    conv: ConversationSession,
    turn: AcpTurn,
    sessionId: string,
    pending: readonly ParkedCall[],
    reason: string,
    opts: { proactive: boolean },
  ): void {
    for (const call of pending) {
      conv.deferredToolCalls.set(call.id, call.name);
    }
    conv.lastUsed = Date.now();
    if (conv.turn === turn) conv.turn = undefined;
    this.options.log.info(
      `agy-acp: ${reason}; detaching session ${sessionId} to await ${pending.length} DSH tool result(s)`,
    );

    const inFlight = conv.inFlightPrompt;
    const stillInFlight = inFlight !== undefined && inFlight.sessionId === sessionId;
    if (stillInFlight && this.client?.alive === true) {
      this.client.cancel(sessionId);
      this.armCancelTimer(conv, inFlight, sessionId);
    }

    const detachError = new LlmError(reason, "ABORTED");
    if (!opts.proactive || !stillInFlight) {
      turn.rejectUnsettled(detachError);
      return;
    }

    // Proactive detach: `session/cancel` was just sent to `agy`. Give `agy` a
    // brief window to abort its own MCP HTTP request before unblocking the SSE
    // stream, preventing a race where the HTTP error triggers a spurious LLM
    // step before `session/cancel` takes effect.
    const fallbackMs = Math.min(200, Math.max(25, Math.floor(this.cancelGraceMs() / 4)));
    const fallbackTimer = setTimeout(() => {
      turn.rejectUnsettled(detachError);
    }, fallbackMs);
    fallbackTimer.unref?.();
    void inFlight.promise.finally(() => {
      clearTimeout(fallbackTimer);
      turn.rejectUnsettled(detachError);
    });
  }

  private async waitForInFlightPrompt(
    conv: ConversationSession,
    signal: AbortSignal | undefined,
  ): Promise<void> {
    const inFlight = conv.inFlightPrompt;
    if (inFlight === undefined) return;
    const graceMs = this.cancelGraceMs();
    const settled = await waitForPromiseWithTimeout(inFlight.promise, graceMs, signal);
    if (signal?.aborted === true) return;
    if (!settled && conv.inFlightPrompt === inFlight) {
      this.options.log.warn(
        `agy-acp: previous prompt on session ${inFlight.sessionId} still running before next turn; resetting session`,
      );
      await this.resetConversationSession(conv);
    }
  }

  private async resetConversationSession(conv: ConversationSession): Promise<void> {
    this.clearCancelTimer(conv);
    this.detachTenant(conv);
    conv.deferredToolCalls.clear();
    const oldSessionId = conv.sessionId;
    conv.sessionId = undefined;
    if (conv.inFlightPrompt?.sessionId === oldSessionId) {
      conv.inFlightPrompt = undefined;
    }
    if (oldSessionId !== undefined && this.client?.alive === true) {
      await this.client.closeSession(oldSessionId);
    }
  }

  private detachTenant(conv: ConversationSession): void {
    if (conv.tenantKey !== undefined) {
      this.tenants.delete(conv.tenantKey);
      this.bridge?.forgetTenant(conv.tenantKey);
      conv.tenantKey = undefined;
      conv.tenantSecret = undefined;
    }
  }

  private recordKnownMessageIds(
    conv: ConversationSession,
    messages: readonly RequestMessage[],
  ): void {
    const ids: string[] = [];
    for (const msg of messages) {
      if (typeof msg.id === "string") ids.push(msg.id);
      else return;
    }
    conv.knownMessageIds = ids;
  }

  private async evictIfOverCapacity(keepKey: string): Promise<void> {
    const cap = this.options.config.maxLiveSessions;
    const live = [...this.conversations.values()].filter(
      (c) => c.sessionId !== undefined && !c.busy && !hasLiveTurn(c) && c.key !== keepKey,
    );
    const activeCount = [...this.conversations.values()].filter(
      (c) => c.sessionId !== undefined,
    ).length;
    if (activeCount < cap || live.length === 0) return;

    live.sort((a, b) => a.lastUsed - b.lastUsed);
    const victim = live[0]!;
    await this.resetConversationSession(victim);
  }

  private async reapIdleSessions(): Promise<void> {
    const now = Date.now();
    for (const [key, conv] of this.conversations) {
      if (conv.busy || hasLiveTurn(conv)) continue;
      const ttl = conv.isAuxiliary
        ? this.options.config.auxiliarySessionTtlMs
        : this.options.config.idleSessionTtlMs;
      if (now - conv.lastUsed < ttl) continue;
      await this.resetConversationSession(conv);
      this.conversations.delete(key);
    }
  }
}

function hasLiveTurn(conv: ConversationSession): boolean {
  return conv.turn !== undefined && !conv.turn.finished;
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function abortedFinishChunk(): StreamChunk {
  return {
    type: "finish",
    reason: { kind: "aborted", failure: { code: "ABORTED", message: "Request aborted" } },
  };
}

function waitForPromiseOrAbort(
  promise: Promise<void>,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (signal?.aborted === true) return Promise.resolve(false);
  if (signal === undefined) return promise.then(() => true);
  return new Promise<boolean>((resolve) => {
    const onAbort = (): void => resolve(false);
    signal.addEventListener("abort", onAbort, { once: true });
    void promise.finally(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(!signal.aborted);
    });
  });
}

function waitForPromiseWithTimeout(
  promise: Promise<void>,
  timeoutMs: number,
  signal: AbortSignal | undefined,
): Promise<boolean> {
  if (signal?.aborted === true) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    let done = false;
    const finish = (settled: boolean): void => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(settled);
    };
    const onAbort = (): void => finish(false);
    const timer = timeoutMs > 0 ? setTimeout(() => finish(false), timeoutMs) : undefined;
    timer?.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
    void promise.finally(() => finish(true));
  });
}

function findConfigOption(
  options: readonly AcpConfigOption[],
  kind: string,
): AcpConfigOption | undefined {
  return options.find((o) => o.id === kind || o.category === kind);
}

function computeWritableRoots(
  ctx: { workspaceRoot?: string; additionalWritableRoots?: string[] },
  fallbackCwd: string,
): string[] {
  const roots: string[] = [];
  const primary = ctx.workspaceRoot ?? fallbackCwd;
  if (primary.length > 0) roots.push(primary);
  for (const extra of ctx.additionalWritableRoots ?? []) {
    if (!roots.includes(extra)) roots.push(extra);
  }
  return roots;
}

function planPrompt(
  conv: ConversationSession,
  systemDigest: string,
  cwd: string,
  messages: readonly RequestMessage[],
  provider: string,
): { rebuild: boolean; history: readonly RequestMessage[]; input: readonly RequestMessage[] } {
  const prefixIntact =
    conv.sessionId !== undefined &&
    !conv.isAuxiliary &&
    conv.systemDigest === systemDigest &&
    conv.cwd === cwd &&
    conv.knownMessageIds !== undefined &&
    conv.knownMessageIds.length <= messages.length &&
    conv.knownMessageIds.every((id, index) => messages[index]?.id === id);

  if (prefixIntact) {
    const tail = messages.slice(conv.knownMessageIds!.length);
    let skip = 0;
    while (skip < tail.length && isOwnMessage(tail[skip]!, provider, conv.deliveredToolIds)) {
      skip += 1;
    }
    const fresh = tail.slice(skip);
    if (
      fresh.length > 0 &&
      fresh.every(
        (m) =>
          m.role === "user" ||
          m.role === "developer" ||
          m.role === "system" ||
          (m.role === "tool" && conv.deferredToolCalls.has(m.toolCallId)),
      )
    ) {
      return { rebuild: false, history: [], input: fresh };
    }
  }

  let cut = messages.length;
  while (cut > 0) {
    const role = messages[cut - 1]?.role;
    if (role !== "user" && role !== "developer" && role !== "system") break;
    cut -= 1;
  }
  return {
    rebuild: true,
    history: messages.slice(0, cut),
    input: messages.slice(cut),
  };
}

function isOwnMessage(
  message: RequestMessage,
  provider: string,
  deliveredToolIds: ReadonlySet<string>,
): boolean {
  if (message.role === "assistant") {
    return message.source.kind === "model" && message.source.provider === provider;
  }
  if (message.role === "tool") return deliveredToolIds.has(message.toolCallId);
  return false;
}

function mapAcpError(error: unknown): LlmError {
  if (error instanceof LlmError) return error;
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  if (error instanceof JsonRpcClosedError) {
    return new LlmError(message, "TRANSPORT", { cause: error });
  }
  if (error instanceof JsonRpcRemoteError) {
    if (
      lower.includes("unauthenticated") ||
      lower.includes("not logged in") ||
      lower.includes("login")
    ) {
      return new LlmError(message, "AUTH", { cause: error });
    }
    if (lower.includes("quota") || lower.includes("exhausted your capacity")) {
      return new LlmError(message, "QUOTA", { cause: error });
    }
    if (
      lower.includes("resource_exhausted") ||
      lower.includes("rate limit") ||
      lower.includes("429")
    ) {
      return new LlmError(message, "RATE_LIMIT", { cause: error });
    }
    if (lower.includes("invalid argument") || lower.includes("invalid_argument")) {
      return new LlmError(message, "INVALID_REQUEST", { cause: error });
    }
    return new LlmError(message, "SERVER", { cause: error });
  }
  if (lower.includes("no response within") || lower.includes("timeout")) {
    return new LlmError(message, "TIMEOUT", { cause: error });
  }
  if (lower.includes("enoent") || lower.includes("spawn")) {
    return new LlmError(`Failed to spawn agy CLI: ${message}`, "TRANSPORT", { cause: error });
  }
  return new LlmError(message, "TRANSPORT", { cause: error instanceof Error ? error : undefined });
}
