/**
 * Strict LSP Base-Protocol (`Content-Length`) JSON-RPC 2.0 transport over stdio.
 *
 * Handles:
 * - Outbound requests with monotonic numeric ids, timeouts, and `AbortSignal`
 *   cancellation (emitting `$/cancelRequest` automatically on abort/timeout).
 * - Outbound notifications.
 * - Inbound server-to-client requests (e.g. `workspace/configuration`,
 *   `client/registerCapability`, `window/workDoneProgress/create`) so strict
 *   servers like `rust-analyzer`, `gopls`, `nixd`, and `pyright` never stall.
 */

import type { Readable, Writable } from "node:stream";

export interface JsonRpcErrorObject {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

export class JsonRpcResponseError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(error: JsonRpcErrorObject) {
    super(`LSP JSON-RPC error ${error.code}: ${error.message}`);
    this.name = "JsonRpcResponseError";
    this.code = error.code;
    this.data = error.data;
  }
}

export interface JsonRpcMessage {
  readonly jsonrpc: "2.0";
  readonly id?: number | string | null;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: JsonRpcErrorObject;
}

interface PendingRequest {
  readonly method: string;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cleanupAbort: () => void;
}

export type ServerRequestHandler = (method: string, params: unknown) => unknown | Promise<unknown>;
export type ServerNotificationHandler = (method: string, params: unknown) => void;

export interface JsonRpcTransportOptions {
  readonly input: Readable;
  readonly output: Writable;
  readonly maxMessageBytes?: number | undefined;
  readonly onServerRequest?: ServerRequestHandler | undefined;
  readonly onNotification?: ServerNotificationHandler | undefined;
  readonly onProtocolError?: ((error: Error) => void) | undefined;
  readonly onClose?: (reason: Error) => void;
}

const DEFAULT_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
const HEADER_SEPARATOR = Buffer.from("\r\n\r\n", "ascii");

/** Encode one JSON-RPC message into LSP Base-Protocol framing. */
export function encodeLspMessage(payload: object): Buffer {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  const header = Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
}

export class JsonRpcConnection {
  private readonly output: Writable;
  private readonly maxMessageBytes: number;
  private readonly onServerRequest: ServerRequestHandler | undefined;
  private readonly onNotification: ServerNotificationHandler | undefined;
  private readonly onProtocolError: ((error: Error) => void) | undefined;
  private readonly onClose: JsonRpcTransportOptions["onClose"];
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private buffer: Buffer<ArrayBufferLike> = Buffer.alloc(0);
  private expectedLength: number | null = null;
  private closed = false;

  constructor(options: JsonRpcTransportOptions) {
    this.output = options.output;
    this.maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES;
    this.onServerRequest = options.onServerRequest;
    this.onNotification = options.onNotification;
    this.onProtocolError = options.onProtocolError;
    this.onClose = options.onClose;

    // A failed write can trigger both its callback and a later EPIPE event.
    this.output.on("error", (err) => this.close(err));
    this.output.on("close", () => this.close(new Error("LSP stdin closed")));
    options.input.on("close", () => this.close(new Error("LSP stdout closed")));

    options.input.on("data", (chunk: Buffer) => {
      this.onData(chunk);
    });
    options.input.on("end", () => {
      this.close(new Error("LSP stream ended"));
    });
    options.input.on("error", (err: Error) => {
      this.close(err);
    });
  }

  get isClosed(): boolean {
    return this.closed;
  }

  sendRequest<T = unknown>(
    method: string,
    params: unknown,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(new Error(`LSP connection closed before "${method}"`));
    }
    if (signal?.aborted) {
      return Promise.reject(new Error(`LSP request "${method}" aborted`));
    }

    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const cleanup = (): void => {
        const entry = this.pending.get(id);
        if (entry === undefined) return;
        this.pending.delete(id);
        clearTimeout(entry.timer);
        entry.cleanupAbort();
      };

      const onAbort = (): void => {
        cleanup();
        this.sendNotification("$/cancelRequest", { id });
        reject(new Error(`LSP request "${method}" aborted`));
      };

      const timer = setTimeout(
        () => {
          cleanup();
          this.sendNotification("$/cancelRequest", { id });
          reject(new Error(`LSP request "${method}" timed out after ${timeoutMs}ms`));
        },
        Math.max(500, timeoutMs),
      );

      if (signal !== undefined) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      this.pending.set(id, {
        method,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        cleanupAbort: () => {
          signal?.removeEventListener("abort", onAbort);
        },
      });

