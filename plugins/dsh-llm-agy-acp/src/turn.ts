/**
 * Per-turn stream pump mapping one live ACP `session/prompt` turn onto one or
 * more DSH `LlmAdapter.stream()` steps.
 *
 * - Supplemental DSH MCP tool calls (`McpBridge.callTool`) pause the live ACP
 *   turn, hand control to DSH to execute the tool, and deliver the result back
 *   into the parked HTTP SSE call.
 * - Native `agy` built-in tool steps (`read_file`, `edit_file`, `run_command`,
 *   etc.) are emitted directly onto DSH's durable Session Event Log via
 *   ignorable `plugin:llm-agy-acp/step-start` / `plugin:llm-agy-acp/step-end`
 *   plugin records (and `plan` checklists via `todo/write`),
 *   so the browser client renders them as first-class collapsible rows in the
 *   conversation panel across both standard and PTC modes without interrupting
 *   `agy` or polluting LLM history.
 */

import { LlmError, ToolCallId } from "@deepseek-ai/dsh-llm";
import type { RequestMessage, StreamChunk, TokenUsage } from "@deepseek-ai/dsh-llm";
import type { AcpPromptResult, AcpSessionUpdate } from "./acp-client.ts";
import type { BridgeContent, BridgeToolResult } from "./mcp-bridge.ts";
import {
  boundToolOutput,
  classifyAgentNotice,
  describeNativeToolCall,
  extractToolUpdateOutput,
  isInternalMcpPlumbing,
  TurnUsageTracker,
  type ImageResolver,
  type NativeToolCallInfo,
} from "./protocol.ts";
import {
  AGY_STEP_END_EVENT,
  AGY_STEP_START_EVENT,
  normalizeStepStatus,
  parsePlanTodos,
  TODO_WRITE_EVENT,
  type AgySessionEventType,
  type AgyStepEndPayload,
  type AgyStepStartPayload,
  type AgyStepStatus,
} from "./step-events.ts";

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

export function deferred<T>(): Deferred<T> {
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

export interface ParkedCall {
  readonly id: ToolCallId;
  readonly name: string;
  readonly argumentsJson: string;
  readonly result: Deferred<BridgeToolResult>;
  /** Set when `agy` drops the MCP HTTP connection before DSH delivers the tool result. */
  disconnected: boolean;
}

type TurnEvent =
  | { kind: "thought"; text: string }
  | { kind: "text"; text: string }
  | { kind: "usage"; update: AcpSessionUpdate }
  | { kind: "park"; call: ParkedCall }
  | { kind: "done"; result: AcpPromptResult }
  | { kind: "error"; error: Error };

const TERMINAL_TOOL_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "refused",
  "cancelled",
  "canceled",
  "error",
]);

function shortenMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const keepTail = Math.max(24, Math.floor(max * 0.55));
  const keepHead = Math.max(12, max - keepTail - 1);
  return `${text.slice(0, keepHead)}…${text.slice(text.length - keepTail)}`;
}

function formatMarkdownTrace(info: NativeToolCallInfo): string {
  const { tool, command, detail } = info.detail;
  const body = command ?? detail;
  if (body !== undefined && body.length > 0) {
    const clean = body.replace(/\s+/gu, " ").trim();
    const clipped =
      command !== undefined
        ? clean.length > 140
          ? `${clean.slice(0, 139)}…`
          : clean
        : shortenMiddle(clean, 96);
    return `\n\n- \`${tool}\` \`${clipped.replace(/`/g, "'")}\`\n\n`;
  }
  return `\n\n- \`${tool}\`\n\n`;
}

