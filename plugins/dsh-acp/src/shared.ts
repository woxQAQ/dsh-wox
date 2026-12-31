/**
 * Host-and-browser shared wire contracts for `dsh-acp`.
 * Zero Node-only imports so both Host ESM and Browser CJS bundles share one source of truth.
 */

export const ACP_PLUGIN_NAME = "acp";
export const ACP_PRESET_PREFIX = "acp:";
export const ACP_TOOL_NAME = "acp_tool";

export const ACP_AGENTS_PATH = "/api/acp.agents";
export const ACP_CREATE_PATH = "/api/acp.create";
export const ACP_PROBE_PATH = "/api/acp.probe";
export const ACP_SESSION_PATH = "/api/acp.session";
export const ACP_EVENTS_PATH = "/api/acp.events";
export const ACP_SET_OPTION_PATH = "/api/acp.set-option";
export const ACP_PERMISSION_PATH = "/api/acp.permission";

export type AcpOptionRole = "model" | "reasoning" | "mode" | "other";

export interface AcpOptionChoice {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
}

export interface AcpOptionDescriptor {
  readonly id: string;
  readonly name: string;
  readonly role: AcpOptionRole;
  readonly category?: string;
  readonly currentValue?: string;
  readonly options: readonly AcpOptionChoice[];
}

export interface AcpCapabilitySnapshot {
  readonly protocolVersion: number;
  readonly agentInfo?: {
    readonly name?: string;
    readonly version?: string;
  };
  readonly loadSession: boolean;
  readonly resumeSession: boolean;
  readonly imageInput: boolean;
  readonly mcpHttp: boolean;
  readonly options: readonly AcpOptionDescriptor[];
  readonly probedAt: number;
}

export interface AcpPermissionOption {
  readonly optionId: string;
  readonly name: string;
  readonly kind: string;
}

export interface AcpPendingPermission {
  readonly requestId: string;
  readonly sessionId: string;
  readonly toolCallId?: string;
  readonly toolName?: string;
  readonly title: string;
  readonly kind?: string;
  readonly command?: string;
  readonly path?: string;
  readonly options: readonly AcpPermissionOption[];
  readonly createdAt: number;
}

export type AcpPermissionOutcome =
  | { readonly outcome: "selected"; readonly optionId: string }
  | { readonly outcome: "cancelled" };

export interface AcpAgentSummary {
  readonly id: string;
  readonly presetId: string;
  readonly name: string;
  readonly description?: string;
  readonly source: "plugin" | "custom";
  readonly processMode: "shared" | "per-session";
  readonly capabilities?: AcpCapabilitySnapshot;
}

export interface AcpSessionSnapshot {
  readonly sessionId: string;
  readonly isAcp: boolean;
  readonly agentId?: string;
  readonly agentName?: string;
  readonly presetId?: string;
  readonly connected: boolean;
  readonly acpSessionId?: string;
  readonly options: readonly AcpOptionDescriptor[];
  readonly pendingPermissions: readonly AcpPendingPermission[];
  readonly capabilities?: AcpCapabilitySnapshot;
  readonly error?: string;
}

export type AcpToolKind =
  | "read"
  | "edit"
  | "delete"
  | "move"
  | "search"
  | "execute"
  | "think"
  | "fetch"
  | "switch_mode"
  | "other";

export type AcpToolStatus = "running" | "completed" | "failed" | "cancelled";

export interface AcpToolDiff {
  readonly path: string;
  readonly oldText: string | null;
  readonly newText: string;
}

/** Structured metadata attached to standard DSH `tool/result.meta.acp` and `tool/call` args. */
export interface AcpToolMeta {
  readonly tool: string;
  readonly acpCallId?: string;
  readonly kind: AcpToolKind;
  readonly status: AcpToolStatus;
  readonly title?: string;
  readonly command?: string;
  readonly cwd?: string;
  readonly path?: string;
  readonly line?: number;
  readonly diffs?: readonly AcpToolDiff[];
  readonly output?: string;
  readonly exitCode?: number;
}

export function presetIdForAcpAgent(agentId: string): string {
  return `${ACP_PRESET_PREFIX}${agentId}`;
}

export function acpAgentIdFromPreset(presetId: string | null | undefined): string | undefined {
  if (typeof presetId !== "string" || !presetId.startsWith(ACP_PRESET_PREFIX)) return undefined;
  const id = presetId.slice(ACP_PRESET_PREFIX.length).trim();
  return id.length > 0 ? id : undefined;
}
