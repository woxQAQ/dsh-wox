/**
 * Provider-neutral ACP v2/v1 JSON-RPC client over stdio.
 *
 * Negotiates protocol version 2 first and transparently falls back to v1 when
 * an agent rejects v2 or responds with `protocolVersion: 1`. Multiplexes any
 * number of concurrent sessions over one peer when `processMode: 'shared'`, or
 * runs one isolated peer per session when `processMode: 'per-session'`.
 */

import {
  LEGACY_MODE_OPTION_ID,
  LEGACY_MODEL_OPTION_ID,
  type RawSessionOptionsSource,
} from "../capabilities.ts";
import type {
  AcpAvailableModeWire,
  AcpAvailableModelWire,
  AcpConfigOptionWire,
  AcpNewSessionParams,
  AcpSessionUpdate,
  AcpToolLocation,
  AcpUsageWire,
} from "../types.ts";
import type { AcpPermissionOption, AcpPermissionOutcome } from "../shared.ts";
import { JsonRpcClosedError, JsonRpcPeer, JsonRpcRemoteError } from "./jsonrpc.ts";
import type { AcpChild, AcpSpawner } from "./spawner.ts";

export interface AcpInitializeResult {
  readonly protocolVersion?: number;
  readonly agentInfo?: {
    readonly name?: string;
    readonly version?: string;
  };
  readonly agentCapabilities?: {
    readonly loadSession?: boolean;
    readonly sessionCapabilities?: {
      readonly resume?: Record<string, unknown> | boolean;
      readonly list?: Record<string, unknown> | boolean;
      readonly close?: Record<string, unknown> | boolean;
    };
    readonly promptCapabilities?: {
      readonly image?: boolean;
      readonly audio?: boolean;
      readonly embeddedContext?: boolean;
    };
    readonly mcpCapabilities?: {
      readonly http?: boolean;
      readonly sse?: boolean;
    };
    readonly [key: string]: unknown;
  };
  readonly [key: string]: unknown;
}

export interface AcpScopedPermissionRequest {
  readonly toolCall?: {
    readonly toolCallId?: string;
    readonly name?: string;
    readonly title?: string;
    readonly kind?: string;
    readonly locations?: readonly AcpToolLocation[];
    readonly rawInput?: unknown;
    readonly _meta?: Record<string, unknown>;
  };
  readonly options: readonly AcpPermissionOption[];
}

export interface AcpPromptResult {
  readonly stopReason: string;
  readonly usage?: AcpUsageWire;
}

export interface AcpSessionListener {
  onUpdate(update: AcpSessionUpdate): void;
  onPermission?(
    request: AcpScopedPermissionRequest,
  ): Promise<AcpPermissionOutcome> | AcpPermissionOutcome;
  onOptionsChanged?(source: RawSessionOptionsSource): void;
  onClosed?(error: Error): void;
}

export interface AcpSessionHandle {
  readonly id: string;
  readonly alive: boolean;
  readonly optionsSource: RawSessionOptionsSource;
  setConfigOption(
    configId: string,
    value: string,
    signal?: AbortSignal,
  ): Promise<RawSessionOptionsSource>;
  prompt(blocks: readonly unknown[], signal?: AbortSignal): Promise<AcpPromptResult>;
  cancel(): void;
  close(): Promise<void>;
}

export interface AcpClientOptions {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly spawn: AcpSpawner;
  readonly clientName: string;
  readonly clientVersion: string;
  readonly log?: (message: string) => void;
}

interface SessionEntry {
  readonly id: string;
  readonly listener: AcpSessionListener;
  optionsSource: RawSessionOptionsSource;
  closed: boolean;
}

interface RawNewSessionResult {
  readonly sessionId: string;
  readonly configOptions?: readonly AcpConfigOptionWire[];
  readonly models?: {
    readonly availableModels?: readonly AcpAvailableModelWire[];
    readonly currentModelId?: string;
  };
  readonly modes?: {
    readonly availableModes?: readonly AcpAvailableModeWire[];
    readonly currentModeId?: string;
  };
}

function isVersionFallbackError(error: unknown): boolean {
  if (!(error instanceof JsonRpcRemoteError)) return false;
  return error.rpc.code === -32602 || error.rpc.code === -32022 || error.rpc.code === -32600;
}

function extractPermissionOptions(raw: unknown): AcpPermissionOption[] {
  if (!Array.isArray(raw)) return [];
  const out: AcpPermissionOption[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.optionId !== "string" || obj.optionId.length === 0) continue;
    const kind = typeof obj.kind === "string" && obj.kind.length > 0 ? obj.kind : "allow_once";
    const name = typeof obj.name === "string" && obj.name.length > 0 ? obj.name : kind;
    out.push({ optionId: obj.optionId, name, kind });
  }
  return out;
}

