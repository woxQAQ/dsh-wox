/**
 * Per-conversation permission gate enforcing MCP identity integrity and
 * symlink-aware DSH `sandbox:policy` containment for native built-in tools.
 */

import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AcpPermissionOutcome,
  AcpScopedPermissionRequest,
  AcpSessionUpdate,
  AcpToolCallMeta,
  AcpToolLocation,
} from "./acp-client.ts";
import {
  AGENT_TOOL_PREFIX,
  CALL_TOOL_NAME,
  MCP_SERVER_NAME,
  type NativeSandboxMode,
  type NativeSessionContext,
} from "./prompt-codec.ts";

const READ_ONLY_BUILTIN_TOOLS = new Set([
  "read_file",
  "view_file",
  "view_file_outline",
  "view_code_item",
  "grep_search",
  "find_by_name",
  "list_dir",
  "search_web",
  "list_resources",
  "read_resource",
]);

const EDIT_BUILTIN_TOOLS = new Set([
  "write_file",
  "edit_file",
  "write_to_file",
  "replace_file_content",
  "multi_replace_file_content",
]);

const EXECUTE_BUILTIN_TOOLS = new Set(["run_command", "manage_task", "send_command_input"]);

/** Built-in `agy` tools that rely on a CLI TUI and cannot interact with DSH Web UI. */
const HEADLESS_UNSUPPORTED_BUILTIN_TOOLS = new Set(["ask_question"]);

interface ReportedToolCall {
  kind?: string;
  serverName?: string;
  toolName?: string;
  name?: string;
  title?: string;
  locations?: { path?: string }[];
  rawInput?: unknown;
  conflict?: boolean;
}

export class PermissionGate {
  private readonly reported = new Map<string, ReportedToolCall>();
  private sandboxMode: NativeSandboxMode | undefined;
  private sessionCwd: string | undefined;
  private writableRoots: readonly string[] = [];
  private advertisedToolNames: ReadonlySet<string> = new Set();

  constructor(private readonly warn: (message: string) => void) {}

  reset(): void {
    this.reported.clear();
    this.advertisedToolNames = new Set();
  }

  setAdvertisedTools(names: ReadonlySet<string>): void {
    this.advertisedToolNames = names;
  }

  configureSandbox(ctx: NativeSessionContext, fallbackCwd: string): void {
    this.sandboxMode = ctx.sandboxMode;
    this.sessionCwd = fallbackCwd;
    const roots: string[] = [];
    const primary = ctx.workspaceRoot ?? fallbackCwd;
    if (primary.length > 0) roots.push(primary);
    for (const extra of ctx.additionalWritableRoots ?? []) {
      if (!roots.includes(extra)) roots.push(extra);
    }
    this.writableRoots = roots;
  }

  /** Record structured tool-call reports emitted over `session/update`. */
  observeUpdate(update: AcpSessionUpdate): void {
    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") {
      return;
    }
    if (typeof update.toolCallId !== "string" || update.toolCallId.length === 0) return;

    const { serverName, toolName, name, conflict: selfConflict } = extractMcpIdentity(update);
    const title = nonEmpty(update.title);
    const kind = typeof update.kind === "string" ? update.kind : undefined;
    const existing = this.reported.get(update.toolCallId);
    const merged: ReportedToolCall = existing === undefined ? {} : { ...existing };
    let conflict = selfConflict === true;

