/**
 * Single-conversation deep module owning per-session serialization, an explicit
 * 6-state algebraic FSM (`cold | idle | streaming | parked | settling | detached`),
 * live ACP/MCP handle lifecycle, incremental vs `<dsh_history>` prompt planning,
 * and per-turn DSH `StreamChunk` pumping.
 */

import { randomBytes } from "node:crypto";
import { LlmError, ToolCallId } from "@deepseek-ai/dsh-llm";
import type {
  GenerateOptions,
  RequestMessage,
  StreamChunk,
  TokenUsage,
} from "@deepseek-ai/dsh-llm";
import type {
  AcpClient,
  AcpConfigOption,
  AcpPromptResult,
  AcpSession,
  AcpSessionUpdate,
} from "./acp-client.ts";
import { nearestEffort, type ModelCatalog } from "./catalog.ts";
import { asEffort, EFFORTS, type Effort } from "./config.ts";
import type { BridgeTool, BridgeToolResult, McpTenant, McpToolCall } from "./mcp-bridge.ts";
import { NativeStepTracker } from "./native-steps.ts";
import { NoticeFilter } from "./notice-filter.ts";
import { PermissionGate } from "./permission-gate.ts";
import {
  buildPromptBlocks,
  CALL_TOOL,
  CALL_TOOL_NAME,
  consumeToolDelta,
  digest,
  formatBridgeToolResult,
  MCP_SERVER_NAME,
  planPrompt,
  prepareRequest,
  type ImageResolver,
} from "./prompt-codec.ts";
import type { AgySessionEvent } from "./step-events.ts";
import { TurnUsageTracker } from "./usage-tracker.ts";

const SESSION_TIMEOUT_MS = 30_000;

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  promise.catch(() => undefined);
  return { promise, resolve, reject };
}

class AsyncQueue<T> {
  private readonly items: T[] = [];
  private readonly waiters: Array<(item: T) => void> = [];

  push(item: T): void {
    const waiter = this.waiters.shift();
    if (waiter !== undefined) waiter(item);
    else this.items.push(item);
  }

  peek(): T | undefined {
    return this.items[0];
  }

  shift(): T | undefined {
    return this.items.shift();
  }

