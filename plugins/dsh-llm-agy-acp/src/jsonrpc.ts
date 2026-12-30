/**
 * Newline-delimited JSON-RPC 2.0 peer over Node byte streams.
 *
 * ACP v1 frames one JSON object per line on stdio. We yield one microtask
 * after settling a response so promise continuations (such as detaching a
 * completed turn) run before subsequent notifications buffered in the same
 * stream read.
 */

import type { Readable, Writable } from "node:stream";

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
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
  signal?: AbortSignal | undefined;
  timeoutMs?: number | undefined;
}

interface PendingRequest {
  method: string;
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
      if (options.signal?.aborted === true) {
        onAbort();
        return;
      }
      options.signal?.addEventListener("abort", onAbort, { once: true });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (this.closed === undefined) {
      this.write({ jsonrpc: "2.0", method, params });
    }
  }

  close(error: Error): void {
    if (this.closed !== undefined) return;
    this.closed = error;
    this.lineQueue.length = 0;
    this.buffer = "";
    for (const [id, pending] of this.pending) {
      this.pending.delete(id);
      pending.reject(new JsonRpcClosedError(`${pending.method}: ${error.message}`));
    }
    this.handlers.onClose?.(error);
  }

  private write(message: unknown): void {
    try {
      this.output.write(`${JSON.stringify(message)}\n`);
    } catch (error) {
      this.close(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private onData(chunk: string): void {
    if (this.closed !== undefined) return;
    this.buffer += chunk;
    let newline = this.buffer.indexOf("\n");
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > 0) this.lineQueue.push(line);
      newline = this.buffer.indexOf("\n");
    }
    if (!this.drainScheduled) this.drainLines();
  }

  private drainLines(): void {
    this.drainScheduled = false;
    while (this.lineQueue.length > 0 && this.closed === undefined) {
      const line = this.lineQueue.shift()!;
      if (this.onLine(line)) {
        this.drainScheduled = true;
        queueMicrotask(() => this.drainLines());
        return;
      }
    }
    if (this.endPending && this.closed === undefined) {
      this.endPending = false;
      this.close(new JsonRpcClosedError("ACP stream ended"));
    }
  }

  private onLine(line: string): boolean {
    let message: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new Error("frame is not a JSON object");
      }
      message = parsed as Record<string, unknown>;
    } catch {
      this.handlers.onProtocolError?.(`unparsable frame: ${line.slice(0, 200)}`);
      return false;
    }

    const method = typeof message.method === "string" ? message.method : undefined;
    const id = message.id;

    if (method === undefined) {
      if (typeof id !== "number") {
        this.handlers.onProtocolError?.(`response without numeric id: ${line.slice(0, 200)}`);
        return false;
      }
      const pending = this.pending.get(id);
      if (pending === undefined) return false;
      this.pending.delete(id);
      if (message.error !== undefined) {
        const rpc = message.error as JsonRpcErrorObject;
        pending.reject(
          new JsonRpcRemoteError(pending.method, {
            code: typeof rpc.code === "number" ? rpc.code : -32603,
            message: typeof rpc.message === "string" ? rpc.message : "unknown error",
            ...(rpc.data === undefined ? {} : { data: rpc.data }),
          }),
        );
      } else {
        pending.resolve(message.result);
      }
      return true;
    }

    if (id === undefined || id === null) {
      try {
        this.handlers.onNotification(method, message.params);
      } catch (error) {
        this.handlers.onProtocolError?.(
          `notification handler for ${method} failed: ${String(error)}`,
        );
      }
      return false;
    }

    void Promise.resolve()
      .then(() => this.handlers.onRequest(method, message.params))
      .then(
        (result) => this.write({ jsonrpc: "2.0", id, result: result ?? null }),
        (error: unknown) => {
          const rpc =
            error instanceof JsonRpcRemoteError
              ? error.rpc
              : { code: -32603, message: error instanceof Error ? error.message : String(error) };
          this.write({ jsonrpc: "2.0", id, error: rpc });
        },
      );
    return false;
  }
}