    if (kind !== undefined) {
      if (merged.kind !== undefined && merged.kind !== kind) conflict = true;
      else merged.kind = kind;
    }
    if (serverName !== undefined) {
      if (merged.serverName !== undefined && merged.serverName !== serverName) conflict = true;
      else merged.serverName = serverName;
    }
    if (toolName !== undefined) {
      if (merged.toolName !== undefined && merged.toolName !== toolName) conflict = true;
      else merged.toolName = toolName;
    }
    if (name !== undefined) {
      if (merged.name !== undefined && merged.name !== name) conflict = true;
      else merged.name = name;
    }
    if (title !== undefined && merged.title === undefined) merged.title = title;
    if (Array.isArray(update.locations) && update.locations.length > 0) {
      const incoming = update.locations
        .filter((loc): loc is AcpToolLocation => loc !== null && typeof loc === "object")
        .map((loc) => (typeof loc.path === "string" ? { path: loc.path } : {}));
      merged.locations =
        merged.locations === undefined ? incoming : [...merged.locations, ...incoming];
    }
    if (update.rawInput !== undefined && !isEmptyInput(update.rawInput)) {
      merged.rawInput = update.rawInput;
    }
    if (conflict) merged.conflict = true;
    this.reported.set(update.toolCallId, merged);

