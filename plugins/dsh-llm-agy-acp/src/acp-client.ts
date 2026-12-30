/**
 * Long-lived `agy acp --process-per-session` stdio client exposing handle-scoped
 * `AcpSession` objects.
 *
 * One front process multiplexes all concurrent sessions (main chat, subagents,
 * title generation, compaction), keeping raw ACP `sessionId` strings and
 * JSON-RPC error translation encapsulated behind the `AcpSession` seam.
 */

import { LlmError } from "@deepseek-ai/dsh-llm";
import { JsonRpcClosedError, JsonRpcPeer, JsonRpcRemoteError } from "./jsonrpc.ts";
import type { McpServerEndpoint } from "./mcp-bridge.ts";
import type { AcpChild, AcpSpawner } from "./spawner.ts";

export type { AcpChild, AcpSpawner } from "./spawner.ts";

export interface AcpToolLocation {
  path?: string;
  line?: number;
  [key: string]: unknown;
}

export interface AcpToolCallMeta {
  mcpServerName?: string;
  serverName?: string;
  server?: string;
  mcpToolName?: string;
  toolName?: string;
  tool?: string;
  name?: string;
  antigravity?: {
    turnUsage?: AcpUsage;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: { value: string; name?: string; description?: string }[];
}

export interface AcpUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedReadTokens?: number;
  cachedWriteTokens?: number;
  thoughtTokens?: number;
  totalTokens?: number;
}

export interface AcpPlanEntry {
  content?: string;
  status?: string;
  priority?: string;
  [key: string]: unknown;
}

export interface AcpSessionUpdate {
  sessionUpdate: string;
  content?: { type: string; text?: string } | Array<Record<string, unknown>>;
  toolCallId?: string;
  name?: string;
  title?: string;
  status?: string;
  kind?: string;
  locations?: AcpToolLocation[];
  rawInput?: unknown;
  rawOutput?: unknown;
  mcpServerName?: string;
  mcpToolName?: string;
  _meta?: AcpToolCallMeta;
  configOptions?: AcpConfigOption[];
  entries?: AcpPlanEntry[];
  usage?: AcpUsage;
  used?: number;
  size?: number;
  [key: string]: unknown;
}

/** Permission request already matched to its owning `AcpSession` handle. */
export interface AcpScopedPermissionRequest {
  readonly toolCall?: {
    readonly toolCallId?: string;
    readonly name?: string;
    readonly title?: string;
    readonly kind?: string;
    readonly locations?: readonly AcpToolLocation[];
    readonly rawInput?: unknown;
    readonly mcpServerName?: string;
    readonly mcpToolName?: string;
    readonly _meta?: AcpToolCallMeta;
  };
  readonly options: readonly {
    readonly optionId: string;
    readonly name?: string;
    readonly kind: string;
  }[];
}

interface RawAcpPermissionRequest extends AcpScopedPermissionRequest {
  readonly sessionId: string;
}

export type AcpPermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export interface AcpSessionListener {
  onUpdate(update: AcpSessionUpdate): void;
  onPermission?(request: AcpScopedPermissionRequest): AcpPermissionOutcome | undefined;
  onConfigOptions?(options: readonly AcpConfigOption[]): void;
  onClosed?(error: LlmError): void;
}

export interface AcpAvailableModel {
  modelId: string;
  name?: string;
}

interface AcpNewSessionResult {
  sessionId: string;
  configOptions?: AcpConfigOption[];
  models?: {
    availableModels?: AcpAvailableModel[];
    currentModelId?: string;
  };
  _meta?: Record<string, unknown>;
}

export interface AcpPromptResult {
  stopReason: string;
  usage?: AcpUsage;
}