      this.writeFrame({ jsonrpc: "2.0", id, method, params });
    });
  }

  sendNotification(method: string, params?: unknown): void {
    this.writeFrame(
      params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params },
    );
  }

  close(reason?: Error): void {
    if (this.closed) return;
    this.closed = true;
    const err = reason ?? new Error("LSP connection closed");
    for (const [id, entry] of this.pending) {
      this.pending.delete(id);
      clearTimeout(entry.timer);
      entry.cleanupAbort();
      entry.reject(err);
    }
    this.buffer = Buffer.alloc(0);
    this.expectedLength = null;
    this.onClose?.(err);
  }

  private writeFrame(payload: object): void {
    if (this.closed) return;
    try {
      if (this.output.destroyed || !this.output.writable) {
        throw new Error("LSP stdin is not writable");
      }
      this.output.write(encodeLspMessage(payload), (err) => {
        if (err) this.close(err);
      });
    } catch (err) {
      this.close(err instanceof Error ? err : new Error(String(err)));
    }
  }

  private onData(chunk: Buffer): void {
    if (this.closed) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);

    while (!this.closed) {
      if (this.expectedLength === null) {
        const sepIdx = this.buffer.indexOf(HEADER_SEPARATOR);
        if (sepIdx < 0) {
          if (this.buffer.byteLength > 64 * 1024) {
            this.failProtocol(new Error("LSP header exceeded 64 KiB without delimiter"));
          }
          return;
        }
        const headerText = this.buffer.subarray(0, sepIdx).toString("ascii");
        this.buffer = this.buffer.subarray(sepIdx + HEADER_SEPARATOR.byteLength);

        const contentLength = parseContentLength(headerText);
        if (contentLength === null || contentLength < 0) {
          this.failProtocol(new Error(`Invalid LSP Content-Length header: ${headerText}`));
          return;
        }
        if (contentLength > this.maxMessageBytes) {
          this.failProtocol(
            new Error(`LSP message length ${contentLength} exceeds cap ${this.maxMessageBytes}`),
          );
          return;
        }
        this.expectedLength = contentLength;
      }

      if (this.buffer.byteLength < this.expectedLength) {
        return;
      }

      const bodyBytes = this.buffer.subarray(0, this.expectedLength);
      this.buffer = this.buffer.subarray(this.expectedLength);
      this.expectedLength = null;

      let message: JsonRpcMessage;
      try {
        message = JSON.parse(bodyBytes.toString("utf8")) as JsonRpcMessage;
      } catch (err) {
        this.failProtocol(err instanceof Error ? err : new Error(String(err)));
        return;
      }

      this.dispatchMessage(message);
    }
  }

  private failProtocol(error: Error): void {
    this.onProtocolError?.(error);
    this.close(error);
  }

  private dispatchMessage(msg: JsonRpcMessage): void {
    // 1. Response to one of our outbound requests.
    if (msg.method === undefined && typeof msg.id === "number") {
      const entry = this.pending.get(msg.id);
      if (entry === undefined) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      entry.cleanupAbort();
      if (msg.error !== undefined) {
        entry.reject(new JsonRpcResponseError(msg.error));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // 2. Server-to-client request (expects a JSON-RPC reply with matching id).
    if (msg.method !== undefined && msg.id !== undefined && msg.id !== null) {
      void this.handleServerRequest(msg.id, msg.method, msg.params);
      return;
    }

    // 3. Server-to-client notification.
    if (msg.method !== undefined) {
      try {
        this.onNotification?.(msg.method, msg.params);
      } catch {
        // Never tear down the transport for notification listener errors.
      }
    }
  }

  private async handleServerRequest(
    id: number | string,
    method: string,
    params: unknown,
  ): Promise<void> {
    try {
      const result =
        this.onServerRequest !== undefined
          ? await this.onServerRequest(method, params)
          : defaultServerRequestResult(method, params);
      if (!this.closed) {
        this.writeFrame({ jsonrpc: "2.0", id, result: result ?? null });
      }
    } catch (err) {
      if (!this.closed) {
        this.writeFrame({
          jsonrpc: "2.0",
          id,
          error: {
            code: -32603,
            message: err instanceof Error ? err.message : String(err),
          },
        });
      }
    }
  }
}

function parseContentLength(headerText: string): number | null {
  for (const rawLine of headerText.split("\r\n")) {
    const colon = rawLine.indexOf(":");
    if (colon < 0) continue;
    const key = rawLine.slice(0, colon).trim().toLowerCase();
    if (key !== "content-length") continue;
    const value = Number.parseInt(rawLine.slice(colon + 1).trim(), 10);
    return Number.isSafeInteger(value) ? value : null;
  }
  return null;
}

function defaultServerRequestResult(method: string, params: unknown): unknown {
  if (method === "workspace/configuration") {
    const items = (params as { items?: unknown[] } | undefined)?.items;
    return Array.isArray(items) ? items.map(() => ({})) : [{}];
  }
  if (method === "workspace/workspaceFolders") {
    return [];
  }
  return null;
}