    if (conflict) {
      this.warn(`agy-acp: conflicting tool identity for ${String(update.toolCallId)}`);
    }
  }

  /**
   * Evaluate a session-scoped `session/request_permission` request.
   * `mcpHasHandshake` is `undefined` when no MCP tenant is mounted.
   */
  evaluate(
    request: AcpScopedPermissionRequest,
    live: { readonly turnLive: boolean; readonly mcpHasHandshake: boolean | undefined },
  ): AcpPermissionOutcome {
    const pick = (kind: string): AcpPermissionOutcome | undefined => {
      const option = request.options.find((o) => o.kind === kind);
      return option === undefined ? undefined : { outcome: "selected", optionId: option.optionId };
    };
    const reject = (reason: string): AcpPermissionOutcome => {
      this.warn(
        `agy-acp: refused permission (${reason}): ${request.toolCall?.title ?? request.toolCall?.name ?? "unknown"}`,
      );
      return pick("reject_once") ?? { outcome: "cancelled" };
    };

    if (!live.turnLive) return reject("no live turn");
    const toolCallId = request.toolCall?.toolCallId;
    if (typeof toolCallId !== "string" || toolCallId.length === 0) {
      return reject("missing toolCallId");
    }

    const reported = this.reported.get(toolCallId);
    const claimed = extractMcpIdentity(request.toolCall);

    const isProbe =
      reported === undefined &&
      claimed.serverName === undefined &&
      claimed.toolName === undefined &&
      claimed.name === undefined &&
      request.toolCall?.kind === "other" &&
      isEmptyInput(request.toolCall.rawInput);

    const isMcp =
      reported?.serverName !== undefined ||
      claimed.serverName !== undefined ||
      nonEmpty(request.toolCall?.mcpToolName) !== undefined ||
      (request.toolCall?.name ?? reported?.name ?? "").startsWith("mcp_") ||
      (request.toolCall?.title ?? reported?.title ?? "").startsWith("mcp_");

    if (isProbe) {
      if (live.mcpHasHandshake !== true) {
        return reject("probe without completed MCP handshake");
      }
      return pick("allow_once") ?? { outcome: "cancelled" };
    }

    if (isMcp) {
      if (live.mcpHasHandshake === undefined) return reject("no MCP bridge mounted");
      if (reported === undefined) return reject(`unreported MCP call ${toolCallId}`);
      if (reported.conflict === true || claimed.conflict === true) {
        return reject("conflicting MCP tool identity");
      }
      if (claimed.serverName !== undefined && claimed.serverName !== reported.serverName) {
        return reject("MCP server mismatch");
      }
      if (claimed.toolName !== undefined && claimed.toolName !== reported.toolName) {
        return reject("MCP tool mismatch");
      }
      if (reported.serverName !== MCP_SERVER_NAME) {
        return reject(`unknown MCP server ${reported.serverName ?? "(none)"}`);
      }
      const allowed = new Set([...this.advertisedToolNames, CALL_TOOL_NAME]);
      if (reported.toolName === undefined || !allowed.has(reported.toolName)) {
        return reject(`tool not offered: ${reported.toolName ?? "(none)"}`);
      }
      return pick("allow_once") ?? { outcome: "cancelled" };
    }

    // Native built-in tool: reject headless-incompatible UI tools, then enforce DSH sandbox policy.
    if (reported?.conflict === true) return reject("conflicting native tool identity");
    const name = nonEmpty(request.toolCall?.name) ?? reported?.name ?? reported?.toolName;
    const kind = nonEmpty(request.toolCall?.kind) ?? reported?.kind;
    if (name !== undefined && HEADLESS_UNSUPPORTED_BUILTIN_TOOLS.has(name)) {
      return reject(
        `built-in tool "${name}" is unavailable in headless ACP; use DSH ask_user_question instead`,
      );
    }
    const sandboxMode: NativeSandboxMode = this.sandboxMode ?? "workspace-write";

    if (sandboxMode === "danger-full-access") {
      return pick("allow_once") ?? { outcome: "cancelled" };
    }

    if (sandboxMode === "read-only") {
      const isMutating =
        EDIT_BUILTIN_TOOLS.has(name ?? "") ||
        EXECUTE_BUILTIN_TOOLS.has(name ?? "") ||
        kind === "edit" ||
        kind === "delete" ||
        kind === "move" ||
        kind === "execute";
      if (isMutating) return reject("mutating/execute tool denied in read-only mode");
      if (kind === "read" || kind === "search" || READ_ONLY_BUILTIN_TOOLS.has(name ?? "")) {
        return pick("allow_once") ?? { outcome: "cancelled" };
      }
      return reject("tool not allowed in read-only mode");
    }

    // workspace-write
    const isEdit =
      EDIT_BUILTIN_TOOLS.has(name ?? "") || kind === "edit" || kind === "delete" || kind === "move";
    if (isEdit) {
      const rawTargets = collectTargetPaths(reported, request.toolCall);
      if (rawTargets.length === 0)
        return reject("edit missing target path in workspace-write mode");
      const roots = this.writableRoots
        .map((root) => normalizeFsPath(root, this.sessionCwd))
        .filter((r): r is string => r !== undefined);
      if (roots.length === 0) return reject("no writable roots configured");
      for (const rawTarget of rawTargets) {
        const normalized = normalizeFsPath(rawTarget, this.sessionCwd);
        if (normalized === undefined || !roots.some((root) => isPathWithinRoot(normalized, root))) {
          return reject(`target outside workspace-write roots: ${rawTarget}`);
        }
      }
      return pick("allow_once") ?? { outcome: "cancelled" };
    }

    if (
      kind === "read" ||
      kind === "search" ||
      kind === "execute" ||
      kind === "think" ||
      kind === "fetch" ||
      READ_ONLY_BUILTIN_TOOLS.has(name ?? "") ||
      EXECUTE_BUILTIN_TOOLS.has(name ?? "")
    ) {
      return pick("allow_once") ?? { outcome: "cancelled" };
    }

    return reject(`unrecognized built-in tool ${name ?? kind ?? "unknown"}`);
  }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function isEmptyInput(rawInput: unknown): boolean {
  if (rawInput === undefined || rawInput === null) return true;
  if (typeof rawInput === "string") return rawInput.trim().length === 0;
  if (Array.isArray(rawInput)) return rawInput.length === 0;
  if (typeof rawInput === "object") return Object.keys(rawInput).length === 0;
  return false;
}

function parseAgentMcpName(
  name: string | undefined,
): { serverName: string; toolName: string } | undefined {
  if (name === undefined || !name.startsWith(AGENT_TOOL_PREFIX)) return undefined;
  const toolName = name.slice(AGENT_TOOL_PREFIX.length);
  return toolName.length > 0 ? { serverName: MCP_SERVER_NAME, toolName } : undefined;
}

