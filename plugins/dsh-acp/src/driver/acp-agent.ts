/**
 * First-class `AcpAgent` implementing DSH's `Agent` contract directly over an
 * external ACP agent process.
 *
 * Unlike an `LlmAdapter` bridge, `AcpAgent`:
 * - Lets the external ACP agent own its own tool loop, system prompt, and
 *   reasoning/execution cycle.
 * - Projects ACP semantic updates directly onto standard DSH Session events
 *   (`turn/*`, `step/*`, `user/message`, `assistant/message` + `agent/assistant-stream`,
 *   `tool/call`, `tool/result`, `todo/write`, `approval/asked|decided`).
 * - Exposes live ACP `configOptions` and native `session/request_permission`
 *   prompts to DSH's browser UI via `AcpAgentHost`.
 */

import { randomUUID } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";
import {
  agentEvents,
  type Agent,
  type AgentCancelCause,
  type AgentEventDispatch,
  type AgentOptions,
  type AgentPauseId,
  type AgentStatus,
  type CancelOptions,
  type InboxTarget,
  type Model,
  type ModelSelection,
} from "@deepseek-ai/dsh-agent";
import { brandString } from "@deepseek-ai/dsh-brand";
import {
  createToolResultMessage,
  errorChain,
  LlmError,
  ToolCallId,
  type ContentBlock,
  type TokenUsage,
} from "@deepseek-ai/dsh-llm";
import { createScope, type Scope } from "@deepseek-ai/dsh-scope";
import type { Session, SessionId, TurnEndReason, UserMessage } from "@deepseek-ai/dsh-session";
import type {} from "@deepseek-ai/dsh-tool-todo";
import type { ApprovalRequestId } from "@deepseek-ai/dsh-user-approval";
import type { JsonValue } from "@deepseek-ai/dsh-util-values";
import { normalizeSessionOptions, type RawSessionOptionsSource } from "../capabilities.ts";
import type {
  AcpClient,
  AcpScopedPermissionRequest,
  AcpSessionHandle,
} from "../protocol/client.ts";
import {
  ACP_TOOL_NAME,
  presetIdForAcpAgent,
  type AcpCapabilitySnapshot,
  type AcpOptionDescriptor,
  type AcpPendingPermission,
  type AcpPermissionOutcome,
  type AcpSessionSnapshot,
  type AcpToolMeta,
} from "../shared.ts";
import type { AcpAgentRegistration, AcpSessionUpdate } from "../types.ts";
import { AcpInbox, type InboxProjectionLike } from "./inbox.ts";
import { AcpStreamAttempt } from "./stream-attempt.ts";
import { mergeToolUpdate, normalizePlanEntries, normalizeUsage } from "./tool-mapper.ts";

export interface ImageAttachmentReader {
  readImage(
    block: Extract<ContentBlock, { type: "image" }>,
  ): Promise<{ readonly data: string; readonly mimeType: string } | undefined>;
}

export interface AcpAgentHost {
  resolveRegistration(agentId: string): AcpAgentRegistration | undefined;
  acquireClient(agentId: string, cwd: string, signal?: AbortSignal): Promise<AcpClient>;
  releaseClient(agentId: string, client: AcpClient): Promise<void>;
  readSavedBinding(sessionId: string):
    | {
        readonly agentId: string;
        readonly acpSessionId?: string | undefined;
        readonly selectedOptions: Readonly<Record<string, string>>;
      }
    | undefined;
  saveBinding(
    sessionId: string,
    binding: {
      readonly agentId: string;
      readonly acpSessionId?: string;
      readonly selectedOptions: Readonly<Record<string, string>>;
    },
  ): Promise<void>;
  readCachedCapabilities(agentId: string): AcpCapabilitySnapshot | undefined;
  saveCapabilities(agentId: string, snapshot: AcpCapabilitySnapshot): Promise<void>;
  readImage?: ImageAttachmentReader["readImage"] | undefined;
  readonly sessionTimeoutMs: number;
  readonly cancelGraceMs: number;
  onSnapshotChanged(sessionId: string): void;
  logWarn(message: string): void;
}

type Phase =
  | { readonly kind: "idle"; readonly lastTurn: number }
  | {
      readonly kind: "maintenance";
      readonly abort: AbortController;
      readonly lastTurn: number;
      wakeRequested: boolean;
    }
  | {
      readonly kind: "running";
      abort: AbortController;
      turn: number;
      step: number;
      wakeRequested: boolean;
    };