export interface AcpTurnOptions {
  readonly turnTag: string;
  readonly sessionCwd: string | undefined;
  /** Append durable plugin session records (`plugin:llm-agy-acp/step-*`) and `todo/write` events for conversation rendering. */
  readonly emitSessionEvent?:
    | ((type: AgySessionEventType, data: Record<string, unknown>) => void)
    | undefined;
  /** Fallback reasoning trace when `emitSessionEvent` is unavailable (e.g. standalone headless usage). */
  readonly traceNativeTools: boolean;
  /**
   * Maximum time (ms) to stay parked inside an open MCP HTTP `tools/call`
   * before proactively detaching to await DSH's tool result out-of-band.
   */
  readonly mcpParkTimeoutMs?: number | undefined;
  /** Invoked at most once when DSH aborts or prematurely closes this turn. */
  readonly onCancel?: (() => void) | undefined;
  /**
   * Invoked when parked MCP calls lose their HTTP wait (disconnect, proactive
   * pre-timeout, or premature ACP prompt settlement) before DSH delivers results.
   */
  readonly onParkedDetach?:
    | ((pending: readonly ParkedCall[], reason: string, options: { proactive: boolean }) => void)
    | undefined;
}

export class AcpTurn {
  private readonly events = new AsyncQueue<TurnEvent>();
  /** Supplemental MCP calls handed to DSH whose tool results have not returned yet. */
  readonly pendingCalls = new Map<string, ParkedCall>();
  /** All unsettled MCP calls created by `park()`, including ones still queued or coalescing. */
  private readonly unsettledCalls = new Set<ParkedCall>();
  /** Native calls waiting for rich `rawInput` / `locations` before emitting a step event or trace. */
  private readonly pendingDescriptions = new Map<string, NativeToolCallInfo>();
  /** Running `agy/step` ids keyed by ACP `toolCallId`, awaiting terminal settlement. */
  private readonly openStepIds = new Map<string, string>();
  /** ACP `toolCallId`s already emitted as a step event or trace. */
  private readonly emittedToolIds = new Set<string>();
  /** ACP `toolCallId`s identified as internal MCP plumbing (filtered across follow-up updates). */
  private readonly ignoredToolIds = new Set<string>();
  private nextCallSeq = 0;
  private nextStepSeq = 0;
  private noticeHold = "";
  private readonly usageTracker = new TurnUsageTracker();
  private observedToolCalls = 0;
  private cancelNotified = false;
  private parkTimer: ReturnType<typeof setTimeout> | undefined;
  private watchedSignal: AbortSignal | undefined;
  private watchedAbortHandler: (() => void) | undefined;
  finished = false;
  abandoned = false;
  /** Set when detached because a parked MCP call disconnected or reached pre-timeout. */
  detachedForDeferred = false;
  produced = false;

  constructor(private readonly options: AcpTurnOptions) {}

  hasPendingDshResults(): boolean {
    return this.pendingCalls.size > 0;
  }

  /**
   * Bind the DSH turn's `AbortSignal` across the entire lifetime of this ACP
   * turn (including while suspended at `yield` or parked awaiting DSH tool
   * execution) so stopping DSH immediately forwards `session/cancel` to `agy`.
   */
  watchSignal(signal: AbortSignal | undefined): void {
    if (signal === this.watchedSignal) return;
    this.unwatchSignal();
    if (signal === undefined || this.abandoned || this.finished) return;
    if (signal.aborted) {
      this.cancel(new LlmError("Request aborted", "ABORTED"));
      return;
    }
    const onAbort = (): void => {
      this.cancel(new LlmError("Request aborted", "ABORTED"));
    };
    this.watchedSignal = signal;
    this.watchedAbortHandler = onAbort;
    signal.addEventListener("abort", onAbort, { once: true });
  }

  private unwatchSignal(): void {
    if (this.watchedSignal !== undefined && this.watchedAbortHandler !== undefined) {
      this.watchedSignal.removeEventListener("abort", this.watchedAbortHandler);
    }
    this.watchedSignal = undefined;
    this.watchedAbortHandler = undefined;
  }

