/**
 * Newline-delimited JSON-RPC 2.0 peer over Node byte streams.
 *
 * Yields one microtask after settling responses so promise continuations run
 * before trailing notifications buffered in the same stream chunk.
 */

import type { Readable, Writable } from "node:stream";

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export class JsonRpcRemoteError extends Error {
  override readonly name = "JsonRpcRemoteError";

  constructor(
    readonly method: string,
    readonly rpc: JsonRpcErrorObject,
  ) {
    super(`${method}: ${rpc.message}`);
  }
}

export class JsonRpcClosedError extends Error {
  override readonly name = "JsonRpcClosedError";
}

export interface JsonRpcHandlers {
  onRequest(method: string, params: unknown): Promise<unknown> | unknown;
  onNotification(method: string, params: unknown): void;
  onClose?(error: Error): void;
  onProtocolError?(detail: string): void;
}

export interface JsonRpcRequestOptions {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}

interface PendingRequest {
  readonly method: string;
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export class JsonRpcPeer {
  private nextId = 1;
  private readonly pending = new Map<number, PendingRequest>();
  private buffer = "";
  private closed: Error | undefined;
  private readonly lineQueue: string[] = [];
  private drainScheduled = false;
  private endPending = false;

  constructor(
    input: Readable,
    private readonly output: Writable,
    private readonly handlers: JsonRpcHandlers,
  ) {
    input.setEncoding("utf8");
    input.on("data", (chunk: string) => this.onData(chunk));
    input.on("end", () => {
      if (this.drainScheduled || this.lineQueue.length > 0) {
        this.endPending = true;
      } else {
        this.close(new JsonRpcClosedError("ACP stream ended"));
      }
    });
    input.on("error", (error: Error) => this.close(error));
    output.on("error", (error: Error) => this.close(error));
  }

  get isClosed(): boolean {
    return this.closed !== undefined;
  }

  request<T = unknown>(
    method: string,
    params: unknown,
    options: JsonRpcRequestOptions = {},
  ): Promise<T> {
    if (this.closed !== undefined) {
      return Promise.reject(
        new JsonRpcClosedError(`${method}: transport closed (${this.closed.message})`),
      );
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const cleanup = (): void => {
        if (timer !== undefined) clearTimeout(timer);
        options.signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = (): void => {
        this.pending.delete(id);
        cleanup();
        const reason = options.signal?.reason;
        reject(reason instanceof Error ? reason : new Error(`${method}: aborted`));
      };
      this.pending.set(id, {
        method,
        resolve: (value) => {
          cleanup();
          resolve(value as T);
        },
        reject: (error) => {
          cleanup();
          reject(error);
        },
      });
      if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          cleanup();
          reject(new Error(`${method}: no response within ${options.timeoutMs}ms`));
        }, options.timeoutMs);
        timer.unref?.();
      }
      if (options.signal !== undefined) {
        if (options.signal.aborted) {
          onAbort();
          return;
        }
        options.signal.addEventListener("abort", onAbort, { once: true });
      }
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closed !== undefined) return;
    this.send({ jsonrpc: "2.0", method, params });
  }

  close(error: Error = new JsonRpcClosedError("ACP transport closed")): void {
    if (this.closed !== undefined) return;
    this.closed = error;
    for (const entry of this.pending.values()) {
      entry.reject(error);
    }
    this.pending.clear();
    this.handlers.onClose?.(error);
  }

  private send(message: Record<string, unknown>): void {
    if (this.closed !== undefined || this.output.destroyed || this.output.writableEnded) return;
    try {
      this.output.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.close(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let newlineIndex: number;
    while ((newlineIndex = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, newlineIndex).replace(/\r$/, "").trim();
      this.buffer = this.buffer.slice(newlineIndex + 1);
      if (line.length > 0) this.lineQueue.push(line);
    }
    if (!this.drainScheduled && this.lineQueue.length > 0) {
      this.drainScheduled = true;
      void this.drainQueue();
    }
  }

  private async drainQueue(): Promise<void> {
    try {
      while (this.lineQueue.length > 0 && this.closed === undefined) {
        const line = this.lineQueue.shift()!;
        const settledResponse = this.dispatchLine(line);
        if (settledResponse) {
          await Promise.resolve();
        }
      }
    } finally {
      this.drainScheduled = false;
      if (this.endPending && this.closed === undefined) {
        this.endPending = false;
        this.close(new JsonRpcClosedError("ACP stream ended"));
      }
    }
  }

  private dispatchLine(line: string): boolean {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      this.handlers.onProtocolError?.(`Malformed JSON-RPC line: ${line.slice(0, 200)}`);
      return false;
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      this.handlers.onProtocolError?.("Non-object JSON-RPC message ignored");
      return false;
    }
    const msg = parsed as Record<string, unknown>;
    const hasId = msg.id !== undefined && msg.id !== null;
    const hasMethod = typeof msg.method === "string";

    if (hasMethod && hasId) {
      void this.handleIncomingRequest(msg.id as string | number, msg.method as string, msg.params);
      return false;
    }
    if (hasMethod) {
      try {
        this.handlers.onNotification(msg.method as string, msg.params);
      } catch (error) {
        this.handlers.onProtocolError?.(
          `Notification handler failed (${msg.method}): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return false;
    }
    if (hasId && typeof msg.id === "number") {
      const entry = this.pending.get(msg.id);
      if (entry === undefined) return false;
      this.pending.delete(msg.id);
      if (msg.error !== undefined && typeof msg.error === "object" && msg.error !== null) {
        const err = msg.error as Record<string, unknown>;
        entry.reject(
          new JsonRpcRemoteError(entry.method, {
            code: typeof err.code === "number" ? err.code : -32603,
            message: typeof err.message === "string" ? err.message : "Unknown JSON-RPC error",
            ...(err.data !== undefined ? { data: err.data } : {}),
          }),
        );
      } else {
        entry.resolve(msg.result);
      }
      return true;
    }
    return false;
  }

  private async handleIncomingRequest(
    id: string | number,
    method: string,
    params: unknown,
  ): Promise<void> {
    try {
      const result = await this.handlers.onRequest(method, params);
      this.send({ jsonrpc: "2.0", id, result: result ?? null });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.send({
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message },
      });
    }
  }
}
