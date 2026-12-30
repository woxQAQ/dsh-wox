/**
 * Plugin configuration schema and live-value readers.
 *
 * We intentionally keep this surface small: `agy` is invoked directly from
 * PATH (reusing the machine's signed-in session), so authentication, account
 * pools, and quota scraping are out of scope.
 */

import type { Volatile } from "@deepseek-ai/cordis";
import z from "@deepseek-ai/schemastery";

/** Reasoning effort levels supported by `agy acp`'s `thought_level` option. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const DEFAULT_CONTEXT_WINDOW = 512_000;

export interface Config {
  /** Provider route id registered with `ctx.llm`. */
  provider: string;
  /** Provider group name shown in the model picker. */
  displayName: Volatile<string>;
  /** `agy` executable name on PATH or absolute path. */
  command: string;
  /** Extra CLI flags appended after `agy acp --process-per-session`. */
  extraArgs: string[];
  /** Fallback reasoning effort when a request omits `reasoningEffort`. */
  defaultEffort: Volatile<Effort>;
  /** Context window advertised to DSH (tokens); also passed via `AGY_CLI_AUTO_COMPACT_OVERRIDE` when > 0. */
  contextWindow: Volatile<number>;
  /** Maximum concurrent live ACP sessions kept open before LRU eviction. */
  maxLiveSessions: number;
  /** Idle TTL (ms) after which an inactive main ACP session is closed. */
  idleSessionTtlMs: number;
  /** Idle TTL (ms) after which an inactive subagent/auxiliary ACP session is closed. */
  auxiliarySessionTtlMs: number;
  /** Coalescing window (ms) to batch parallel MCP tool calls into a single DSH step. */
  parkSettleMs: number;
  /** SSE keepalive interval (ms) while a DSH tool call is parked. */
  keepAliveMs: number;
  /**
   * Maximum time (ms) an ACP turn stays parked inside an open MCP HTTP
   * `tools/call` before proactively detaching and awaiting DSH's tool result
   * out-of-band. Set below `agy`'s 3-minute MCP client timeout (`0` disables
   * proactive detach and relies solely on disconnect detection).
   */
  mcpParkTimeoutMs: number;
  /** Start the ACP front process and probe the model catalog on plugin load. */
  warmup: boolean;
  /** Emit ignorable `plugin:llm-agy-acp/step-*` records and `todo/write` session events so native `agy` steps render directly in the conversation panel. */
  mirrorNativeTools: Volatile<boolean>;
  /** Fallback reasoning traces when durable session events are unavailable (e.g. standalone headless usage). */
  traceNativeTools: Volatile<boolean>;
}

function maybeVolatile<T>(schema: T): T {
  const candidate = schema as { volatile?: () => T };
  return typeof candidate.volatile === "function" ? candidate.volatile() : schema;
}

export const Config: z<Config> = z.object({
  provider: z.string().default("agy"),
  displayName: maybeVolatile(z.string().default("Antigravity")),
  command: z.string().default("agy"),
  extraArgs: z.array(z.string()).default([]),
  defaultEffort: maybeVolatile(z.union(EFFORTS).default("high")),
  contextWindow: maybeVolatile(z.number().step(1).min(0).default(DEFAULT_CONTEXT_WINDOW)),
  maxLiveSessions: z.number().step(1).min(1).max(64).default(16),
  idleSessionTtlMs: z.number().step(1).min(10_000).default(1_800_000),
  auxiliarySessionTtlMs: z.number().step(1).min(5_000).default(60_000),
  parkSettleMs: z.number().step(1).min(0).max(5_000).default(250),
  keepAliveMs: z.number().step(1).min(1_000).default(15_000),
  mcpParkTimeoutMs: z.number().step(1).min(0).default(150_000),
  warmup: z.boolean().default(true),
  mirrorNativeTools: maybeVolatile(z.boolean().default(true)),
  traceNativeTools: maybeVolatile(z.boolean().default(true)),
}) as unknown as z<Config>;

/** Read the current snapshot of a plain or Cordis volatile config field. */
export function current<T>(value: T | Volatile<T>): T {
  if (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { get?: unknown }).get === "function"
  ) {
    return (value as { get(): T }).get();
  }
  return value as T;
}

/** Narrow an arbitrary effort string to a recognized ACP `Effort`. */
export function asEffort(value: string | undefined): Effort | undefined {
  return value !== undefined && (EFFORTS as readonly string[]).includes(value)
    ? (value as Effort)
    : undefined;
}