export interface AcpInitializeResult {
  protocolVersion?: number;
  agentInfo?: { name?: string; version?: string };
  agentCapabilities?: {
    loadSession?: boolean;
    promptCapabilities?: { image?: boolean; audio?: boolean; embeddedContext?: boolean };
    mcpCapabilities?: { http?: boolean };
    _meta?: {
      antigravity?: {
        systemPrompt?: { append?: boolean };
        turnUsage?: boolean;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface AcpSessionSpec {
  readonly cwd: string;
  readonly mcpServer?: McpServerEndpoint | undefined;
  readonly systemAppend?: string | undefined;
}

/**
 * Handle-scoped ACP session encapsulating raw `sessionId`, live `configOptions`,
 * and RPC error translation.
 */
export interface AcpSession {
  readonly alive: boolean;
  readonly configOptions: readonly AcpConfigOption[];
  readonly availableModels: readonly AcpAvailableModel[] | undefined;
  setConfigOption(
    configId: string,
    value: string,
    signal?: AbortSignal,
  ): Promise<readonly AcpConfigOption[]>;
  prompt(blocks: readonly unknown[]): Promise<AcpPromptResult>;
  cancel(): void;
  close(): Promise<void>;
}

export interface AcpClientOptions {
  argv: readonly string[];
  cwd: string;
  env?: Readonly<NodeJS.ProcessEnv>;
  spawn: AcpSpawner;
  clientName: string;
  clientVersion: string;
  log?: (message: string) => void;
}

interface SessionEntry {
  readonly id: string;
  readonly listener: AcpSessionListener;
  configOptions: readonly AcpConfigOption[];
  closed: boolean;
}

/** Normalize ACP / JSON-RPC transport and remote errors into typed DSH `LlmError`s. */
export function mapAcpError(error: unknown): LlmError {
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

export class AcpClient {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly exitListeners = new Set<(error: LlmError) => void>();
  private child: AcpChild | undefined;
  private childExit: Promise<void> = Promise.resolve();
  private peer: JsonRpcPeer | undefined;
  private exitError: LlmError | undefined;
  initializeResult: AcpInitializeResult | undefined;

  constructor(private readonly options: AcpClientOptions) {}

  get alive(): boolean {
    return this.peer !== undefined && !this.peer.isClosed && this.exitError === undefined;
  }

  get supportsSystemPromptAppend(): boolean {
    return (
      this.initializeResult?.agentCapabilities?._meta?.antigravity?.systemPrompt?.append === true
    );
  }

  get supportsHttpMcp(): boolean {
    const caps = this.initializeResult?.agentCapabilities;
    if (caps?.mcpCapabilities?.http === true) return true;
    const snake = (caps as { mcp_capabilities?: { http?: boolean } } | undefined)?.mcp_capabilities;
    return snake?.http === true;
  }

  get supportsImageInput(): boolean {
    return this.initializeResult?.agentCapabilities?.promptCapabilities?.image === true;
  }

  onExit(listener: (error: LlmError) => void): () => void {
    this.exitListeners.add(listener);
    return () => this.exitListeners.delete(listener);
  }

  async start(timeoutMs: number): Promise<void> {
    const child = this.options.spawn(this.options.argv, this.options.cwd, this.options.env);
    this.child = child;
    this.childExit = child.exited.then(
      () => undefined,
      () => undefined,
    );
    const peer = new JsonRpcPeer(child.stdout, child.stdin, {
      onRequest: (method, params) => this.onRequest(method, params),
      onNotification: (method, params) => this.onNotification(method, params),
      onClose: (error) => this.fail(error),
      onProtocolError: (detail) => this.options.log?.(`acp: dropped frame: ${detail}`),
    });
    this.peer = peer;
    void child.exited.then(({ code, signal }) => {
      const tail = child.stderrTail().trim().split("\n").slice(-5).join(" | ");
      const error = new Error(
        `agy acp exited (code=${code ?? "null"} signal=${signal ?? "null"})${tail ? `: ${tail}` : ""}`,
      );
      peer.close(error);
      this.fail(error);
    });
    try {
      this.initializeResult = await peer.request<AcpInitializeResult>(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: {
            name: this.options.clientName,
            version: this.options.clientVersion,
          },
        },
        { timeoutMs },
      );
    } catch (error) {
      throw mapAcpError(error);
    }
  }

  stop(graceMs = 5_000): Promise<void> {
    const reason = new Error("ACP client stopped");
    this.peer?.close(reason);
    this.fail(reason);
    const child = this.child;
    child?.terminate();
    if (child === undefined) return Promise.resolve();
    const settle =
      child.waitForExit !== undefined
        ? Promise.allSettled([this.childExit, child.waitForExit()])
        : this.childExit;
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, graceMs);
      timer.unref?.();
      void settle.finally(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /**
   * Atomically open a new ACP session and return its handle. If aborted during
   * the handshake race, closes the remote session automatically without leaking.
   */
  async openSession(
    spec: AcpSessionSpec,
    listener: AcpSessionListener,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<AcpSession> {
    const params: Record<string, unknown> = {
      cwd: spec.cwd,
      mcpServers: spec.mcpServer !== undefined ? [spec.mcpServer] : [],
      ...(spec.systemAppend !== undefined &&
      spec.systemAppend.length > 0 &&
      this.supportsSystemPromptAppend
        ? { _meta: { antigravity: { systemPrompt: { append: spec.systemAppend } } } }
        : {}),
    };

    let result: AcpNewSessionResult;
    try {
      result = await this.link().request<AcpNewSessionResult>("session/new", params, {
        timeoutMs,
        signal,
      });
    } catch (error) {
      if (signal?.aborted === true) throw new LlmError("Request aborted", "ABORTED");
      throw mapAcpError(error);
    }

    if (signal?.aborted === true || !this.alive) {
      await this.closeSessionById(result.sessionId);
      throw new LlmError("Request aborted", "ABORTED");
    }

    const entry: SessionEntry = {
      id: result.sessionId,
      listener,
      configOptions: result.configOptions ?? [],
      closed: false,
    };
    this.sessions.set(entry.id, entry);

    const availableModels = result.models?.availableModels;
    const isClientAlive = (): boolean => this.alive;
    const getLink = (): JsonRpcPeer => this.link();
    const notifyCancel = (): void => {
      this.peer?.notify("session/cancel", { sessionId: entry.id });
    };
    const closeRemote = (): Promise<void> => {
      this.sessions.delete(entry.id);
      return this.closeSessionById(entry.id);
    };

    return {
      get alive(): boolean {
        return !entry.closed && isClientAlive();
      },
      get configOptions(): readonly AcpConfigOption[] {
        return entry.configOptions;
      },
      availableModels,
      setConfigOption: async (configId, value, reqSignal) => {
        if (entry.closed) {
          throw new LlmError("ACP session is closed", "TRANSPORT");
        }
        try {
          const res = await getLink().request<{ configOptions?: AcpConfigOption[] }>(
            "session/set_config_option",
            { sessionId: entry.id, configId, value },
            { timeoutMs: 30_000, signal: reqSignal },
          );
          entry.configOptions = res?.configOptions ?? [];
          return entry.configOptions;
        } catch (error) {
          if (reqSignal?.aborted === true) throw new LlmError("Request aborted", "ABORTED");
          throw mapAcpError(error);
        }
      },
      prompt: async (blocks) => {
        if (entry.closed) {
          throw new LlmError("ACP session is closed", "TRANSPORT");
        }
        try {
          return await getLink().request<AcpPromptResult>("session/prompt", {
            sessionId: entry.id,
            prompt: blocks,
          });
        } catch (error) {
          throw mapAcpError(error);
        }
      },
      cancel: () => {
        if (!entry.closed) notifyCancel();
      },
      close: async () => {
        if (entry.closed) return;
        entry.closed = true;
        await closeRemote();
      },
    };
  }

  private async closeSessionById(sessionId: string): Promise<void> {
    if (!this.alive) return;
    try {
      await this.link().request("session/close", { sessionId }, { timeoutMs: 10_000 });
    } catch {
      // Best-effort close; worker exits when the front process stops.
    }
  }

  private link(): JsonRpcPeer {
    if (this.peer === undefined || this.peer.isClosed || this.exitError !== undefined) {
      throw new LlmError(
        `ACP link unavailable${this.exitError ? `: ${this.exitError.message}` : ""}`,
        "TRANSPORT",
      );
    }
    return this.peer;
  }

  private fail(error: Error): void {
    if (this.exitError !== undefined) return;
    const mapped = mapAcpError(error);
    this.exitError = mapped;
    const open = [...this.sessions.values()];
    this.sessions.clear();
    for (const entry of open) {
      entry.closed = true;
      entry.listener.onClosed?.(mapped);
    }
    for (const listener of this.exitListeners) listener(mapped);
  }

  private onNotification(method: string, params: unknown): void {
    if (method !== "session/update") return;
    const record = params as { sessionId?: string; update?: AcpSessionUpdate };
    if (record.sessionId === undefined || record.update === undefined) return;
    const entry = this.sessions.get(record.sessionId);
    if (entry === undefined || entry.closed) return;
    if (
      record.update.sessionUpdate === "config_option_update" &&
      Array.isArray(record.update.configOptions)
    ) {
      entry.configOptions = record.update.configOptions;
      entry.listener.onConfigOptions?.(entry.configOptions);
    }
    entry.listener.onUpdate(record.update);
  }

  private onRequest(method: string, params: unknown): unknown {
    if (method === "session/request_permission") {
      const request = params as RawAcpPermissionRequest;
      const entry = this.sessions.get(request.sessionId);
      if (entry === undefined || entry.closed) {
        return { outcome: { outcome: "cancelled" } };
      }
      const scoped: AcpScopedPermissionRequest = {
        ...(request.toolCall !== undefined ? { toolCall: request.toolCall } : {}),
        options: request.options,
      };
      const outcome = entry.listener.onPermission?.(scoped);
      return { outcome: outcome ?? { outcome: "cancelled" } };
    }
    this.options.log?.(`acp: refused unsupported agent request ${method}`);
    throw new JsonRpcRemoteError(method, {
      code: -32601,
      message: `${method} is not supported by DeepSeek Harness`,
    });
  }
}
