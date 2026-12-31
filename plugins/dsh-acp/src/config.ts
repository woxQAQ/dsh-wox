/**
 * Schemastery configuration for `dsh-acp`.
 *
 * Keeps `maxParallelToolCalls` so stock AgentLoop settings stay intact while
 * allowing users to register arbitrary custom stdio ACP agents without writing
 * a dedicated plugin.
 */

import Schema from "@deepseek-ai/schemastery";

export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 30_000;
export const DEFAULT_SESSION_TIMEOUT_MS = 30_000;
export const DEFAULT_IDLE_SESSION_TTL_MS = 15 * 60_000;
export const DEFAULT_CANCEL_GRACE_MS = 3_000;
export const DEFAULT_MAX_PARALLEL_TOOL_CALLS = 10;

export interface CustomAcpAgentConfig {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly processMode: "shared" | "per-session";
  readonly order?: number;
}

export interface Config {
  readonly maxParallelToolCalls: number;
  readonly customAgents: readonly CustomAcpAgentConfig[];
  readonly handshakeTimeoutMs: number;
  readonly sessionTimeoutMs: number;
  readonly idleSessionTtlMs: number;
  readonly cancelGraceMs: number;
}

const CustomAgentSchema = Schema.object({
  id: Schema.string().required().description("Unique lowercase slug for this ACP agent."),
  name: Schema.string().required().description("Display name in the preset picker."),
  description: Schema.string().description("Optional short description."),
  command: Schema.string().required().description("Executable on PATH or absolute binary path."),
  args: Schema.array(Schema.string()).default([]).description("Literal CLI arguments."),
  env: Schema.dict(Schema.string()).default({}).description("Extra environment variables."),
  processMode: Schema.union(["shared", "per-session"] as const)
    .default("per-session")
    .description("Whether to share one ACP subprocess across sessions or spawn one per session."),
  order: Schema.natural().description("Optional roster ordering."),
});

export const Config = Schema.object({
  maxParallelToolCalls: Schema.natural()
    .min(1)
    .default(DEFAULT_MAX_PARALLEL_TOOL_CALLS)
    .description("Forwarded to the wrapped native DSH agent-loop for non-ACP sessions."),
  customAgents: Schema.array(CustomAgentSchema)
    .default([])
    .description("User-configured custom stdio ACP agents using the generic ACP dialect."),
  handshakeTimeoutMs: Schema.natural()
    .min(1_000)
    .default(DEFAULT_HANDSHAKE_TIMEOUT_MS)
    .description("Timeout (ms) for ACP initialize handshake."),
  sessionTimeoutMs: Schema.natural()
    .min(1_000)
    .default(DEFAULT_SESSION_TIMEOUT_MS)
    .description("Timeout (ms) for ACP session/new, session/resume, and set_config_option RPCs."),
  idleSessionTtlMs: Schema.natural()
    .min(10_000)
    .default(DEFAULT_IDLE_SESSION_TTL_MS)
    .description("Idle timeout (ms) before closing unused shared ACP processes."),
  cancelGraceMs: Schema.natural()
    .min(200)
    .default(DEFAULT_CANCEL_GRACE_MS)
    .description("Grace period (ms) after session/cancel before force-closing a stuck turn."),
});
