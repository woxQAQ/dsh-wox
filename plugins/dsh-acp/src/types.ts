/**
 * Public Cordis Host service and dialect extension contracts for `dsh-acp`.
 *
 * Concrete agent adapter plugins (such as `dsh-acp-agy`) depend only on this
 * thin contract (`inject = ['acp']`) and register their launch spec plus
 * optional dialect hooks without bundling any protocol or UI machinery.
 */

import type {} from "@deepseek-ai/cordis";
import type {
  AcpAgentSummary,
  AcpCapabilitySnapshot,
  AcpOptionDescriptor,
  AcpPermissionOutcome,
  AcpSessionSnapshot,
} from "./shared.ts";

export * from "./shared.ts";

export interface AcpToolLocation {
  readonly path?: string;
  readonly line?: number;
  readonly [key: string]: unknown;
}

export interface AcpConfigOptionWire {
  readonly id: string;
  readonly name?: string;
  readonly category?: string;
  readonly type?: string;
  readonly currentValue?: string;
  readonly options?: readonly {
    readonly value: string;
    readonly name?: string;
    readonly description?: string;
  }[];
}

export interface AcpAvailableModelWire {
  readonly modelId: string;
  readonly name?: string;
  readonly description?: string;
}

export interface AcpAvailableModeWire {
  readonly id: string;
  readonly name?: string;
  readonly description?: string;
}

export interface AcpUsageWire {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedReadTokens?: number;
  readonly cachedWriteTokens?: number;
  readonly thoughtTokens?: number;
  readonly totalTokens?: number;
}

export interface AcpPlanEntryWire {
  readonly content?: string;
  readonly status?: string;
  readonly priority?: string;
  readonly [key: string]: unknown;
}

export interface AcpSessionUpdate {
  readonly sessionUpdate: string;
  readonly content?:
    | { readonly type: string; readonly text?: string }
    | readonly Record<string, unknown>[];
  readonly toolCallId?: string;
  readonly name?: string;
  readonly title?: string;
  readonly status?: string;
  readonly kind?: string;
  readonly locations?: readonly AcpToolLocation[];
  readonly rawInput?: unknown;
  readonly rawOutput?: unknown;
  readonly configOptions?: readonly AcpConfigOptionWire[];
  readonly entries?: readonly AcpPlanEntryWire[];
  readonly usage?: AcpUsageWire;
  readonly used?: number;
  readonly size?: number;
  readonly currentModeId?: string;
  readonly _meta?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

export interface AcpLaunchSpec {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface AcpLaunchContext {
  readonly cwd: string;
  readonly sessionId?: string;
}

export interface AcpNewSessionParams {
  readonly cwd: string;
  readonly mcpServers: readonly unknown[];
  readonly _meta?: Record<string, unknown>;
}

export interface AcpNoticeClassification {
  readonly kind: "error" | "warn";
  readonly code: "AUTH" | "QUOTA" | "RATE_LIMIT" | "SERVER" | "UNKNOWN";
  readonly message: string;
}

/**
 * Pure data declaration of how to launch one ACP-compliant coding agent.
 */
export interface AcpAgentSpec {
  /** Stable lowercase slug (e.g. `agy`, `opencode`, `kimi`). Preset id becomes `acp:<id>`. */
  readonly id: string;
  /** Human-readable name displayed in preset pickers and headers. */
  readonly name: string;
  /** Optional short description shown in the preset roster. */
  readonly description?: string;
  /** Executable name on PATH or absolute path. */
  readonly command: string;
  /** Literal arguments passed directly without shell expansion. */
  readonly args?: readonly string[];
  /** Optional extra environment variables merged over the host environment. */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Process sharing strategy:
   * - `'shared'`: multiplex concurrent sessions over one long-lived ACP process.
   * - `'per-session'`: spawn an isolated ACP subprocess for each DSH session.
   */
  readonly processMode?: "shared" | "per-session";
  /** Sort order in DSH's agent-preset roster (default 50). */
  readonly order?: number;
  /** Optional preferred default values keyed by normalized option role or raw option id. */
  readonly defaultOptions?: Readonly<Record<string, string>>;
}

/**
 * Thin, optional vendor-quirk isolation hooks (inspired by Orca's `AcpDialect`
 * and T3 Code's `AcpAdapterFlavor`). The core protocol and driver stay 100%
 * provider-neutral; vendor differences live strictly behind these hooks.
 */
export interface AcpDialect {
  readonly id: string;
  /** Adjust launch argv/env before spawning the ACP process. */
  prepareLaunch?(base: AcpLaunchSpec, ctx: AcpLaunchContext): AcpLaunchSpec;
  /** Adjust `session/new` params (e.g. vendor `_meta` hints). */
  prepareNewSession?(params: AcpNewSessionParams, ctx: AcpLaunchContext): AcpNewSessionParams;
  /** Normalize a raw option descriptor (assign semantic role, rename, filter). */
  normalizeOption?(option: AcpOptionDescriptor): AcpOptionDescriptor | undefined;
  /** Transform or uplift a vendor-specific `session/update` into standard ACP shape. */
  transformUpdate?(
    update: AcpSessionUpdate,
  ): AcpSessionUpdate | readonly AcpSessionUpdate[] | undefined;
  /** Optionally classify in-band agent warning/error notices. */
  classifyNotice?(text: string): AcpNoticeClassification | undefined;
}

export interface AcpAgentRegistration {
  readonly spec: AcpAgentSpec;
  readonly dialect?: AcpDialect;
  readonly source?: "plugin" | "custom";
}

export interface AcpService {
  /** Create a fresh workspace Session directly on the selected ACP driver. */
  createSession(agentId: string, workspaceId: string): Promise<string>;
  /** Register an ACP agent adapter; returns an idempotent disposer. */
  registerAgent(registration: AcpAgentRegistration): () => void;
  /** List all registered ACP agents (plugin-registered and custom-configured). */
  listAgents(): readonly AcpAgentSummary[];
  /** Look up one registered ACP agent by slug. */
  getAgent(id: string): AcpAgentRegistration | undefined;
  /** Resolve an ACP agent id from a DSH preset id (e.g. `acp:agy` -> `agy`). */
  agentIdForPreset(presetId: string | null | undefined): string | undefined;
  /** Probe an ACP agent's live capabilities and config options in a safe temp/target cwd. */
  probeAgent(id: string, cwd?: string): Promise<AcpCapabilitySnapshot>;
  /** Read the current ACP state snapshot for a DSH session (or non-ACP indicator). */
  getSessionSnapshot(sessionId: string): AcpSessionSnapshot;
  /** Update a config option (`model`, `reasoning`, `mode`, etc.) on an ACP session. */
  setSessionConfigOption(
    sessionId: string,
    configId: string,
    value: string,
  ): Promise<AcpSessionSnapshot>;
  /** Resolve a pending `session/request_permission` prompt on an ACP session. */
  answerPermission(
    sessionId: string,
    requestId: string,
    outcome: AcpPermissionOutcome,
  ): Promise<void>;
  /** Subscribe to live snapshot updates for a DSH session. */
  subscribeSession(sessionId: string, listener: (snapshot: AcpSessionSnapshot) => void): () => void;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    acp: AcpService;
  }
}
