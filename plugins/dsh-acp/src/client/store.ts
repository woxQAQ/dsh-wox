/**
 * Per-session ACP snapshot stream and command transport.
 */

import {
  ACP_EVENTS_PATH,
  ACP_PERMISSION_PATH,
  ACP_SET_OPTION_PATH,
  type AcpPermissionOutcome,
  type AcpSessionSnapshot,
} from "../shared.ts";

export interface AcpClientTransport {
  fetch(input: string, init?: RequestInit): Promise<Response>;
  url?(path: string): string;
}

const EMPTY_SNAPSHOT = (sessionId: string): AcpSessionSnapshot => ({
  sessionId,
  isAcp: false,
  connected: false,
  options: [],
  pendingPermissions: [],
});

export class AcpSessionClientStore {
  private snapshot: AcpSessionSnapshot;
  private readonly listeners = new Set<() => void>();
  private sseAbort: AbortController | undefined;
  private disposed = false;

  constructor(
    readonly sessionId: string,
    private readonly transport: AcpClientTransport,
    readonly agentId: string,
  ) {
    this.snapshot = EMPTY_SNAPSHOT(sessionId);
    // The stream sends a full snapshot first. A competing GET can arrive
    // after a permission update and incorrectly hide the pending request.
    this.startStream();
  }

  getSnapshot = (): AcpSessionSnapshot => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  async setOption(configId: string, value: string): Promise<void> {
    const previous = this.snapshot;
    const res = await this.transport.fetch(ACP_SET_OPTION_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: this.sessionId, configId, value }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? `Failed to update ${configId}`);
    }
    const data = (await res.json()) as AcpSessionSnapshot;
    if (previous === this.snapshot) this.publish(data);
  }

  async answerPermission(requestId: string, outcome: AcpPermissionOutcome): Promise<void> {
    const res = await this.transport.fetch(ACP_PERMISSION_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sessionId: this.sessionId, requestId, outcome }),
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(body.error ?? "Failed to submit permission decision");
    }
  }

  dispose(): void {
    this.disposed = true;
    this.sseAbort?.abort();
    this.sseAbort = undefined;
    this.listeners.clear();
  }

  private publish(next: AcpSessionSnapshot): void {
    if (
      this.disposed ||
      next.sessionId !== this.sessionId ||
      !next.isAcp ||
      next.agentId !== this.agentId
    )
      return;
    this.snapshot = next;
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }

  private startStream(): void {
    const controller = new AbortController();
    this.sseAbort = controller;
    void this.consumeSse(controller.signal);
  }

  private async consumeSse(signal: AbortSignal): Promise<void> {
    const path = `${ACP_EVENTS_PATH}?sessionId=${encodeURIComponent(this.sessionId)}`;
    while (!this.disposed && !signal.aborted) {
      try {
        const res = await this.transport.fetch(path, {
          headers: { accept: "text/event-stream" },
          signal,
        });
        if (!res.ok || res.body === null) {
          await sleep(2_000, signal);
          continue;
        }
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        while (!this.disposed && !signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let boundary: number;
          while ((boundary = buffer.indexOf("\n\n")) >= 0) {
            const frame = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            for (const line of frame.split("\n")) {
              if (!line.startsWith("data:")) continue;
              const payload = line.slice(5).trim();
              if (payload.length === 0) continue;
              try {
                this.publish(JSON.parse(payload) as AcpSessionSnapshot);
              } catch {
                // Ignore malformed SSE frame.
              }
            }
          }
        }
        await sleep(2_000, signal);
      } catch {
        if (this.disposed || signal.aborted) return;
        await sleep(2_000, signal);
      }
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