export class AcpClient {
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly exitListeners = new Set<(error: Error) => void>();
  private child: AcpChild | undefined;
  private peer: JsonRpcPeer | undefined;
  private exitError: Error | undefined;
  private initialized: AcpInitializeResult | undefined;
  private negotiatedVersion = 1;

  constructor(private readonly options: AcpClientOptions) {}

  get alive(): boolean {
    return this.peer !== undefined && !this.peer.isClosed && this.exitError === undefined;
  }

  get protocolVersion(): number {
    return this.negotiatedVersion;
  }

  get initializeResult(): AcpInitializeResult | undefined {
    return this.initialized;
  }

  get supportsLoadSession(): boolean {
    return this.initialized?.agentCapabilities?.loadSession === true;
  }

  get supportsResumeSession(): boolean {
    const resume = this.initialized?.agentCapabilities?.sessionCapabilities?.resume;
    return resume === true || (resume !== undefined && typeof resume === "object");
  }

  get supportsImageInput(): boolean {
    return this.initialized?.agentCapabilities?.promptCapabilities?.image === true;
  }

  get supportsMcpHttp(): boolean {
    return this.initialized?.agentCapabilities?.mcpCapabilities?.http === true;
  }

  onExit(listener: (error: Error) => void): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  async start(timeoutMs = 30_000, signal?: AbortSignal): Promise<AcpInitializeResult> {
    if (this.alive && this.initialized !== undefined) return this.initialized;

    const child = this.options.spawn({
      argv: this.options.argv,
      cwd: this.options.cwd,
      ...(this.options.env !== undefined ? { env: this.options.env } : {}),
    });
    this.child = child;

    if (child.stderr !== null) {
      child.stderr.setEncoding("utf8");
      child.stderr.on("data", (chunk: string) => {
        const line = chunk.trim();
        if (line.length > 0) this.options.log?.(`acp stderr: ${line}`);
      });
    }

    const peer = new JsonRpcPeer(child.stdout, child.stdin, {
      onRequest: (method, params) => this.handleIncomingRequest(method, params),
      onNotification: (method, params) => this.handleIncomingNotification(method, params),
      onClose: (error) => this.handleClosed(error),
      onProtocolError: (detail) => this.options.log?.(`acp protocol: ${detail}`),
    });
    this.peer = peer;

    void child.exit.then(({ code, signal: exitSig }) => {
      const reason = new JsonRpcClosedError(
        `ACP process exited (code=${String(code)}, signal=${String(exitSig)})`,
      );
      peer.close(reason);
    });

    const initParams = (version: number): Record<string, unknown> => ({
      protocolVersion: version,
      clientInfo: {
        name: this.options.clientName,
        version: this.options.clientVersion,
      },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      },
    });

    let result: AcpInitializeResult;
    try {
      result = await peer.request<AcpInitializeResult>("initialize", initParams(2), {
        timeoutMs,
        signal,
      });
      this.negotiatedVersion =
        typeof result.protocolVersion === "number" ? result.protocolVersion : 2;
    } catch (error) {
      if (!isVersionFallbackError(error) || peer.isClosed) {
        await this.stop(1_000);
        throw error;
      }
      this.options.log?.("acp: agent rejected protocolVersion 2; falling back to v1");
      try {
        result = await peer.request<AcpInitializeResult>("initialize", initParams(1), {
          timeoutMs,
          signal,
        });
        this.negotiatedVersion =
          typeof result.protocolVersion === "number" ? result.protocolVersion : 1;
      } catch (fallbackError) {
        await this.stop(1_000);
        throw fallbackError;
      }
    }

