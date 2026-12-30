/**
 * Long-lived `agy acp --process-per-session` stdio client.
 *
 * One front process multiplexes all concurrent sessions (main chat, subagents,
 * title generation, compaction), routing `session/update` notifications and
 * `session/request_permission` requests by `sessionId`.
 */

import type { Readable, Writable } from "node:stream";
import { JsonRpcPeer, JsonRpcRemoteError } from "./jsonrpc.ts";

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

export interface AcpPermissionRequest {
  sessionId: string;
  toolCall?: {
    toolCallId?: string;
    name?: string;
    title?: string;
    kind?: string;
    locations?: AcpToolLocation[];
    rawInput?: unknown;
    mcpServerName?: string;
    mcpToolName?: string;
    _meta?: AcpToolCallMeta;
  };
  options: { optionId: string; name?: string; kind: string }[];
}

export type AcpPermissionOutcome =
  | { outcome: "selected"; optionId: string }
  | { outcome: "cancelled" };

export interface AcpSessionListener {
  onUpdate(update: AcpSessionUpdate): void;
  onPermission?(request: AcpPermissionRequest): AcpPermissionOutcome | undefined;
}

export interface AcpAvailableModel {
  modelId: string;
  name?: string;
}

export interface AcpNewSessionResult {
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

export interface AcpClientOptions {
  argv: readonly string[];
  cwd: string;
  env?: Readonly<NodeJS.ProcessEnv>;
  spawn: AcpSpawner;
  clientName: string;
  clientVersion: string;
  log?: (message: string) => void;
}

export class AcpClient {
  private readonly listeners = new Map<string, AcpSessionListener>();
  private readonly exitListeners = new Set<(error: Error) => void>();
  private child: AcpChild | undefined;
  private childExit: Promise<void> = Promise.resolve();
  private peer: JsonRpcPeer | undefined;
  private exitError: Error | undefined;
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

  onExit(listener: (error: Error) => void): () => void {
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

  async newSession(
    params: Record<string, unknown>,
    listener: AcpSessionListener,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<AcpNewSessionResult> {
    const result = await this.link().request<AcpNewSessionResult>("session/new", params, {
      timeoutMs,
      signal,
    });
    this.listeners.set(result.sessionId, listener);
    return result;
  }

  async setConfigOption(
    sessionId: string,
    configId: string,
    value: string,
    signal?: AbortSignal,
  ): Promise<AcpConfigOption[]> {
    const result = await this.link().request<{ configOptions?: AcpConfigOption[] }>(
      "session/set_config_option",
      { sessionId, configId, value },
      { timeoutMs: 30_000, signal },
    );
    return result?.configOptions ?? [];
  }

  prompt(sessionId: string, prompt: readonly unknown[]): Promise<AcpPromptResult> {
    return this.link().request<AcpPromptResult>("session/prompt", { sessionId, prompt });
  }

  cancel(sessionId: string): void {
    this.peer?.notify("session/cancel", { sessionId });
  }

  async closeSession(sessionId: string): Promise<void> {
    this.listeners.delete(sessionId);
    if (!this.alive) return;
    try {
      await this.link().request("session/close", { sessionId }, { timeoutMs: 10_000 });
    } catch {
      // Best-effort close; worker exits when the front process stops.
    }
  }

  private link(): JsonRpcPeer {
    if (this.peer === undefined || this.peer.isClosed || this.exitError !== undefined) {
      throw new Error(`ACP link unavailable${this.exitError ? `: ${this.exitError.message}` : ""}`);
    }
    return this.peer;
  }

  private fail(error: Error): void {
    if (this.exitError !== undefined) return;
    this.exitError = error;
    for (const listener of this.exitListeners) listener(error);
  }

  private onNotification(method: string, params: unknown): void {
    if (method !== "session/update") return;
    const record = params as { sessionId?: string; update?: AcpSessionUpdate };
    if (record.sessionId === undefined || record.update === undefined) return;
    this.listeners.get(record.sessionId)?.onUpdate(record.update);
  }

  private onRequest(method: string, params: unknown): unknown {
    if (method === "session/request_permission") {
      const request = params as AcpPermissionRequest;
      const outcome = this.listeners.get(request.sessionId)?.onPermission?.(request);
      return { outcome: outcome ?? { outcome: "cancelled" } };
    }
    this.options.log?.(`acp: refused unsupported agent request ${method}`);
    throw new JsonRpcRemoteError(method, {
      code: -32601,
      message: `${method} is not supported by DeepSeek Harness`,
    });
  }
}