  take(signal?: AbortSignal): Promise<T | undefined> {
    if (signal?.aborted === true) return Promise.resolve(undefined);
    if (this.items.length > 0) return Promise.resolve(this.items.shift()!);
    return new Promise<T | undefined>((resolve) => {
      const onItem = (item: T): void => {
        signal?.removeEventListener("abort", onAbort);
        resolve(item);
      };
      const onAbort = (): void => {
        const idx = this.waiters.indexOf(onItem);
        if (idx >= 0) this.waiters.splice(idx, 1);
        resolve(undefined);
      };
      this.waiters.push(onItem);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}

interface ParkedCall {
  readonly id: ToolCallId;
  readonly name: string;
  readonly argumentsJson: string;
  readonly result: Deferred<BridgeToolResult>;
  disconnected: boolean;
}

type TurnEvent =
  | { kind: "thought"; text: string }
  | { kind: "text"; text: string }
  | { kind: "usage"; update: AcpSessionUpdate }
  | { kind: "park"; call: ParkedCall }
  | { kind: "done"; result: AcpPromptResult }
  | { kind: "error"; error: Error };

interface InFlightPrompt {
  readonly promise: Promise<void>;
  settled: boolean;
}

interface LiveSession {
  readonly acp: AcpSession;
  readonly mcp: McpTenant | undefined;
  readonly cwd: string;
  readonly systemDigest: string;
  readonly advertisedTools: readonly BridgeTool[];
  readonly advertisedToolNames: ReadonlySet<string>;
  readonly exposeCallTool: boolean;
  readonly knownTools: Map<string, string>;
  readonly deliveredToolIds: Set<string>;
  knownMessageIds: string[] | undefined;
  model: string | undefined;
  effort: Effort | undefined;
}

type ConversationState =
  | { readonly kind: "cold" }
  | { readonly kind: "idle"; readonly live: LiveSession }
  | {
      readonly kind: "streaming";
      readonly live: LiveSession;
      readonly turn: ActiveTurn;
      readonly inFlight: InFlightPrompt;
    }
  | {
      readonly kind: "parked";
      readonly live: LiveSession;
      readonly turn: ActiveTurn;
      readonly inFlight: InFlightPrompt;
    }
  | {
      readonly kind: "settling";
      readonly live: LiveSession;
      readonly inFlight: InFlightPrompt;
      readonly cancelTimer: ReturnType<typeof setTimeout> | undefined;
      readonly deferredCalls: ReadonlyMap<string, string>;
    }
  | {
      readonly kind: "detached";
      readonly live: LiveSession;
      readonly deferredCalls: ReadonlyMap<string, string>;
    };

export interface ConversationHost {
  readonly catalog: ModelCatalog;
  ensureClient(): Promise<AcpClient>;
  mountMcpTenant(
    serverName: string,
    handler: {
      listTools(): readonly BridgeTool[];
      callTool(call: McpToolCall): Promise<BridgeToolResult>;
    },
  ): Promise<McpTenant>;
  evictIfOverCapacity(keepKey: string): Promise<void>;
  onConfigOptions(
    options: readonly AcpConfigOption[],
    available?: readonly { modelId: string; name?: string }[],
  ): void;
  defaultCwd(): string;
  defaultEffort(): Effort;
  parkSettleMs(): number;
  mcpParkTimeoutMs(): number;
  cancelGraceMs(): number;
  mirrorNativeTools(): boolean;
  traceNativeTools(): boolean;
  canAcceptImages(): boolean;
  readImage?: ImageResolver | undefined;
  emitSessionEvent(dshSessionId: string, event: AgySessionEvent): boolean;
  hasSessionEventSink(dshSessionId: string): boolean;
  logInfo(message: string): void;
  logWarn(message: string): void;
}

/**
 * Private per-turn stream pump owned by `Conversation`.
 *
 * Bridges ACP `session/update` notifications and parked MCP tool calls onto
 * DSH `StreamChunk`s while delegating native steps, notice filtering, and usage
 * accounting to focused internal modules.
 */
class ActiveTurn {
  private readonly events = new AsyncQueue<TurnEvent>();
  readonly pendingCalls = new Map<string, ParkedCall>();
  private readonly unsettledCalls = new Set<ParkedCall>();
  private readonly steps: NativeStepTracker;
  private readonly notices = new NoticeFilter();
  private readonly usage = new TurnUsageTracker();
  private nextCallSeq = 0;
  private parkTimer: ReturnType<typeof setTimeout> | undefined;
  private watchedSignal: AbortSignal | undefined;
  private watchedAbortHandler: (() => void) | undefined;
  private closed = false;
  detachedForDeferred = false;
  produced = false;

  constructor(
    private readonly options: {
      readonly turnTag: string;
      readonly sessionCwd: string | undefined;
      readonly emitSessionEvent?: ((event: AgySessionEvent) => void) | undefined;
      readonly traceNativeTools: boolean;
      readonly mcpParkTimeoutMs: number;
      readonly onAbortSignal: () => void;
      readonly onParkTimeout: () => void;
    },
  ) {
    this.steps = new NativeStepTracker({
      turnTag: options.turnTag,
      sessionCwd: options.sessionCwd,
      emitSessionEvent: options.emitSessionEvent,
      traceNativeTools: options.traceNativeTools,
      onTrace: (markdown) => this.events.push({ kind: "thought", text: markdown }),
      onStepStarted: () => this.applyNotice(this.notices.flush(false)),
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  watchSignal(signal: AbortSignal | undefined): void {
    if (signal === this.watchedSignal) return;
    this.unwatchSignal();
    if (signal === undefined || this.closed) return;
    if (signal.aborted) {
      this.options.onAbortSignal();
      return;
    }
    const onAbort = (): void => {
      this.options.onAbortSignal();
    };
    this.watchedSignal = signal;
    this.watchedAbortHandler = onAbort;
    signal.addEventListener("abort", onAbort, { once: true });
  }

  unwatchSignal(): void {
    if (this.watchedSignal !== undefined && this.watchedAbortHandler !== undefined) {
      this.watchedSignal.removeEventListener("abort", this.watchedAbortHandler);
    }
    this.watchedSignal = undefined;
    this.watchedAbortHandler = undefined;
  }

  clearParkTimer(): void {
    if (this.parkTimer !== undefined) {
      clearTimeout(this.parkTimer);
      this.parkTimer = undefined;
    }
  }

  armParkTimer(): void {
    this.clearParkTimer();
    const timeoutMs = this.options.mcpParkTimeoutMs;
    if (timeoutMs <= 0) return;
    this.parkTimer = setTimeout(() => {
      this.parkTimer = undefined;
      if (this.closed || this.pendingCalls.size === 0) return;
      this.options.onParkTimeout();
    }, timeoutMs);
    this.parkTimer.unref?.();
  }

  onUpdate(update: AcpSessionUpdate): void {
    if (this.closed) return;

    if (update.sessionUpdate === "usage_update") {
      this.events.push({ kind: "usage", update });
      return;
    }

    if (this.steps.observe(update)) return;

    if (update.sessionUpdate === "agent_thought_chunk") {
      const text =
        !Array.isArray(update.content) && update.content?.type === "text"
          ? update.content.text
          : undefined;
      if (text !== undefined && text.length > 0) {
        this.events.push({ kind: "thought", text });
      }
      return;
    }

    if (update.sessionUpdate === "agent_message_chunk") {
      const text =
        !Array.isArray(update.content) && update.content?.type === "text"
          ? update.content.text
          : undefined;
      if (text !== undefined && text.length > 0) {
        this.applyNotice(this.notices.ingest(text));
      }
    }
  }

  park(name: string, args: Record<string, unknown>): ParkedCall {
    this.applyNotice(this.notices.flush(false));
    this.steps.flushPending();
    const id = ToolCallId(`agy_${this.options.turnTag}_${++this.nextCallSeq}`);
    const call: ParkedCall = {
      id,
      name,
      argumentsJson: JSON.stringify(args),
      result: deferred<BridgeToolResult>(),
      disconnected: false,
    };
    this.unsettledCalls.add(call);
    this.events.push({ kind: "park", call });
    return call;
  }

  markDisconnected(call: ParkedCall): void {
    call.disconnected = true;
    this.unsettledCalls.delete(call);
  }

  rejectUnsettled(reason: Error): void {
    for (const call of this.unsettledCalls) {
      call.result.reject(reason);
    }
    this.unsettledCalls.clear();
  }

  pushDone(result: AcpPromptResult): void {
    if (this.closed) return;
    this.clearParkTimer();
    this.unwatchSignal();
    this.steps.flushPending();
    this.applyNotice(this.notices.flush(true));
    const status = result.stopReason === "cancelled" ? "cancelled" : "completed";
    this.steps.settleAll(status);
    this.events.push({ kind: "done", result });
  }

  pushError(error: Error): void {
    if (this.closed) return;
    this.clearParkTimer();
    this.unwatchSignal();
    this.steps.settleAll("failed", error.message);
    this.events.push({ kind: "error", error });
  }

  closeCancelled(reason: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.clearParkTimer();
    this.unwatchSignal();
    this.rejectUnsettled(reason);
    this.pendingCalls.clear();
    this.steps.settleAll("cancelled", reason.message);
    this.events.push({ kind: "error", error: reason });
  }

  closeDetached(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.detachedForDeferred = true;
    this.clearParkTimer();
    this.unwatchSignal();
    this.pendingCalls.clear();
    this.steps.settleAll("cancelled", reason);
  }

  markFinished(): void {
    this.closed = true;
    this.clearParkTimer();
    this.unwatchSignal();
  }

  async deliverToolResults(
    messages: readonly RequestMessage[],
    imageResolver: ImageResolver | undefined,
  ): Promise<readonly ToolCallId[]> {
    if (this.pendingCalls.size === 0 || this.closed) return [];
    this.clearParkTimer();

    const matched: Array<{
      call: ParkedCall;
      message: Extract<RequestMessage, { role: "tool" }>;
    }> = [];
    for (const msg of messages) {
      if (msg.role !== "tool") continue;
      const call = this.pendingCalls.get(msg.toolCallId);
      if (call !== undefined && !call.disconnected) {
        matched.push({ call, message: msg });
      }
    }
    if (matched.length === 0) return [];

    const resolvedPayloads: Array<{ call: ParkedCall; result: BridgeToolResult }> = [];
    for (const { call, message } of matched) {
      resolvedPayloads.push({
        call,
        result: await formatBridgeToolResult(message, imageResolver),
      });
    }

    // Re-check after awaiting async image reads: the parked MCP call may have
    // disconnected or detached in the meantime.
    if (this.closed) return [];

    const deliveredIds: ToolCallId[] = [];
    for (const { call, result } of resolvedPayloads) {
      if (call.disconnected || !this.pendingCalls.has(call.id)) continue;
      this.pendingCalls.delete(call.id);
      this.unsettledCalls.delete(call);
      call.result.resolve(result);
      deliveredIds.push(call.id);
    }
    return deliveredIds;
  }

  async *pumpStep(options: {
    readonly signal?: AbortSignal | undefined;
    readonly parkSettleMs: number;
    readonly onEnterParked: () => void;
    readonly onEarlyExit: () => void;
    readonly onTerminal: () => void;
  }): AsyncGenerator<StreamChunk> {
    let blockIndex = 0;
    let activeKind: "reasoning" | "text" | undefined;
    let activeText = "";
    let stepSettled = false;

    this.watchSignal(options.signal);

    const closeActiveBlock = function* (): Generator<StreamChunk> {
      if (activeKind === undefined) return;
      const kind = activeKind;
      const text = activeText;
      activeKind = undefined;
      activeText = "";
      yield {
        type: "block-end",
        index: blockIndex,
        block: kind === "reasoning" ? { type: "reasoning", text } : { type: "text", text },
      };
      blockIndex += 1;
    };

    const emitDelta = function* (kind: "reasoning" | "text", text: string): Generator<StreamChunk> {
      if (activeKind !== kind) {
        yield* closeActiveBlock();
        activeKind = kind;
        activeText = "";
        yield { type: "block-start", index: blockIndex, blockType: kind };
      }
      activeText += text;
      yield kind === "reasoning"
        ? { type: "reasoning-delta", index: blockIndex, text }
        : { type: "text-delta", index: blockIndex, text };
    };

    try {
      for (;;) {
        const event = await this.events.take(options.signal);
        if (event === undefined || options.signal?.aborted === true) {
          yield* closeActiveBlock();
          options.onEarlyExit();
          stepSettled = true;
          yield abortedFinishChunk();
          return;
        }

        if (event.kind === "usage") {
          this.usage.observeUpdate(event.update);
          continue;
        }

        if (event.kind === "thought") {
          this.produced = true;
          yield* emitDelta("reasoning", event.text);
          continue;
        }

        if (event.kind === "text") {
          this.produced = true;
          yield* emitDelta("text", event.text);
          continue;
        }

        if (event.kind === "park") {
          const batch: ParkedCall[] = [event.call];
          if (options.parkSettleMs > 0) {
            await sleep(options.parkSettleMs, options.signal);
            if (isAborted(options.signal) || this.closed) {
              yield* closeActiveBlock();
              options.onEarlyExit();
              stepSettled = true;
              yield abortedFinishChunk();
              return;
            }
            while (this.events.peek()?.kind === "park") {
              const next = this.events.shift()!;
              if (next.kind === "park") batch.push(next.call);
            }
          }

          const liveBatch = batch.filter((call) => !call.disconnected);
          if (liveBatch.length === 0) continue;

          this.produced = true;
          yield* closeActiveBlock();

          for (const call of liveBatch) {
            this.pendingCalls.set(call.id, call);
          }
          for (const call of liveBatch) {
            yield { type: "block-start", index: blockIndex, blockType: "tool-call" };
            yield {
              type: "tool-call-delta",
              index: blockIndex,
              id: call.id,
              name: call.name,
              argumentsDelta: call.argumentsJson,
            };
            yield {
              type: "block-end",
              index: blockIndex,
              block: {
                type: "tool-call",
                id: call.id,
                name: call.name,
                arguments: call.argumentsJson,
              },
            };
            blockIndex += 1;
          }

          const stepUsage: TokenUsage | undefined = this.usage.takeStepUsage();
          if (stepUsage !== undefined) {
            yield { type: "usage", usage: stepUsage };
          }
          options.onEnterParked();
          stepSettled = true;
          yield { type: "finish", reason: { kind: "tool-calls" } };
          return;
        }

        if (event.kind === "error") {
          yield* closeActiveBlock();
          this.markFinished();
          options.onTerminal();
          stepSettled = true;
          throw event.error;
        }

        if (event.kind === "done") {
          yield* closeActiveBlock();
          this.markFinished();
          options.onTerminal();
          const usage: TokenUsage | undefined = this.usage.takeStepUsage(event.result.usage, {
            internalCalls: this.steps.observedCount + 1,
          });
          if (usage !== undefined) {
            yield { type: "usage", usage };
          }
          stepSettled = true;
          if (event.result.stopReason === "cancelled") {
            yield {
              type: "finish",
              reason: {
                kind: "aborted",
                failure: { code: "ABORTED", message: "ACP turn cancelled" },
              },
            };
            return;
          }
          if (!this.produced) {
            throw new LlmError("Antigravity ACP returned an empty response", "EMPTY_RESPONSE");
          }
          const kind = event.result.stopReason === "max_tokens" ? "max-tokens" : "stop";
          yield { type: "finish", reason: { kind } };
          return;
        }
      }
    } finally {
      if ((!stepSettled || options.signal?.aborted === true) && !this.closed) {
        options.onEarlyExit();
      }
    }
  }

  private applyNotice(action: ReturnType<NoticeFilter["ingest"]>): void {
    if (action.kind === "emit") {
      this.events.push({ kind: "text", text: action.text });
    } else if (action.kind === "error") {
      this.events.push({ kind: "error", error: action.error });
    }
  }
}

export class Conversation {
  private state: ConversationState = { kind: "cold" };
  private readonly permission: PermissionGate;
  private activeToolNames = new Set<string>();
  private queue: Promise<void> = Promise.resolve();
  busy = false;
  lastUsed = Date.now();

  constructor(
    readonly key: string,
    readonly isAuxiliary: boolean,
    private readonly host: ConversationHost,
  ) {
    this.permission = new PermissionGate((msg) => host.logWarn(msg));
  }

  get hasLiveSession(): boolean {
    return this.state.kind !== "cold";
  }

  get canReapOrEvict(): boolean {
    return (
      !this.busy &&
      (this.state.kind === "cold" || this.state.kind === "idle" || this.state.kind === "detached")
    );
  }

  /** Serialize calls for this conversation while letting other conversations run concurrently. */
  async *runStep(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    if (isAborted(options.signal)) {
      yield abortedFinishChunk();
      return;
    }

    const previous = this.queue;
    let releaseQueue!: () => void;
    this.queue = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });

    const ready = await waitForPromiseOrAbort(previous, options.signal);
    if (!ready || isAborted(options.signal)) {
      void previous.finally(releaseQueue);
      yield abortedFinishChunk();
      return;
    }

    this.busy = true;
    this.lastUsed = Date.now();
    try {
      yield* this.executeTurnStep(options);
    } finally {
      this.busy = false;
      this.lastUsed = Date.now();
      releaseQueue();
    }
  }

  /** Cancel any active/parked turn (and drop pending deferred calls) while preserving a reusable session. */
  cancelTurn(reason = "Session turn ended"): void {
    const error = new LlmError(reason, "ABORTED");
    switch (this.state.kind) {
      case "cold":
      case "idle":
        return;
      case "detached":
        this.state = { kind: "idle", live: this.state.live };
        return;
      case "settling":
        if (this.state.deferredCalls.size > 0) {
          this.state = { ...this.state, deferredCalls: new Map() };
        }
        return;
      case "streaming":
      case "parked": {
        const { live, turn, inFlight } = this.state;
        turn.closeCancelled(error);
        this.enterSettlingOrIdle(live, inFlight, new Map());
        return;
      }
    }
  }

  /** Cancel any active turn and atomically tear down the ACP session and MCP tenant. */
  async close(reason = "Session stopped"): Promise<void> {
    this.cancelTurn(reason);
    await this.resetToCold();
  }

  private async *executeTurnStep(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const prepared = prepareRequest(options);
    this.activeToolNames = new Set(prepared.activeToolNames);

    // Case 1: Resume a live ACP turn parked awaiting DSH MCP tool results.
    if (this.state.kind === "parked") {
      if (isAborted(options.signal)) {
        this.cancelTurn("Request aborted");
        yield abortedFinishChunk();
        return;
      }
      const { live, turn, inFlight } = this.state;
      const deliveredIds = await turn.deliverToolResults(prepared.messages, this.host.readImage);

      if (isAborted(options.signal)) {
        if (this.state.kind === "parked" && this.state.turn === turn) {
          this.cancelTurn("Request aborted");
        }
        yield abortedFinishChunk();
        return;
      }

      if (turn.detachedForDeferred) {
        // The parked MCP turn detached while resolving tool results; fall through
        // to Case 2 so results are delivered out-of-band on the same live session.
      } else if (this.state.kind !== "parked" || this.state.turn !== turn) {
        // Externally cancelled/abandoned while awaiting tool result resolution.
        yield abortedFinishChunk();
        return;
      } else if (deliveredIds.length > 0) {
        for (const id of deliveredIds) live.deliveredToolIds.add(id);
        recordKnownMessageIds(live, prepared.messages);
        this.state = { kind: "streaming", live, turn, inFlight };
        yield* this.pumpStreamingTurn(turn, options.signal);
        return;
      } else {
        // Incoming messages did not answer our parked calls (e.g. session rewound);
        // cancel the live turn and rebuild cleanly.
        this.cancelTurn("Superseded by new request");
        await this.resetToCold();
      }
    }

    if (isAborted(options.signal)) {
      yield abortedFinishChunk();
      return;
    }

    // If a prior turn is settling after `session/cancel`, give `agy` a brief
    // grace window to finish before reusing the session; reset if wedged.
    if (this.state.kind === "settling") {
      const settling = this.state;
      const settled = await waitForPromiseWithTimeout(
        settling.inFlight.promise,
        this.host.cancelGraceMs(),
        options.signal,
      );
      if (isAborted(options.signal)) {
        yield abortedFinishChunk();
        return;
      }
      if (!settled && this.state === settling) {
        this.host.logWarn(
          "agy-acp: previous prompt still running before next turn; resetting session",
        );
        await this.resetToCold();
      }
    }

    // Case 2: Start a fresh prompt turn on the existing live session or a new one.
    const client = await this.host.ensureClient();
    if (isAborted(options.signal)) {
      yield abortedFinishChunk();
      return;
    }

    const desiredCwd = prepared.sessionContext.cwd ?? this.host.defaultCwd();
    this.permission.configureSandbox(prepared.sessionContext, desiredCwd);

    const existingLive = this.liveSession();
    const deferredCalls =
      this.state.kind === "detached" ? this.state.deferredCalls : EMPTY_DEFERRED_MAP;

    const plan = planPrompt(
      {
        isAuxiliary: this.isAuxiliary,
        hasLiveSession: existingLive !== undefined && existingLive.acp.alive,
        systemDigest: existingLive?.systemDigest,
        cwd: existingLive?.cwd,
        knownMessageIds: existingLive?.knownMessageIds,
        deliveredToolIds: existingLive?.deliveredToolIds ?? EMPTY_STRING_SET,
        deferredToolCalls: deferredCalls,
      },
      prepared.systemDigest,
      desiredCwd,
      prepared.messages,
      options.provider,
    );

    let live: LiveSession;
    let toolDelta = "";

    try {
      if (plan.rebuild || existingLive === undefined || !existingLive.acp.alive) {
        live = await this.openLiveSession(client, {
          cwd: desiredCwd,
          systemAppend: prepared.systemAppend,
          systemDigest: prepared.systemDigest,
          tools: prepared.supplementalTools,
          exposeCallTool: prepared.hasDeferredTools,
          signal: options.signal,
        });
      } else {
        live = existingLive;
        toolDelta = consumeToolDelta(
          live.advertisedToolNames,
          live.knownTools,
          prepared.supplementalTools,
        );
      }

      const requestedEffort = asEffort(options.reasoningEffort) ?? this.host.defaultEffort();
      await this.applyModelAndEffort(live, options.model, requestedEffort, options.signal);
    } catch (error) {
      if (isAborted(options.signal)) {
        yield abortedFinishChunk();
        return;
      }
      throw error;
    }

    const blocks = await buildPromptBlocks({
      history: plan.history,
      messages: plan.input,
      deferredToolNames: deferredCalls,
      toolDelta,
      imageResolver: this.host.readImage,
      allowImages: this.host.canAcceptImages(),
    });

    if (isAborted(options.signal)) {
      yield abortedFinishChunk();
      return;
    }

    const dshSessionId = options.sessionId;
    const emitSessionEvent =
      !this.isAuxiliary &&
      dshSessionId !== undefined &&
      this.host.mirrorNativeTools() &&
      this.host.hasSessionEventSink(dshSessionId)
        ? (event: AgySessionEvent) => {
            this.host.emitSessionEvent(dshSessionId, event);
          }
        : undefined;

    let turn!: ActiveTurn;
    turn = new ActiveTurn({
      turnTag: randomBytes(4).toString("hex"),
      sessionCwd: desiredCwd,
      emitSessionEvent,
      traceNativeTools: this.host.traceNativeTools(),
      mcpParkTimeoutMs: this.host.mcpParkTimeoutMs(),
      onAbortSignal: () => {
        if (
          (this.state.kind === "streaming" || this.state.kind === "parked") &&
          this.state.turn === turn
        ) {
          this.cancelTurn("Request aborted");
        }
      },
      onParkTimeout: () => {
        if (this.state.kind === "parked" && this.state.turn === turn) {
          this.detachParked(
            this.state,
            `parked MCP wait reached ${this.host.mcpParkTimeoutMs()}ms pre-timeout limit`,
            true,
          );
        }
      },
    });

    for (const msg of plan.input) {
      if (msg.role === "tool") live.deliveredToolIds.add(msg.toolCallId);
    }
    recordKnownMessageIds(live, prepared.messages);

    const inFlightDone = deferred<void>();
    const inFlight: InFlightPrompt = { promise: inFlightDone.promise, settled: false };
    // Enter `streaming` before writing `session/prompt` so synchronous stream
    // updates emitted immediately by in-process transports are never dropped.
    this.state = { kind: "streaming", live, turn, inFlight };

    void live.acp.prompt(blocks).then(
      (result) => {
        this.onInFlightSettled(inFlight, { ok: true, result });
        inFlightDone.resolve();
      },
      (error: unknown) => {
        this.onInFlightSettled(inFlight, {
          ok: false,
          error: error instanceof Error ? error : new Error(String(error)),
        });
        inFlightDone.resolve();
      },
    );

    yield* this.pumpStreamingTurn(turn, options.signal);
  }

  private async *pumpStreamingTurn(
    turn: ActiveTurn,
    signal: AbortSignal | undefined,
  ): AsyncGenerator<StreamChunk> {
    try {
      yield* turn.pumpStep({
        signal,
        parkSettleMs: this.host.parkSettleMs(),
        onEnterParked: () => {
          if (this.state.kind !== "streaming" || this.state.turn !== turn) return;
          const parkedState: Extract<ConversationState, { kind: "parked" }> = {
            kind: "parked",
            live: this.state.live,
            turn,
            inFlight: this.state.inFlight,
          };
          this.state = parkedState;
          if (parkedState.inFlight.settled) {
            this.detachParked(
              parkedState,
              "ACP prompt ended while awaiting parked DSH tool result",
              false,
            );
          } else {
            turn.armParkTimer();
          }
        },
        onEarlyExit: () => {
          if (
            (this.state.kind === "streaming" || this.state.kind === "parked") &&
            this.state.turn === turn
          ) {
            this.cancelTurn("Request aborted");
          }
        },
        onTerminal: () => {
          if (this.state.kind !== "streaming" || this.state.turn !== turn) return;
          const { live } = this.state;
          if (live.acp.alive) {
            this.state = { kind: "idle", live };
          } else {
            live.mcp?.dispose();
            this.permission.reset();
            this.state = { kind: "cold" };
          }
        },
      });
    } catch (error) {
      if (this.state.kind === "streaming" && this.state.turn === turn) {
        const { live } = this.state;
        if (live.acp.alive) {
          this.state = { kind: "idle", live };
        } else {
          live.mcp?.dispose();
          this.permission.reset();
          this.state = { kind: "cold" };
        }
      }
      throw error;
    }
  }

  private onInFlightSettled(
    inFlight: InFlightPrompt,
    outcome:
      | { readonly ok: true; readonly result: AcpPromptResult }
      | { readonly ok: false; readonly error: Error },
  ): void {
    inFlight.settled = true;

    if (this.state.kind === "settling" && this.state.inFlight === inFlight) {
      if (this.state.cancelTimer !== undefined) clearTimeout(this.state.cancelTimer);
      const { live, deferredCalls } = this.state;
      if (!live.acp.alive) {
        live.mcp?.dispose();
        this.permission.reset();
        this.state = { kind: "cold" };
      } else if (deferredCalls.size > 0) {
        this.state = { kind: "detached", live, deferredCalls };
      } else {
        this.state = { kind: "idle", live };
      }
      return;
    }

    if (this.state.kind === "parked" && this.state.inFlight === inFlight) {
      const reason = outcome.ok
        ? `ACP prompt ended (${outcome.result.stopReason}) while awaiting parked DSH tool result`
        : `ACP prompt failed (${outcome.error.message}) while awaiting parked DSH tool result`;
      this.detachParked(this.state, reason, false);
      return;
    }

    if (this.state.kind === "streaming" && this.state.inFlight === inFlight) {
      if (outcome.ok) this.state.turn.pushDone(outcome.result);
      else this.state.turn.pushError(outcome.error);
    }
  }

  private detachParked(
    parked: Extract<ConversationState, { kind: "parked" }>,
    reason: string,
    proactive: boolean,
  ): void {
    const { live, turn, inFlight } = parked;
    const pending = [...turn.pendingCalls.values()];
    if (pending.length === 0) return;

    const deferredCalls = new Map(pending.map((call) => [call.id as string, call.name]));
    turn.closeDetached(reason);
    this.lastUsed = Date.now();
    this.host.logInfo(
      `agy-acp: ${reason}; detaching session to await ${pending.length} DSH tool result(s)`,
    );

    const detachError = new LlmError(reason, "ABORTED");

    if (!live.acp.alive) {
      turn.rejectUnsettled(detachError);
      live.mcp?.dispose();
      this.permission.reset();
      this.state = { kind: "cold" };
      return;
    }

    if (inFlight.settled) {
      turn.rejectUnsettled(detachError);
      this.state = { kind: "detached", live, deferredCalls };
      return;
    }

    live.acp.cancel();
    const cancelTimer = this.armCancelTimer(inFlight);
    this.state = { kind: "settling", live, inFlight, cancelTimer, deferredCalls };

    if (!proactive) {
      turn.rejectUnsettled(detachError);
      return;
    }

    // Proactive detach: `session/cancel` was just sent to `agy`. Give `agy` a
    // brief window to abort its own MCP HTTP request before unblocking the SSE
    // stream, preventing a race where the HTTP error triggers a spurious LLM
    // step before `session/cancel` takes effect.
    const fallbackMs = Math.min(200, Math.max(25, Math.floor(this.host.cancelGraceMs() / 4)));
    const fallbackTimer = setTimeout(() => {
      turn.rejectUnsettled(detachError);
    }, fallbackMs);
    fallbackTimer.unref?.();
    void inFlight.promise.finally(() => {
      clearTimeout(fallbackTimer);
      turn.rejectUnsettled(detachError);
    });
  }

  private enterSettlingOrIdle(
    live: LiveSession,
    inFlight: InFlightPrompt,
    deferredCalls: ReadonlyMap<string, string>,
  ): void {
    if (!live.acp.alive) {
      live.mcp?.dispose();
      this.permission.reset();
      this.state = { kind: "cold" };
      return;
    }
    if (inFlight.settled) {
      this.state =
        deferredCalls.size > 0 ? { kind: "detached", live, deferredCalls } : { kind: "idle", live };
      return;
    }
    live.acp.cancel();
    const cancelTimer = this.armCancelTimer(inFlight);
    this.state = { kind: "settling", live, inFlight, cancelTimer, deferredCalls };
  }

  private armCancelTimer(inFlight: InFlightPrompt): ReturnType<typeof setTimeout> | undefined {
    const graceMs = this.host.cancelGraceMs();
    if (graceMs <= 0) return undefined;
    const timer = setTimeout(() => {
      if (this.state.kind !== "settling" || this.state.inFlight !== inFlight) return;
      this.host.logWarn(
        `agy-acp: session did not settle within ${graceMs}ms after session/cancel; closing worker`,
      );
      void this.resetToCold();
    }, graceMs);
    timer.unref?.();
    return timer;
  }

  private async openLiveSession(
    client: AcpClient,
    spec: {
      readonly cwd: string;
      readonly systemAppend: string;
      readonly systemDigest: string;
      readonly tools: readonly BridgeTool[];
      readonly exposeCallTool: boolean;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<LiveSession> {
    await this.resetToCold();
    await this.host.evictIfOverCapacity(this.key);

    const advertisedToolNames = new Set(spec.tools.map((t) => t.name));
    this.permission.setAdvertisedTools(advertisedToolNames);

    const attachMcp = client.supportsHttpMcp && (spec.tools.length > 0 || spec.exposeCallTool);
    let mcp: McpTenant | undefined;
    if (attachMcp) {
      mcp = await this.host.mountMcpTenant(MCP_SERVER_NAME, {
        listTools: () => (spec.exposeCallTool ? [...spec.tools, CALL_TOOL] : [...spec.tools]),
        callTool: (call) => this.handleMcpToolCall(call),
      });
    }

    let boundAcp: AcpSession | undefined;
    try {
      const acp = await client.openSession(
        {
          cwd: spec.cwd,
          ...(mcp !== undefined ? { mcpServer: mcp.endpoint } : {}),
          ...(spec.systemAppend.length > 0 ? { systemAppend: spec.systemAppend } : {}),
        },
        {
          onConfigOptions: (options) => {
            if (this.liveSession()?.acp !== boundAcp) return;
            this.host.onConfigOptions(options);
          },
          onUpdate: (update) => {
            if (this.liveSession()?.acp !== boundAcp) return;
            this.permission.observeUpdate(update);
            if (this.state.kind === "streaming" || this.state.kind === "parked") {
              this.state.turn.onUpdate(update);
            }
          },
          onPermission: (request) => {
            const currentLive = this.liveSession();
            if (currentLive === undefined || currentLive.acp !== boundAcp) {
              return { outcome: "cancelled" };
            }
            const turnLive =
              (this.state.kind === "streaming" || this.state.kind === "parked") &&
              !this.state.turn.isClosed;
            return this.permission.evaluate(request, {
              turnLive,
              mcpHasHandshake: currentLive.mcp?.hasHandshake,
            });
          },
          onClosed: (error) => {
            const currentLive = this.liveSession();
            if (currentLive === undefined || currentLive.acp !== boundAcp) return;
            if (this.state.kind === "streaming") {
              this.state.turn.pushError(error);
              currentLive.mcp?.dispose();
            } else if (this.state.kind === "parked") {
              this.detachParked(this.state, `ACP process exited (${error.message})`, false);
            } else {
              void this.resetToCold();
            }
          },
        },
        SESSION_TIMEOUT_MS,
        spec.signal,
      );
      boundAcp = acp;
      this.host.onConfigOptions(acp.configOptions, acp.availableModels);

      const live: LiveSession = {
        acp,
        mcp,
        cwd: spec.cwd,
        systemDigest: spec.systemDigest,
        advertisedTools: spec.tools,
        advertisedToolNames,
        exposeCallTool: spec.exposeCallTool,
        knownTools: new Map(spec.tools.map((t) => [t.name, digest(t)])),
        deliveredToolIds: new Set(),
        knownMessageIds: undefined,
        model: undefined,
        effort: undefined,
      };
      this.state = { kind: "idle", live };
      return live;
    } catch (error) {
      mcp?.dispose();
      this.permission.reset();
      throw error;
    }
  }

  private async handleMcpToolCall(call: McpToolCall): Promise<BridgeToolResult> {
    if (
      (this.state.kind !== "streaming" && this.state.kind !== "parked") ||
      this.state.turn.isClosed
    ) {
      return {
        content: [{ type: "text", text: "No active DeepSeek Harness turn for this tool call." }],
        isError: true,
      };
    }

    let toolName = call.name;
    let toolArgs = call.arguments;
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
    if (!this.activeToolNames.has(toolName)) {
      const callable = [...this.activeToolNames];
      const hint =
        callable.length > 0
          ? `Directly callable harness tools: ${callable.join(", ")}.`
          : "No direct harness tools are currently active on this turn.";
      return {
        content: [{ type: "text", text: `Tool "${toolName}" is not directly callable. ${hint}` }],
        isError: true,
      };
    }

    const turn = this.state.turn;
    const parked = turn.park(toolName, toolArgs);
    if (call.signal.aborted) {
      turn.markDisconnected(parked);
      return { content: [{ type: "text", text: "Tool call aborted by agent." }], isError: true };
    }

    return await new Promise<BridgeToolResult>((resolve, reject) => {
      const onAbort = (): void => {
        turn.markDisconnected(parked);
        if (
          this.state.kind === "parked" &&
          this.state.turn === turn &&
          turn.pendingCalls.has(parked.id)
        ) {
          this.detachParked(
            this.state,
            `MCP client disconnected while awaiting DSH tool "${parked.name}"`,
            false,
          );
        }
        resolve({
          content: [{ type: "text", text: "Tool call disconnected before result arrived." }],
          isError: true,
        });
      };
      call.signal.addEventListener("abort", onAbort, { once: true });
      parked.result.promise.then(
        (res) => {
          call.signal.removeEventListener("abort", onAbort);
          resolve(res);
        },
        (err: Error) => {
          call.signal.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }

  private async applyModelAndEffort(
    live: LiveSession,
    model: string,
    effort: Effort,
    signal?: AbortSignal,
  ): Promise<void> {
    const modelOption = findConfigOption(live.acp.configOptions, "model");
    if (modelOption?.options !== undefined && !modelOption.options.some((o) => o.value === model)) {
      throw new LlmError(
        `Antigravity ACP does not offer model "${model}"; available: ${modelOption.options.map((o) => o.value).join(", ")}`,
        "UNKNOWN_MODEL",
      );
    }

    if ((modelOption?.currentValue ?? live.model) !== model) {
      await live.acp.setConfigOption(modelOption?.id ?? "model", model, signal);
    }
    live.model = model;

    const selectable = this.host.catalog.effortsFor(model);
    const levelOption = findConfigOption(live.acp.configOptions, "thought_level");
    if (selectable.length > 0 && levelOption !== undefined) {
      const offered =
        levelOption.options
          ?.map((o) => o.value)
          .filter((v): v is Effort => (EFFORTS as readonly string[]).includes(v)) ?? [];
      const targetEffort = offered.length > 0 ? nearestEffort(effort, offered) : effort;
      if ((levelOption.currentValue ?? live.effort) !== targetEffort) {
        await live.acp.setConfigOption(levelOption.id, targetEffort, signal);
      }
      live.effort = targetEffort;
    }
  }

  /** Atomic single-point teardown back to `cold`: releases timers, turn, MCP tenant, ACP session, and permission state. */
  private async resetToCold(): Promise<void> {
    const prev = this.state;
    this.state = { kind: "cold" };
    this.permission.reset();

    if (prev.kind === "cold") return;
    if (prev.kind === "settling" && prev.cancelTimer !== undefined) {
      clearTimeout(prev.cancelTimer);
    }
    if (prev.kind === "streaming" || prev.kind === "parked") {
      prev.turn.closeCancelled(new LlmError("Session reset", "ABORTED"));
    }
    prev.live.mcp?.dispose();
    await prev.live.acp.close();
  }

  private liveSession(): LiveSession | undefined {
    return this.state.kind === "cold" ? undefined : this.state.live;
  }
}

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();
const EMPTY_DEFERRED_MAP: ReadonlyMap<string, string> = new Map();

function recordKnownMessageIds(live: LiveSession, messages: readonly RequestMessage[]): void {
  const ids: string[] = [];
  for (const msg of messages) {
    if (typeof msg.id === "string") ids.push(msg.id);
    else return;
  }
  live.knownMessageIds = ids;
}

function findConfigOption(
  options: readonly AcpConfigOption[],
  kind: string,
): AcpConfigOption | undefined {
  return options.find((o) => o.id === kind || o.category === kind);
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

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted === true) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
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