    this.initialized = result;
    return result;
  }

  async openSession(
    params: AcpNewSessionParams,
    listener: AcpSessionListener,
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ): Promise<AcpSessionHandle> {
    const peer = this.requirePeer();
    const raw = await peer.request<RawNewSessionResult>(
      "session/new",
      {
        cwd: params.cwd,
        mcpServers: params.mcpServers,
        ...(params._meta !== undefined ? { _meta: params._meta } : {}),
      },
      { timeoutMs, signal },
    );
    return this.attachSession(raw, listener, timeoutMs);
  }

  async resumeSession(
    acpSessionId: string,
    params: AcpNewSessionParams,
    listener: AcpSessionListener,
    timeoutMs = 30_000,
    signal?: AbortSignal,
  ): Promise<AcpSessionHandle> {
    const peer = this.requirePeer();
    const method = this.supportsResumeSession
      ? "session/resume"
      : this.supportsLoadSession
        ? "session/load"
        : undefined;
    if (method === undefined) {
      throw new Error("ACP agent does not advertise session/resume or session/load");
    }
    const raw = await peer.request<Partial<RawNewSessionResult>>(
      method,
      {
        sessionId: acpSessionId,
        cwd: params.cwd,
        mcpServers: params.mcpServers,
        ...(params._meta !== undefined ? { _meta: params._meta } : {}),
      },
      { timeoutMs, signal },
    );
    return this.attachSession(
      {
        sessionId: raw?.sessionId ?? acpSessionId,
        ...(raw?.configOptions !== undefined ? { configOptions: raw.configOptions } : {}),
        ...(raw?.models !== undefined ? { models: raw.models } : {}),
        ...(raw?.modes !== undefined ? { modes: raw.modes } : {}),
      },
      listener,
      timeoutMs,
    );
  }

  async stop(graceMs = 2_000): Promise<void> {
    const peer = this.peer;
    const child = this.child;
    this.peer = undefined;
    this.child = undefined;

    if (peer !== undefined && !peer.isClosed) {
      peer.close(new JsonRpcClosedError("ACP client stopped"));
    }
    if (child !== undefined) {
      try {
        child.stdin.end();
      } catch {
        // Ignore already-closed stdin.
      }
      let exited = false;
      const timer = setTimeout(
        () => {
          if (!exited) child.kill("SIGTERM");
        },
        Math.min(graceMs, 500),
      );
      timer.unref?.();
      const killTimer = setTimeout(() => {
        if (!exited) child.kill("SIGKILL");
      }, graceMs);
      killTimer.unref?.();
      await Promise.race([
        child.exit.then(() => {
          exited = true;
        }),
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, graceMs + 250);
          t.unref?.();
        }),
      ]);
      clearTimeout(timer);
      clearTimeout(killTimer);
    }
  }

  private attachSession(
    raw: RawNewSessionResult,
    listener: AcpSessionListener,
    defaultTimeoutMs: number,
  ): AcpSessionHandle {
    if (typeof raw?.sessionId !== "string" || raw.sessionId.length === 0) {
      throw new Error("ACP session/new returned no sessionId");
    }
    const entry: SessionEntry = {
      id: raw.sessionId,
      listener,
      optionsSource: {
        configOptions: raw.configOptions,
        models: raw.models,
        modes: raw.modes,
      },
      closed: false,
    };
    this.sessions.set(entry.id, entry);

    const requirePeer = (): JsonRpcPeer => this.requirePeer();
    const isAlive = (): boolean => this.alive;
    const deleteSession = (): void => {
      this.sessions.delete(entry.id);
    };
    const notifyCancel = (): void => {
      this.peer?.notify("session/cancel", { sessionId: entry.id });
    };
    const requestClose = (): Promise<unknown> | undefined =>
      this.peer?.request("session/close", { sessionId: entry.id }, { timeoutMs: 3_000 });

    return {
      id: entry.id,
      get alive(): boolean {
        return !entry.closed && isAlive();
      },
      get optionsSource(): RawSessionOptionsSource {
        return entry.optionsSource;
      },
      async setConfigOption(configId, value, signal) {
        const peer = requirePeer();
        if (configId === LEGACY_MODE_OPTION_ID) {
          await peer.request(
            "session/set_mode",
            { sessionId: entry.id, modeId: value },
            { timeoutMs: defaultTimeoutMs, signal },
          );
          if (entry.optionsSource.modes !== undefined) {
            entry.optionsSource = {
              ...entry.optionsSource,
              modes: { ...entry.optionsSource.modes, currentModeId: value },
            };
          }
          entry.listener.onOptionsChanged?.(entry.optionsSource);
          return entry.optionsSource;
        }
        if (configId === LEGACY_MODEL_OPTION_ID) {
          try {
            await peer.request(
              "session/set_model",
              { sessionId: entry.id, modelId: value },
              { timeoutMs: defaultTimeoutMs, signal },
            );
          } catch (error) {
            if (error instanceof JsonRpcRemoteError && error.rpc.code === -32601) {
              const res = await peer.request<{ configOptions?: readonly AcpConfigOptionWire[] }>(
                "session/set_config_option",
                { sessionId: entry.id, configId: "model", value },
                { timeoutMs: defaultTimeoutMs, signal },
              );
              if (Array.isArray(res?.configOptions)) {
                entry.optionsSource = { ...entry.optionsSource, configOptions: res.configOptions };
                entry.listener.onOptionsChanged?.(entry.optionsSource);
                return entry.optionsSource;
              }
            } else {
              throw error;
            }
          }
          if (entry.optionsSource.models !== undefined) {
            entry.optionsSource = {
              ...entry.optionsSource,
              models: { ...entry.optionsSource.models, currentModelId: value },
            };
          }
          entry.listener.onOptionsChanged?.(entry.optionsSource);
          return entry.optionsSource;
        }

        const res = await peer.request<{ configOptions?: readonly AcpConfigOptionWire[] }>(
          "session/set_config_option",
          { sessionId: entry.id, configId, value },
          { timeoutMs: defaultTimeoutMs, signal },
        );
        if (Array.isArray(res?.configOptions)) {
          entry.optionsSource = { ...entry.optionsSource, configOptions: res.configOptions };
        } else if (entry.optionsSource.configOptions !== undefined) {
          entry.optionsSource = {
            ...entry.optionsSource,
            configOptions: entry.optionsSource.configOptions.map((opt) =>
              opt.id === configId ? { ...opt, currentValue: value } : opt,
            ),
          };
        }
        entry.listener.onOptionsChanged?.(entry.optionsSource);
        return entry.optionsSource;
      },
      prompt(blocks, signal) {
        const peer = requirePeer();
        return peer.request<AcpPromptResult>(
          "session/prompt",
          { sessionId: entry.id, prompt: blocks },
          { signal },
        );
      },
      cancel() {
        if (entry.closed || !isAlive()) return;
        notifyCancel();
      },
      async close() {
        if (entry.closed) return;
        entry.closed = true;
        deleteSession();
        if (!isAlive()) return;
        try {
          await requestClose();
        } catch {
          // Many ACP v1 agents do not implement session/close; detaching locally suffices.
        }
      },
    };
  }

  private requirePeer(): JsonRpcPeer {
    if (this.peer === undefined || this.peer.isClosed) {
      throw this.exitError ?? new JsonRpcClosedError("ACP client is not connected");
    }
    return this.peer;
  }

  private handleIncomingNotification(method: string, params: unknown): void {
    if (method !== "session/update" || params === null || typeof params !== "object") return;
    const obj = params as Record<string, unknown>;
    const sessionId = typeof obj.sessionId === "string" ? obj.sessionId : undefined;
    const update = obj.update as AcpSessionUpdate | undefined;
    if (sessionId === undefined || update === undefined || typeof update !== "object") return;
    const entry = this.sessions.get(sessionId);
    if (entry === undefined || entry.closed) return;

    if (update.sessionUpdate === "config_option_update" && Array.isArray(update.configOptions)) {
      entry.optionsSource = { ...entry.optionsSource, configOptions: update.configOptions };
      entry.listener.onOptionsChanged?.(entry.optionsSource);
    } else if (
      update.sessionUpdate === "current_mode_update" &&
      typeof update.currentModeId === "string" &&
      entry.optionsSource.modes !== undefined
    ) {
      entry.optionsSource = {
        ...entry.optionsSource,
        modes: { ...entry.optionsSource.modes, currentModeId: update.currentModeId },
      };
      entry.listener.onOptionsChanged?.(entry.optionsSource);
    }

    entry.listener.onUpdate(update);
  }

  private async handleIncomingRequest(method: string, params: unknown): Promise<unknown> {
    if (method === "session/request_permission" && params !== null && typeof params === "object") {
      const obj = params as Record<string, unknown>;
      const sessionId = typeof obj.sessionId === "string" ? obj.sessionId : undefined;
      const entry = sessionId !== undefined ? this.sessions.get(sessionId) : undefined;
      if (entry === undefined || entry.closed || entry.listener.onPermission === undefined) {
        return { outcome: { outcome: "cancelled" } };
      }
      const rawToolCall =
        obj.toolCall !== null && typeof obj.toolCall === "object"
          ? (obj.toolCall as AcpScopedPermissionRequest["toolCall"])
          : undefined;
      const request: AcpScopedPermissionRequest = {
        ...(rawToolCall !== undefined ? { toolCall: rawToolCall } : {}),
        options: extractPermissionOptions(obj.options),
      };
      try {
        const outcome = await entry.listener.onPermission(request);
        return { outcome };
      } catch {
        return { outcome: { outcome: "cancelled" } };
      }
    }
    throw new Error(`Unsupported ACP client method: ${method}`);
  }

  private handleClosed(error: Error): void {
    if (this.exitError !== undefined) return;
    this.exitError = error;
    for (const entry of Array.from(this.sessions.values())) {
      if (entry.closed) continue;
      entry.closed = true;
      entry.listener.onClosed?.(error);
    }
    this.sessions.clear();
    for (const listener of Array.from(this.exitListeners)) {
      listener(error);
    }
  }
}