  /** Idempotently notify `agy` (`session/cancel`) and abandon the local turn. */
  cancel(reason: Error = new LlmError("Request aborted", "ABORTED")): void {
    if (!this.cancelNotified && !this.finished) {
      this.cancelNotified = true;
      this.options.onCancel?.();
    }
    this.abandon(reason);
  }

  onUpdate(update: AcpSessionUpdate): void {
    if (this.abandoned) return;

    if (update.sessionUpdate === "usage_update") {
      this.events.push({ kind: "usage", update });
      return;
    }

    if (update.sessionUpdate === "plan") {
      const todos = parsePlanTodos(update);
      if (todos !== undefined && this.options.emitSessionEvent !== undefined) {
        this.options.emitSessionEvent(TODO_WRITE_EVENT, { todos });
      }
      return;
    }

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
        this.ingestMessageText(text);
      }
      return;
    }

    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
      this.handleNativeToolUpdate(update);
    }
  }

  park(name: string, args: Record<string, unknown>): ParkedCall {
    this.flushNoticeHold(false);
    this.flushPendingDescriptions();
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

  /**
   * Called when `agy` closes a parked MCP HTTP `tools/call` response before DSH
   * delivers the tool result (e.g. `agy`'s 3-minute MCP client timeout).
   */
  markCallDisconnected(call: ParkedCall): void {
    call.disconnected = true;
    this.unsettledCalls.delete(call);
    if (this.abandoned || this.finished) return;
    if (this.pendingCalls.has(call.id)) {
      this.detachForDeferredResults(
        `MCP client disconnected while awaiting DSH tool "${call.name}"`,
        false,
      );
    }
  }

  /** Reject any still-open parked MCP HTTP calls held by this turn. */
  rejectUnsettled(reason: Error): void {
    for (const call of this.unsettledCalls) {
      call.result.reject(reason);
    }
    this.unsettledCalls.clear();
  }

  pushDone(result: AcpPromptResult): void {
    if (this.abandoned) return;
    if (this.hasPendingDshResults()) {
      // `agy` settled `session/prompt` while DSH is still executing parked MCP
      // calls; discard any stale post-timeout output and hand the calls off for
      // deferred delivery once DSH finishes.
      this.detachForDeferredResults(
        `ACP prompt ended (${result.stopReason}) while awaiting parked DSH tool result`,
        false,
      );
      return;
    }
    this.clearParkTimer();
    this.unwatchSignal();
    this.flushPendingDescriptions();
    this.flushNoticeHold(true);
    const status = result.stopReason === "cancelled" ? "cancelled" : "completed";
    this.settleAllOpenSteps(status);
    this.events.push({ kind: "done", result });
  }

  pushError(error: Error): void {
    if (this.abandoned) return;
    if (this.hasPendingDshResults()) {
      this.detachForDeferredResults(
        `ACP prompt failed (${error.message}) while awaiting parked DSH tool result`,
        false,
      );
      return;
    }
    this.clearParkTimer();
    this.unwatchSignal();
    this.settleAllOpenSteps("failed", error.message);
    this.events.push({ kind: "error", error });
  }

  abandon(reason: Error): void {
    if (this.abandoned) return;
    this.abandoned = true;
    this.finished = true;
    this.clearParkTimer();
    this.unwatchSignal();
    this.rejectUnsettled(reason);
    this.pendingCalls.clear();
    this.settleAllOpenSteps("cancelled", reason.message);
    this.events.push({ kind: "error", error: reason });
  }

  private clearParkTimer(): void {
    if (this.parkTimer !== undefined) {
      clearTimeout(this.parkTimer);
      this.parkTimer = undefined;
    }
  }

  private armParkTimer(): void {
    this.clearParkTimer();
    const timeoutMs = this.options.mcpParkTimeoutMs;
    if (timeoutMs === undefined || timeoutMs <= 0) return;
    this.parkTimer = setTimeout(() => {
      this.parkTimer = undefined;
      if (this.abandoned || this.finished || !this.hasPendingDshResults()) return;
      this.detachForDeferredResults(
        `parked MCP wait reached ${timeoutMs}ms pre-timeout limit`,
        true,
      );
    }, timeoutMs);
    this.parkTimer.unref?.();
  }

  private detachForDeferredResults(reason: string, proactive: boolean): void {
    if (this.abandoned || this.finished) return;
    const pending = [...this.pendingCalls.values()];
    if (pending.length === 0) return;
    this.detachedForDeferred = true;
    this.abandoned = true;
    this.finished = true;
    this.clearParkTimer();
    this.unwatchSignal();
    this.pendingCalls.clear();
    this.settleAllOpenSteps("cancelled", reason);
    this.options.onParkedDetach?.(pending, reason, { proactive });
    if (!proactive) {
      this.rejectUnsettled(new LlmError(reason, "ABORTED"));
    }
  }

  /** Deliver DSH `role: 'tool'` results for parked MCP calls. */
  async deliverToolResults(
    messages: readonly RequestMessage[],
    imageResolver: ImageResolver | undefined,
  ): Promise<readonly ToolCallId[]> {
    if (!this.hasPendingDshResults() || this.abandoned || this.finished) return [];
    this.clearParkTimer();

    const matchedMcp: Array<{
      call: ParkedCall;
      message: Extract<RequestMessage, { role: "tool" }>;
    }> = [];
    for (const msg of messages) {
      if (msg.role !== "tool") continue;
      const mcpCall = this.pendingCalls.get(msg.toolCallId);
      if (mcpCall !== undefined && !mcpCall.disconnected) {
        matchedMcp.push({ call: mcpCall, message: msg });
      }
    }

    if (matchedMcp.length === 0) return [];

    const resolvedPayloads: Array<{ call: ParkedCall; result: BridgeToolResult }> = [];
    for (const { call, message } of matchedMcp) {
      const content: BridgeContent[] = [];
      const textParts: string[] = [];
      for (const block of message.content) {
        if (block.type === "text" && block.text.length > 0) {
          textParts.push(block.text);
        } else if (block.type === "image" && !block.offloaded && imageResolver !== undefined) {
          const resolved = await imageResolver(block);
          if (resolved !== undefined) {
            content.push({ type: "image", data: resolved.data, mimeType: resolved.mimeType });
          }
        }
      }
      if (textParts.length > 0 || content.length === 0) {
        content.unshift({ type: "text", text: boundToolOutput(textParts.join("\n")) });
      }
      resolvedPayloads.push({
        call,
        result: {
          content,
          ...(message.isError === true ? { isError: true } : {}),
        },
      });
    }

    // Re-check after awaiting async image reads: the parked MCP call may have
    // disconnected or detached in the meantime.
    if (this.abandoned || this.finished) return [];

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

  /** Pump one DSH step until MCP tool calls park, the turn completes, or abort fires. */
  async *pumpStep(options: {
    signal?: AbortSignal | undefined;
    parkSettleMs: number;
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
          this.cancel(new LlmError("Request aborted", "ABORTED"));
          stepSettled = true;
          yield {
            type: "finish",
            reason: { kind: "aborted", failure: { code: "ABORTED", message: "Request aborted" } },
          };
          return;
        }

        if (event.kind === "usage") {
          this.usageTracker.observeUpdate(event.update);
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
          const mcpBatch: ParkedCall[] = [event.call];

          if (options.parkSettleMs > 0) {
            await sleep(options.parkSettleMs, options.signal);
            if (isAborted(options.signal) || this.abandoned) {
              yield* closeActiveBlock();
              this.cancel(new LlmError("Request aborted", "ABORTED"));
              stepSettled = true;
              yield {
                type: "finish",
                reason: {
                  kind: "aborted",
                  failure: { code: "ABORTED", message: "Request aborted" },
                },
              };
              return;
            }
            while (this.events.peek()?.kind === "park") {
              const next = this.events.shift()!;
              if (next.kind === "park") mcpBatch.push(next.call);
            }
          }

          const liveBatch = mcpBatch.filter((call) => !call.disconnected);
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

          const stepUsage: TokenUsage | undefined = this.usageTracker.takeStepUsage();
          if (stepUsage !== undefined) {
            yield { type: "usage", usage: stepUsage };
          }
          if (!this.abandoned && !this.finished) {
            this.armParkTimer();
          }
          stepSettled = true;
          yield { type: "finish", reason: { kind: "tool-calls" } };
          return;
        }

        if (event.kind === "error") {
          yield* closeActiveBlock();
          this.finished = true;
          this.unwatchSignal();
          stepSettled = true;
          throw event.error;
        }

        if (event.kind === "done") {
          yield* closeActiveBlock();
          this.finished = true;
          this.unwatchSignal();
          const usage: TokenUsage | undefined = this.usageTracker.takeStepUsage(
            event.result.usage,
            {
              internalCalls: this.observedToolCalls + 1,
            },
          );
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
      if ((!stepSettled || options.signal?.aborted === true) && !this.finished) {
        this.cancel(new LlmError("Request aborted", "ABORTED"));
      }
    }
  }

  private handleNativeToolUpdate(update: AcpSessionUpdate): void {
    const acpId =
      typeof update.toolCallId === "string" && update.toolCallId.length > 0
        ? update.toolCallId
        : undefined;
    if (acpId === undefined) return;
    if (this.ignoredToolIds.has(acpId) || isInternalMcpPlumbing(update)) {
      this.ignoredToolIds.add(acpId);
      this.pendingDescriptions.delete(acpId);
      return;
    }

    const status = typeof update.status === "string" ? update.status.toLowerCase() : undefined;
    const isTerminal = status !== undefined && TERMINAL_TOOL_STATUSES.has(status);

    if (!this.emittedToolIds.has(acpId)) {
      const incoming = describeNativeToolCall(update, this.options.sessionCwd);
      const existing = this.pendingDescriptions.get(acpId);
      const merged = mergeToolCallInfo(existing, incoming);
      if (merged !== undefined) {
        if (merged.hasRichDetail || isTerminal) {
          this.pendingDescriptions.delete(acpId);
          this.emitNativeTool(acpId, merged, isTerminal ? status : undefined, update);
        } else {
          this.pendingDescriptions.set(acpId, merged);
        }
      }
      return;
    }

    if (isTerminal) {
      const stepId = this.openStepIds.get(acpId);
      if (stepId !== undefined && this.options.emitSessionEvent !== undefined) {
        this.openStepIds.delete(acpId);
        const extracted = extractToolUpdateOutput(update);
        const enriched = describeNativeToolCall(update, this.options.sessionCwd)?.detail;
        const payload: AgyStepEndPayload = {
          stepId,
          status: normalizeStepStatus(status),
          ...(enriched?.title !== undefined ? { title: enriched.title } : {}),
          ...(enriched?.detail !== undefined ? { detail: enriched.detail } : {}),
          ...(enriched?.command !== undefined ? { command: enriched.command } : {}),
          ...(enriched?.cwd !== undefined ? { cwd: enriched.cwd } : {}),
          ...(enriched?.path !== undefined ? { path: enriched.path } : {}),
          ...(enriched?.line !== undefined ? { line: enriched.line } : {}),
          ...(enriched?.diff !== undefined ? { diff: enriched.diff } : {}),
          ...(enriched?.diffs !== undefined ? { diffs: enriched.diffs } : {}),
          ...(extracted.output !== undefined ? { output: extracted.output } : {}),
          ...(extracted.exitCode !== undefined ? { exitCode: extracted.exitCode } : {}),
        };
        this.options.emitSessionEvent(
          AGY_STEP_END_EVENT,
          payload as unknown as Record<string, unknown>,
        );
      }
    }
  }

  private emitNativeTool(
    acpId: string,
    info: NativeToolCallInfo,
    terminalStatus: string | undefined,
    update: AcpSessionUpdate,
  ): void {
    this.emittedToolIds.add(acpId);
    this.observedToolCalls += 1;
    this.flushNoticeHold(false);

    if (this.options.emitSessionEvent !== undefined) {
      const stepId = `agy_step_${this.options.turnTag}_${++this.nextStepSeq}`;
      const status: AgyStepStatus =
        terminalStatus !== undefined ? normalizeStepStatus(terminalStatus) : "running";
      const extracted = terminalStatus !== undefined ? extractToolUpdateOutput(update) : {};
      const payload: AgyStepStartPayload = {
        stepId,
        ...info.detail,
        status,
        ...(extracted.output !== undefined ? { output: extracted.output } : {}),
        ...(extracted.exitCode !== undefined ? { exitCode: extracted.exitCode } : {}),
      };
      if (status === "running") {
        this.openStepIds.set(acpId, stepId);
      }
      this.options.emitSessionEvent(
        AGY_STEP_START_EVENT,
        payload as unknown as Record<string, unknown>,
      );
      return;
    }

    if (this.options.traceNativeTools) {
      this.events.push({ kind: "thought", text: formatMarkdownTrace(info) });
    }
  }

  private flushPendingDescriptions(): void {
    for (const [acpId, info] of this.pendingDescriptions) {
      this.pendingDescriptions.delete(acpId);
      if (!this.emittedToolIds.has(acpId)) {
        this.emitNativeTool(acpId, info, undefined, {
          sessionUpdate: "tool_call",
          toolCallId: acpId,
        });
      }
    }
  }

  private settleAllOpenSteps(
    status: Exclude<AgyStepStatus, "running">,
    errorMessage?: string,
  ): void {
    if (this.options.emitSessionEvent === undefined || this.openStepIds.size === 0) {
      this.openStepIds.clear();
      return;
    }
    for (const stepId of this.openStepIds.values()) {
      const payload: AgyStepEndPayload = {
        stepId,
        status,
        ...(errorMessage !== undefined && status !== "completed" ? { output: errorMessage } : {}),
      };
      this.options.emitSessionEvent(
        AGY_STEP_END_EVENT,
        payload as unknown as Record<string, unknown>,
      );
    }
    this.openStepIds.clear();
  }

  private ingestMessageText(chunk: string): void {
    const candidate = this.noticeHold + chunk;
    const verdict = classifyAgentNotice(candidate, false);
    switch (verdict.kind) {
      case "hold":
        this.noticeHold = candidate;
        return;
      case "drop":
        this.noticeHold = "";
        return;
      case "error":
        this.noticeHold = "";
        this.events.push({ kind: "error", error: new LlmError(verdict.message, verdict.code) });
        return;
      case "emit":
        this.noticeHold = "";
        this.events.push({ kind: "text", text: candidate });
        return;
    }
  }

  private flushNoticeHold(final: boolean): void {
    if (this.noticeHold.length === 0) return;
    const held = this.noticeHold;
    this.noticeHold = "";
    const verdict = classifyAgentNotice(held, final);
    if (verdict.kind === "drop") return;
    if (verdict.kind === "error") {
      this.events.push({ kind: "error", error: new LlmError(verdict.message, verdict.code) });
      return;
    }
    this.events.push({ kind: "text", text: held });
  }
}

function mergeToolCallInfo(
  existing: NativeToolCallInfo | undefined,
  incoming: NativeToolCallInfo | undefined,
): NativeToolCallInfo | undefined {
  if (existing === undefined) return incoming;
  if (incoming === undefined) return existing;
  return {
    hasRichDetail: existing.hasRichDetail || incoming.hasRichDetail,
    detail: {
      ...existing.detail,
      ...incoming.detail,
      tool: incoming.detail.tool !== "builtin" ? incoming.detail.tool : existing.detail.tool,
    },
  };
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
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