interface PendingPermissionEntry {
  readonly record: AcpPendingPermission;
  readonly pauseId: AgentPauseId;
  readonly resolve: (outcome: AcpPermissionOutcome) => void;
}

interface TrackedToolCall {
  readonly dshCallId: ToolCallId;
  meta: AcpToolMeta;
  settled: boolean;
}

function abortedCancelCause(signal: AbortSignal): AgentCancelCause | undefined {
  if (!signal.aborted) return undefined;
  const cause = signal.reason as AgentCancelCause | undefined;
  if (cause === undefined || typeof cause !== "object") return { kind: "user" };
  switch (cause.kind) {
    case "user":
    case "parent":
    case "disposed":
      return { kind: cause.kind };
    case "hook":
      return { kind: "hook", reason: cause.reason };
    default:
      return { kind: "user" };
  }
}

function extractTextFromBlocks(blocks: readonly ContentBlock[]): string {
  return blocks
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function buildCompactHistoryPrefix(
  session: Session,
  excludeIds: ReadonlySet<string>,
): string | undefined {
  const lines: string[] = [];
  let bytes = 0;
  const MAX_BYTES = 24_000;
  for (const event of session.snapshotEvents()) {
    if (event.type === "user/message") {
      if (excludeIds.has(event.data.id)) continue;
      if ((event.data.source.kind as string) === "runtime-context") continue;
      const text = extractTextFromBlocks(event.data.content).trim();
      if (text.length === 0) continue;
      const entry = `User: ${text}`;
      bytes += entry.length;
      lines.push(entry);
    } else if (event.type === "assistant/message") {
      const text = extractTextFromBlocks(event.data.message.content).trim();
      if (text.length === 0) continue;
      const entry = `Assistant: ${text}`;
      bytes += entry.length;
      lines.push(entry);
    }
    while (bytes > MAX_BYTES && lines.length > 2) {
      bytes -= lines.shift()!.length;
    }
  }
  if (lines.length === 0) return undefined;
  return [
    "<conversation_history>",
    "Previous conversation context from this session (the prior ACP runtime is no longer attached):",
    ...lines,
    "</conversation_history>",
    "",
  ].join("\n");
}

function asJsonMeta(meta: AcpToolMeta): JsonValue {
  return { acp: meta as unknown as JsonValue };
}

export class AcpAgent implements Agent {
  readonly scope: Scope;
  readonly ctx: Context;
  readonly inbox: AcpInbox;
  readonly model: Model;

  private readonly dispatch: AgentEventDispatch;
  private phase: Phase;
  private activityDone: Promise<void> = Promise.resolve();
  private assistantRevision = 0;
  private assistantAttemptCounter = 0;

  private agentId: string;
  private client: AcpClient | undefined;
  private acpSession: AcpSessionHandle | undefined;
  private optionsList: AcpOptionDescriptor[] = [];
  private selectedOptions: Record<string, string> = {};
  private lastError: string | undefined;
  private readonly pendingPermissions = new Map<string, PendingPermissionEntry>();
  private activeTurnHandler: ((update: AcpSessionUpdate) => void) | undefined;

  constructor(
    private readonly hostCtx: Context,
    readonly id: SessionId,
    readonly options: AgentOptions,
    readonly session: Session,
    initialAgentId: string,
    readInbox: () => InboxProjectionLike,
    lastTurn: number,
    private readonly lifetimeSignal: AbortSignal,
    private readonly host: AcpAgentHost,
  ) {
    this.agentId = initialAgentId;
    this.dispatch = agentEvents(hostCtx, this);
    this.scope = createScope(hostCtx, this);
    this.ctx = this.scope.ctx;
    this.inbox = new AcpInbox(readInbox, session, this.dispatch);
    this.phase = { kind: "idle", lastTurn };

    // Return `undefined` from `model.current()` so DSH's SessionController does
    // not validate ACP sessions against `ctx.llm` routes. ACP model and option
    // selection are owned natively via `ctx.acp.setSessionConfigOption`.
    this.model = {
      current: (): Readonly<ModelSelection> | undefined => undefined,
      select: (): void => undefined,
    };

    const saved = host.readSavedBinding(id);
    if (saved !== undefined && saved.agentId === initialAgentId) {
      this.selectedOptions = { ...saved.selectedOptions };
    }
    const cachedCaps = host.readCachedCapabilities(initialAgentId);
    if (cachedCaps !== undefined) {
      this.optionsList = this.applySavedOverrides(cachedCaps.options);
    }
  }

  get currentAgentId(): string {
    return this.agentId;
  }

  get status(): AgentStatus {
    return this.phase.kind === "idle" || this.phase.kind === "maintenance" ? "idle" : "running";
  }

  /** Switch to another ACP agent while the session is still blank and idle. */
  switchAgent(nextAgentId: string): boolean {
    if (this.phase.kind !== "idle" || this.phase.lastTurn > 0) return false;
    if (this.agentId === nextAgentId) return true;
    void this.detachAcpSession();
    this.agentId = nextAgentId;
    this.selectedOptions = {};
    this.lastError = undefined;
    const cachedCaps = this.host.readCachedCapabilities(nextAgentId);
    this.optionsList = cachedCaps ? [...cachedCaps.options] : [];
    this.host.onSnapshotChanged(this.id);
    return true;
  }

  snapshot(): AcpSessionSnapshot {
    const reg = this.host.resolveRegistration(this.agentId);
    const cachedCaps = this.host.readCachedCapabilities(this.agentId);
    const capabilities = this.buildLiveCapabilities() ?? cachedCaps;
    return {
      sessionId: this.id,
      isAcp: true,
      agentId: this.agentId,
      agentName: reg?.spec.name ?? this.agentId,
      presetId: presetIdForAcpAgent(this.agentId),
      connected: this.acpSession?.alive === true,
      ...(this.acpSession !== undefined ? { acpSessionId: this.acpSession.id } : {}),
      options: this.optionsList,
      pendingPermissions: [...this.pendingPermissions.values()].map((e) => e.record),
      ...(capabilities !== undefined ? { capabilities } : {}),
      ...(this.lastError !== undefined ? { error: this.lastError } : {}),
    };
  }

  async setConfigOption(configId: string, value: string): Promise<AcpSessionSnapshot> {
    this.selectedOptions[configId] = value;
    this.optionsList = this.optionsList.map((opt) =>
      opt.id === configId ? { ...opt, currentValue: value } : opt,
    );

    if (this.acpSession?.alive === true) {
      const updated = await this.acpSession.setConfigOption(configId, value);
      this.syncOptionsFromSource(updated);
    }
    await this.persistBinding();
    this.host.onSnapshotChanged(this.id);
    return this.snapshot();
  }

  answerPermission(requestId: string, outcome: AcpPermissionOutcome): boolean {
    const pending = this.pendingPermissions.get(requestId);
    if (pending === undefined) return false;
    this.pendingPermissions.delete(requestId);
    pending.resolve(outcome);
    this.host.onSnapshotChanged(this.id);
    return true;
  }

  send(message: UserMessage, target: InboxTarget, wakeup: boolean): void {
    const wakingAfterAbort =
      wakeup && this.phase.kind !== "idle" && this.phase.abort.signal.aborted;
    const resolvedTarget = wakingAfterAbort ? "next-turn" : target;
    this.inbox.splice(resolvedTarget, Infinity, 0, [message]);
    if (wakeup) this.wakeDriver(wakingAfterAbort);
  }

  followup(input: UserMessage): void {
    this.send(input, "next-turn", true);
  }

  steer(input: UserMessage): void {
    this.send(input, "next-step", true);
  }

  inject(input: UserMessage): void {
    this.send(input, "next-step", false);
  }

  wake(): void {
    if (!this.inbox.hasPending || this.lifetimeSignal.aborted) return;
    this.wakeDriver(this.phase.kind !== "idle" && this.phase.abort.signal.aborted);
  }

  cancel(cause: AgentCancelCause, options: CancelOptions = {}): void {
    try {
      if (!options.keepInbox) this.inbox.clear();
    } finally {
      this.cancelAllPendingPermissions();
      if (this.phase.kind !== "idle") {
        if (!options.keepInbox) this.phase.wakeRequested = false;
        this.phase.abort.abort(cause);
        this.acpSession?.cancel();
      }
    }
  }

  runMaintenance<T>(job: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.phase.kind !== "idle") {
      throw new Error(`agent "${this.id}" already has active work`);
    }
    const done = Promise.withResolvers<void>();
    const maintenance: Phase = {
      kind: "maintenance",
      abort: new AbortController(),
      lastTurn: this.phase.lastTurn,
      wakeRequested: false,
    };
    this.setPhase(maintenance);
    this.activityDone = done.promise;
    return (async () => {
      try {
        return await job(maintenance.abort.signal);
      } finally {
        this.setPhase({ kind: "idle", lastTurn: maintenance.lastTurn });
        const cause = abortedCancelCause(maintenance.abort.signal);
        if (cause?.kind !== "disposed" && maintenance.wakeRequested && this.inbox.hasPending) {
          this.wakeDriver();
        }
        done.resolve();
      }
    })();
  }

  async whenIdle(): Promise<void> {
    let activity: Promise<void>;
    do {
      await (activity = this.activityDone);
    } while (activity !== this.activityDone);
  }

  async shutdown(): Promise<void> {
    this.cancelAllPendingPermissions();
    await this.detachAcpSession();
  }

  private setPhase(next: Phase): void {
    const previousStatus = this.status;
    this.phase = next;
    if (this.status !== previousStatus) {
      this.dispatch.emit("agent/status", { status: this.status });
    }
  }

  private wakeDriver(wakeAfterAbort = false): void {
    if (this.lifetimeSignal.aborted) return;
    if (this.phase.kind !== "idle") {
      const reason = abortedCancelCause(this.phase.abort.signal);
      if (reason?.kind !== "disposed" && (this.phase.kind === "maintenance" || wakeAfterAbort)) {
        this.phase.wakeRequested = true;
      }
      return;
    }
    const driver = Promise.withResolvers<void>();
    this.activityDone = driver.promise;
    this.setPhase({
      kind: "running",
      abort: new AbortController(),
      turn: this.phase.lastTurn,
      step: 0,
      wakeRequested: false,
    });
    this.hostCtx.agents.withInitiator(this, () => this.kick()).then(driver.resolve, driver.reject);
  }

  private async kick(): Promise<void> {
    try {
      while (await this.runTurn()) {
        // Continue while queued turns remain.
      }
    } catch {
      // Turn errors are recorded on `turn/end` and emitted via `agent/error`.
    } finally {
      if (this.phase.kind === "running") {
        const { turn, wakeRequested } = this.phase;
        this.setPhase({ kind: "idle", lastTurn: turn });
        if (wakeRequested && this.inbox.hasPending) this.wakeDriver();
      }
    }
  }

  private async runTurn(): Promise<boolean> {
    if (this.phase.kind !== "running") return false;
    const phase = this.phase;
    const { signal } = phase.abort;
    signal.throwIfAborted();

    const turn = phase.turn + 1;
    this.session.append("turn/start", { turn });
    phase.turn = turn;

    let turnEnds: TurnEndReason = { kind: "completed" };
    const claimed = this.inbox.claim("next-turn", turn);
    if (claimed.length === 0) {
      this.session.append("turn/end", { turn, reason: { kind: "completed" } });
      return false;
    }

    const step = 1;
    phase.step = step;
    this.session.append("step/start", { turn, step });

    for (const msg of claimed) {
      this.session.append("user/message", msg, { surfaceOp: "append" });
    }

    const trackedTools = new Map<string, TrackedToolCall>();
    let currentAttempt: AcpStreamAttempt | undefined;
    let observedUsage: TokenUsage | undefined;
    let noticeError: LlmError | undefined;
    const reg = this.host.resolveRegistration(this.agentId);
    const dialect = reg?.dialect;
    const cwd = this.session.header.cwd ?? process.cwd();

    const ensureAttempt = (): AcpStreamAttempt => {
      if (currentAttempt === undefined || !currentAttempt.isOpen) {
        currentAttempt = new AcpStreamAttempt(
          this.id,
          ++this.assistantAttemptCounter,
          () => ++this.assistantRevision,
          turn,
          step,
          (frame) => this.dispatch.emit("agent/assistant-stream", { frame }),
        );
      }
      return currentAttempt;
    };

    const currentModelLabel = (): string => {
      const modelOpt = this.optionsList.find((o) => o.role === "model");
      return modelOpt?.currentValue ?? this.agentId;
    };

    const commitAttemptIfOpen = (opts?: {
      interrupted?: true | undefined;
      usage?: TokenUsage | undefined;
      finishKind?: "stop" | "max-tokens" | "aborted" | undefined;
    }): void => {
      if (currentAttempt === undefined || !currentAttempt.hasVisibleContent) {
        currentAttempt?.abandon();
        currentAttempt = undefined;
        return;
      }
      currentAttempt.commit({
        session: this.session,
        provider: `acp:${this.agentId}`,
        model: currentModelLabel(),
        ...(opts?.usage !== undefined ? { usage: opts.usage } : {}),
        ...(opts?.interrupted === true ? { interrupted: true } : {}),
        ...(opts?.finishKind !== undefined ? { finishKind: opts.finishKind } : {}),
      });
      currentAttempt = undefined;
    };

    const settleToolCall = (
      entry: TrackedToolCall,
      statusOverride?: AcpToolMeta["status"],
    ): void => {
      if (entry.settled) return;
      entry.settled = true;
      const finalMeta: AcpToolMeta =
        statusOverride !== undefined ? { ...entry.meta, status: statusOverride } : entry.meta;
      entry.meta = finalMeta;
      const isError = finalMeta.status === "failed" || finalMeta.status === "cancelled";
      const summaryText =
        finalMeta.output ??
        (isError
          ? `${finalMeta.tool} ${finalMeta.status}`
          : (finalMeta.title ?? `${finalMeta.tool} completed`));
      this.session.append(
        "tool/result",
        {
          turn,
          step,
          message: createToolResultMessage({
            callId: entry.dshCallId,
            content: [{ type: "text", text: summaryText }],
            isError,
          }),
          ...(isError
            ? {
                error: {
                  name: "AcpToolError",
                  code: finalMeta.status === "cancelled" ? "CANCELLED" : "TOOL_FAILED",
                  reason: summaryText.slice(0, 500),
                },
              }
            : {}),
          meta: asJsonMeta(finalMeta),
        },
        { surfaceOp: "append" },
      );
    };

    const processUpdate = (rawUpdate: AcpSessionUpdate): void => {
      const transformed = dialect?.transformUpdate ? dialect.transformUpdate(rawUpdate) : rawUpdate;
      if (transformed === undefined) return;
      const updates = Array.isArray(transformed) ? transformed : [transformed];

      for (const update of updates) {
        if (update.sessionUpdate === "usage_update") {
          const parsed = normalizeUsage(update.usage);
          if (parsed !== undefined) observedUsage = parsed;
          continue;
        }
        if (update.sessionUpdate === "plan") {
          const todos = normalizePlanEntries(update.entries);
          if (todos !== undefined) {
            this.session.append("todo/write", { todos });
          }
          continue;
        }
        if (update.sessionUpdate === "agent_thought_chunk") {
          const text =
            !Array.isArray(update.content) && update.content?.type === "text"
              ? update.content.text
              : undefined;
          if (typeof text === "string" && text.length > 0) {
            ensureAttempt().pushThought(text);
          }
          continue;
        }
        if (update.sessionUpdate === "agent_message_chunk") {
          const text =
            !Array.isArray(update.content) && update.content?.type === "text"
              ? update.content.text
              : undefined;
          if (typeof text === "string" && text.length > 0) {
            const classified = dialect?.classifyNotice?.(text);
            if (classified?.kind === "error") {
              noticeError = new LlmError(classified.message, classified.code);
              continue;
            }
            ensureAttempt().pushText(text);
          }
          continue;
        }
        if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") {
          const key =
            typeof update.toolCallId === "string" && update.toolCallId.length > 0
              ? update.toolCallId
              : `acp_${turn}_${trackedTools.size + 1}`;
          let entry = trackedTools.get(key);
          if (entry === undefined) {
            // Close any open assistant prose/reasoning segment before opening the
            // tool call so transcript ordering stays strictly chronological.
            commitAttemptIfOpen();
            const meta = mergeToolUpdate(undefined, update, cwd);
            const dshCallId = ToolCallId(`acp_${turn}_${trackedTools.size + 1}_${key.slice(-8)}`);
            entry = { dshCallId, meta, settled: false };
            trackedTools.set(key, entry);
            this.session.append("tool/call", {
              turn,
              step,
              callId: dshCallId,
              name: ACP_TOOL_NAME,
              arguments: JSON.stringify(meta),
            });
          } else {
            entry.meta = mergeToolUpdate(entry.meta, update, cwd);
          }
          if (
            entry.meta.status === "completed" ||
            entry.meta.status === "failed" ||
            entry.meta.status === "cancelled"
          ) {
            settleToolCall(entry);
          }
        }
      }
    };

    try {
      const { handle, freshSession } = await this.ensureAcpSession(cwd, signal);
      this.activeTurnHandler = processUpdate;

      const blocks = await this.buildPromptBlocks(claimed, freshSession, signal);
      const result = await handle.prompt(blocks, signal);

      if (noticeError !== undefined) throw noticeError;

      for (const entry of trackedTools.values()) {
        if (!entry.settled) {
          settleToolCall(entry, result.stopReason === "cancelled" ? "cancelled" : "completed");
        }
      }

      const finalUsage = normalizeUsage(result.usage) ?? observedUsage;
      if (result.stopReason === "cancelled" || signal.aborted) {
        commitAttemptIfOpen({ interrupted: true, usage: finalUsage, finishKind: "aborted" });
        turnEnds = { kind: "aborted", reason: abortedCancelCause(signal) ?? { kind: "user" } };
      } else {
        const finishKind = result.stopReason === "max_tokens" ? "max-tokens" : "stop";
        commitAttemptIfOpen({ usage: finalUsage, finishKind });
        turnEnds =
          result.stopReason === "max_tokens" ? { kind: "max-tokens" } : { kind: "completed" };
      }
      this.lastError = undefined;
    } catch (error) {
      const cause = abortedCancelCause(signal);
      for (const entry of trackedTools.values()) {
        if (!entry.settled) {
          settleToolCall(entry, cause !== undefined ? "cancelled" : "failed");
        }
      }
      if (cause !== undefined) {
        commitAttemptIfOpen({ interrupted: true, finishKind: "aborted" });
        turnEnds = { kind: "aborted", reason: cause };
      } else {
        currentAttempt?.abandon();
        currentAttempt = undefined;
        const message = error instanceof Error ? error.message : String(error);
        this.lastError = message;
        turnEnds = {
          kind: "error",
          error:
            error instanceof LlmError
              ? error.failure
              : { message: errorChain(error), code: "UNKNOWN" },
        };
        this.dispatch.emit("agent/error", { turn, step, error });
      }
    } finally {
      this.activeTurnHandler = undefined;
      this.cancelAllPendingPermissions();
      this.session.append("step/end", { turn, step });
      this.session.append("turn/end", { turn, reason: turnEnds });
      this.host.onSnapshotChanged(this.id);
    }

    if (!this.inbox.hasPending || turnEnds.kind === "aborted" || turnEnds.kind === "error") {
      return false;
    }
    phase.abort = new AbortController();
    phase.wakeRequested = false;
    phase.step = 0;
    return true;
  }

  private async ensureAcpSession(
    cwd: string,
    signal?: AbortSignal,
  ): Promise<{ readonly handle: AcpSessionHandle; readonly freshSession: boolean }> {
    if (this.acpSession?.alive === true) {
      return { handle: this.acpSession, freshSession: false };
    }
    const reg = this.host.resolveRegistration(this.agentId);
    if (reg === undefined) {
      throw new LlmError(`ACP agent "${this.agentId}" is not registered`, "NO_ADAPTER");
    }

    const client = await this.host.acquireClient(this.agentId, cwd, signal);
    this.client = client;

    const listener = {
      onUpdate: (update: AcpSessionUpdate) => {
        this.activeTurnHandler?.(update);
      },
      onOptionsChanged: (source: RawSessionOptionsSource) => {
        this.syncOptionsFromSource(source);
        this.host.onSnapshotChanged(this.id);
      },
      onPermission: (request: AcpScopedPermissionRequest) => this.handlePermissionRequest(request),
      onClosed: (error: Error) => {
        this.acpSession = undefined;
        this.lastError = error.message;
        this.cancelAllPendingPermissions();
        this.host.onSnapshotChanged(this.id);
      },
    };

    const baseParams = { cwd, mcpServers: [] as readonly unknown[] };
    const newParams = reg.dialect?.prepareNewSession
      ? reg.dialect.prepareNewSession(baseParams, { cwd, sessionId: this.id })
      : baseParams;

    const saved = this.host.readSavedBinding(this.id);
    let handle: AcpSessionHandle | undefined;
    let freshSession = true;

    if (
      saved?.agentId === this.agentId &&
      saved.acpSessionId !== undefined &&
      (client.supportsResumeSession || client.supportsLoadSession)
    ) {
      try {
        handle = await client.resumeSession(
          saved.acpSessionId,
          newParams,
          listener,
          this.host.sessionTimeoutMs,
          signal,
        );
        freshSession = false;
      } catch (error) {
        this.host.logWarn(
          `dsh-acp: failed to resume remote ACP session ${saved.acpSessionId}, opening fresh session: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    if (handle === undefined) {
      handle = await client.openSession(newParams, listener, this.host.sessionTimeoutMs, signal);
      freshSession = true;
    }

    const pendingUserSelections = { ...this.selectedOptions };

    this.acpSession = handle;
    this.syncOptionsFromSource(handle.optionsSource);

    // Apply preferred defaults first, then user-chosen session overrides.
    const desired: Record<string, string> = {};
    if (reg.spec.defaultOptions !== undefined) {
      for (const opt of this.optionsList) {
        const byId = reg.spec.defaultOptions[opt.id];
        const byRole = reg.spec.defaultOptions[opt.role];
        const target = byId ?? byRole;
        if (target !== undefined && opt.options.some((c) => c.value === target)) {
          desired[opt.id] = target;
        }
      }
    }
    for (const [k, v] of Object.entries(pendingUserSelections)) {
      desired[k] = v;
    }
    for (const [configId, value] of Object.entries(desired)) {
      const current = this.optionsList.find((o) => o.id === configId);
      if (current === undefined || current.currentValue === value) continue;
      if (current.options.length > 0 && !current.options.some((o) => o.value === value)) continue;
      try {
        const updated = await handle.setConfigOption(configId, value, signal);
        this.syncOptionsFromSource(updated);
      } catch (error) {
        this.host.logWarn(
          `dsh-acp: failed to apply option ${configId}=${value}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    const caps = this.buildLiveCapabilities();
    if (caps !== undefined) {
      void this.host.saveCapabilities(this.agentId, caps);
    }
    await this.persistBinding();
    this.host.onSnapshotChanged(this.id);
    return { handle, freshSession };
  }

  private async buildPromptBlocks(
    claimed: readonly UserMessage[],
    freshSession: boolean,
    signal?: AbortSignal,
  ): Promise<unknown[]> {
    const blocks: unknown[] = [];
    if (freshSession) {
      const claimedIds = new Set<string>(claimed.map((m) => m.id));
      const historyPrefix = buildCompactHistoryPrefix(this.session, claimedIds);
      if (historyPrefix !== undefined) {
        blocks.push({ type: "text", text: historyPrefix });
      }
    }

    const canSendImages =
      this.client?.supportsImageInput === true && this.host.readImage !== undefined;
    for (const message of claimed) {
      for (const part of message.content) {
        signal?.throwIfAborted();
        if (part.type === "text") {
          if (part.text.length > 0) blocks.push({ type: "text", text: part.text });
        } else if (part.type === "image") {
          if (canSendImages && this.host.readImage !== undefined) {
            const resolved = await this.host.readImage(part);
            if (resolved !== undefined) {
              blocks.push({ type: "image", data: resolved.data, mimeType: resolved.mimeType });
              continue;
            }
          }
          blocks.push({
            type: "text",
            text: `[Image attachment omitted: ACP agent "${this.agentId}" does not accept image blocks]`,
          });
        } else if (part.type === "file") {
          const ref = (part as { file?: { name?: string; path?: string } }).file;
          const label = ref?.path ?? ref?.name ?? "file";
          blocks.push({ type: "text", text: `[Attached file: ${label}]` });
        }
      }
    }
    if (blocks.length === 0) {
      blocks.push({ type: "text", text: "" });
    }
    return blocks;
  }

  private handlePermissionRequest(
    request: AcpScopedPermissionRequest,
  ): Promise<AcpPermissionOutcome> {
    if (this.phase.kind !== "running" || this.phase.abort.signal.aborted) {
      return Promise.resolve({ outcome: "cancelled" });
    }
    const requestId = `perm_${randomUUID()}`;
    const pauseId = brandString<AgentPauseId>(`acp_perm_${requestId}`);
    const tc = request.toolCall;
    const rawInput =
      tc?.rawInput !== null && typeof tc?.rawInput === "object"
        ? (tc.rawInput as Record<string, unknown>)
        : undefined;
    const command =
      typeof rawInput?.command === "string"
        ? rawInput.command
        : typeof rawInput?.cmd === "string"
          ? rawInput.cmd
          : undefined;
    const path =
      typeof tc?.locations?.[0]?.path === "string"
        ? tc.locations[0].path
        : typeof rawInput?.path === "string"
          ? rawInput.path
          : typeof rawInput?.file_path === "string"
            ? rawInput.file_path
            : undefined;
    const toolName = tc?.name ?? tc?.kind ?? "acp_tool";
    const title = tc?.title ?? command ?? path ?? toolName;

    const record: AcpPendingPermission = {
      requestId,
      sessionId: this.id,
      ...(tc?.toolCallId !== undefined ? { toolCallId: tc.toolCallId } : {}),
      toolName,
      title,
      ...(tc?.kind !== undefined ? { kind: tc.kind } : {}),
      ...(command !== undefined ? { command } : {}),
      ...(path !== undefined ? { path } : {}),
      options: request.options,
      createdAt: Date.now(),
    };

    try {
      this.session.append("approval/asked", {
        id: brandString<ApprovalRequestId>(requestId),
        toolName,
        reason: title,
      });
    } catch {
      // Best-effort audit when session is closing.
    }
    this.dispatch.emit("agent/paused", { id: pauseId });

    return new Promise<AcpPermissionOutcome>((resolve) => {
      let settled = false;
      const finish = (outcome: AcpPermissionOutcome, cancelled: boolean): void => {
        if (settled) return;
        settled = true;
        this.pendingPermissions.delete(requestId);
        const auditOutcome =
          outcome.outcome === "selected"
            ? request.options
                .find((o) => o.optionId === outcome.optionId)
                ?.kind.startsWith("reject")
              ? "rejected"
              : "allowed-once"
            : "cancelled";
        try {
          this.session.append("approval/decided", {
            id: brandString<ApprovalRequestId>(requestId),
            outcome: auditOutcome,
          });
        } catch {
          // Best-effort audit.
        }
        this.dispatch.emit("agent/resumed", {
          id: pauseId,
          ...(cancelled ? { cancelled: true } : {}),
        });
        this.host.onSnapshotChanged(this.id);
        resolve(outcome);
      };

      const entry: PendingPermissionEntry = {
        record,
        pauseId,
        resolve: (outcome) => finish(outcome, outcome.outcome === "cancelled"),
      };
      this.pendingPermissions.set(requestId, entry);
      this.host.onSnapshotChanged(this.id);

      const signal = this.phase.kind === "running" ? this.phase.abort.signal : undefined;
      if (signal !== undefined) {
        const onAbort = (): void => finish({ outcome: "cancelled" }, true);
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
    });
  }

  private cancelAllPendingPermissions(): void {
    for (const entry of Array.from(this.pendingPermissions.values())) {
      entry.resolve({ outcome: "cancelled" });
    }
    this.pendingPermissions.clear();
  }

  private syncOptionsFromSource(source: RawSessionOptionsSource): void {
    const reg = this.host.resolveRegistration(this.agentId);
    const normalized = normalizeSessionOptions(source, reg?.dialect);
    this.optionsList = normalized;
    for (const opt of normalized) {
      if (opt.currentValue !== undefined) {
        this.selectedOptions[opt.id] = opt.currentValue;
      }
    }
  }

  private applySavedOverrides(options: readonly AcpOptionDescriptor[]): AcpOptionDescriptor[] {
    return options.map((opt) => {
      const saved = this.selectedOptions[opt.id];
      return saved !== undefined ? { ...opt, currentValue: saved } : opt;
    });
  }

  private buildLiveCapabilities(): AcpCapabilitySnapshot | undefined {
    const client = this.client;
    if (client === undefined || client.initializeResult === undefined) return undefined;
    return {
      protocolVersion: client.protocolVersion,
      ...(client.initializeResult.agentInfo !== undefined
        ? { agentInfo: client.initializeResult.agentInfo }
        : {}),
      loadSession: client.supportsLoadSession,
      resumeSession: client.supportsResumeSession,
      imageInput: client.supportsImageInput,
      mcpHttp: client.supportsMcpHttp,
      options: this.optionsList,
      probedAt: Date.now(),
    };
  }

  private async persistBinding(): Promise<void> {
    await this.host.saveBinding(this.id, {
      agentId: this.agentId,
      ...(this.acpSession !== undefined ? { acpSessionId: this.acpSession.id } : {}),
      selectedOptions: { ...this.selectedOptions },
    });
  }

  private async detachAcpSession(): Promise<void> {
    const session = this.acpSession;
    const client = this.client;
    this.acpSession = undefined;
    this.client = undefined;
    if (session !== undefined) {
      try {
        await session.close();
      } catch {
        // Ignore close errors during shutdown.
      }
    }
    if (client !== undefined) {
      await this.host.releaseClient(this.agentId, client);
    }
  }
}