function extractMcpIdentity(
  carrier:
    | {
        mcpServerName?: unknown;
        mcpToolName?: unknown;
        name?: unknown;
        _meta?: AcpToolCallMeta;
      }
    | undefined,
): { serverName?: string; toolName?: string; name?: string; conflict?: boolean } {
  const meta = carrier?._meta;
  const explicitServer =
    nonEmpty(carrier?.mcpServerName) ??
    nonEmpty(meta?.mcpServerName) ??
    nonEmpty(meta?.serverName) ??
    nonEmpty(meta?.server);
  const explicitTool =
    nonEmpty(carrier?.mcpToolName) ??
    nonEmpty(meta?.mcpToolName) ??
    nonEmpty(meta?.toolName) ??
    nonEmpty(meta?.tool);
  const name = nonEmpty(carrier?.name) ?? nonEmpty(meta?.name);
  const parsed = parseAgentMcpName(name);
  const conflict =
    (parsed !== undefined &&
      explicitServer !== undefined &&
      explicitServer !== parsed.serverName) ||
    (parsed !== undefined && explicitTool !== undefined && explicitTool !== parsed.toolName);
  const serverName = explicitServer ?? parsed?.serverName;
  const toolName = explicitTool ?? parsed?.toolName;
  return {
    ...(serverName !== undefined ? { serverName } : {}),
    ...(toolName !== undefined ? { toolName } : {}),
    ...(name !== undefined ? { name } : {}),
    ...(conflict ? { conflict: true } : {}),
  };
}

function normalizeFsPath(
  rawPath: string,
  baseCwd: string | undefined,
  hops = 0,
): string | undefined {
  if (hops > 16) return undefined;
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) return undefined;
  let candidate = trimmed;
  if (candidate.startsWith("file://")) {
    try {
      candidate = fileURLToPath(candidate);
    } catch {
      return undefined;
    }
  }
  let resolved: string;
  if (isAbsolute(candidate)) {
    resolved = resolve(candidate);
  } else {
    if (baseCwd === undefined || baseCwd.trim().length === 0) return undefined;
    resolved = resolve(baseCwd, candidate);
  }
  const suffix: string[] = [];
  let cursor = resolved;
  for (;;) {
    try {
      const real = realpathSync(cursor);
      return suffix.length === 0 ? real : resolve(real, ...suffix);
    } catch {
      try {
        if (lstatSync(cursor).isSymbolicLink()) {
          const linkTarget = readlinkSync(cursor);
          const resolvedLink = isAbsolute(linkTarget)
            ? resolve(linkTarget)
            : resolve(dirname(cursor), linkTarget);
          const combined = suffix.length === 0 ? resolvedLink : resolve(resolvedLink, ...suffix);
          return normalizeFsPath(combined, baseCwd, hops + 1);
        }
      } catch {
        // Non-existent entry; walk up to nearest existing ancestor.
      }
      const parent = dirname(cursor);
      if (parent === cursor) return suffix.length === 0 ? cursor : resolve(cursor, ...suffix);
      suffix.unshift(basename(cursor));
      cursor = parent;
    }
  }
}

function isPathWithinRoot(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function collectTargetPaths(
  reported: ReportedToolCall | undefined,
  toolCall: AcpScopedPermissionRequest["toolCall"],
): string[] {
  const paths: string[] = [];
  const push = (candidate: unknown): void => {
    if (
      typeof candidate === "string" &&
      candidate.trim().length > 0 &&
      !paths.includes(candidate)
    ) {
      paths.push(candidate);
    }
  };
  for (const list of [reported?.locations, toolCall?.locations]) {
    if (!Array.isArray(list)) continue;
    for (const loc of list) {
      if (loc !== null && typeof loc === "object") push((loc as { path?: unknown }).path);
    }
  }
  for (const raw of [reported?.rawInput, toolCall?.rawInput]) {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
    const rec = raw as Record<string, unknown>;
    for (const key of ["Path", "path", "TargetFile", "targetFile", "file_path", "filePath"]) {
      push(rec[key]);
    }
  }
  return paths;
}
