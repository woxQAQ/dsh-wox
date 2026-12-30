/**
 * Pure translation boundary between DeepSeek Harness requests/tools/policies
 * and Antigravity ACP prompts, MCP tool descriptors, permission gates, and
 * in-band status notices.
 */

import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ContentBlock,
  GenerateOptions,
  RequestMessage,
  TokenUsage,
  ToolSchema,
} from "@deepseek-ai/dsh-llm";
import type {
  AcpPermissionOutcome,
  AcpPermissionRequest,
  AcpSessionUpdate,
  AcpToolCallMeta,
  AcpToolLocation,
  AcpUsage,
} from "./acp-client.ts";
import type { BridgeTool } from "./mcp-bridge.ts";
import type { AgyStepDetail, AgyStepDiff, AgyStepKind } from "./step-events.ts";

/** Server name mounted on ACP `mcpServers`; `agy` prefixes tools as `mcp_dsh_<name>`. */
export const MCP_SERVER_NAME = "dsh";
export const AGENT_TOOL_PREFIX = `mcp_${MCP_SERVER_NAME}_`;
export const CALL_TOOL_NAME = "dsh_call_tool";

/** Descriptor for invoking tools activated dynamically after `session/new`. */
export const CALL_TOOL: BridgeTool = {
  name: CALL_TOOL_NAME,
  description:
    "Invoke a dynamically added harness tool by exact DSH name (without mcp_dsh_ prefix).",
  inputSchema: {
    type: "object",
    properties: {
      name: { type: "string", description: "Exact DSH tool name without mcp_dsh_ prefix." },
      arguments: { type: "object", description: "Tool arguments object." },
    },
    required: ["name"],
  },
};

/**
 * DSH workspace/shell/job tools that overlap with `agy`'s native built-in
 * tools and are intentionally excluded from the supplemental MCP bridge.
 */
export const NATIVE_OVERLAPPING_DSH_TOOLS: ReadonlySet<string> = new Set([
  "read",
  "write",
  "edit",
  "bash",
  "glob",
  "grep",
  "working_directory",
  "job_list",
  "job_output",
  "job_kill",
  "list_mcp_resources",
  "list_mcp_resource_templates",
  "read_mcp_resource",
]);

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

const MAX_EAGER_BRIDGE_TOOL_BYTES = 1_350;
export const MAX_BRIDGE_RESULT_BYTES = 9_600;
const REPLAY_BUDGET_BYTES = 160_000;
const HEAD_SHARE = 0.7;

export type NativeSandboxMode = "read-only" | "workspace-write" | "danger-full-access";

export interface NativeSessionContext {
  cwd?: string;
  sandboxMode?: NativeSandboxMode;
  workspaceRoot?: string;
  additionalWritableRoots?: string[];
  teamIdentity?: string;
}

export interface PreparedRequest {
  systemAppend: string;
  systemDigest: string;
  messages: readonly RequestMessage[];
  sessionContext: NativeSessionContext;
  supplementalTools: BridgeTool[];
  /** Exact DSH tool names directly callable on this step. */
  activeToolNames: readonly string[];
  /** True when `options.tools` declares `deferLoading: true` tools that may activate mid-session. */
  hasDeferredTools: boolean;
}

export type AcpPromptBlock =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface ResolvedImage {
  data: string;
  mimeType: string;
}

export type ImageResolver = (
  block: Extract<ContentBlock, { type: "image" }>,
) => Promise<ResolvedImage | undefined>;

export interface ReportedToolCall {
  kind?: string;
  serverName?: string;
  toolName?: string;
  name?: string;
  title?: string;
  locations?: { path?: string }[];
  rawInput?: unknown;
  conflict?: boolean;
}

export interface PermissionContext {
  sessionId: string | undefined;
  tenantKey: string | undefined;
  turnLive: boolean;
  sandboxMode: NativeSandboxMode | undefined;
  sessionCwd: string | undefined;
  writableRoots: readonly string[];
  reportedToolCalls: ReadonlyMap<string, ReportedToolCall>;
  advertisedToolNames: ReadonlySet<string>;
}

export type AgentNoticeVerdict =
  | { kind: "emit" }
  | { kind: "hold" }
  | { kind: "drop" }
  | {
      kind: "error";
      code: "TRANSPORT" | "RATE_LIMIT" | "QUOTA" | "AUTH" | "INVALID_REQUEST";
      message: string;
    };

export function digest(value: unknown): string {
  return createHash("sha256")
    .update(typeof value === "string" ? value : JSON.stringify(value))
    .digest("hex");
}

export function textOf(content: readonly ContentBlock[]): string {
  return content
    .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
    .map((b) => b.text)
    .join("\n");
}

function messageSourceKind(message: RequestMessage): string | undefined {
  const source = (message as { source?: { kind?: unknown } }).source;
  return typeof source?.kind === "string" ? source.kind : undefined;
}

function stripSystemReminder(raw: string): string {
  const trimmed = raw.trim();
  const match = /^<system-reminder>\s*([\s\S]*?)\s*<\/system-reminder>$/i.exec(trimmed);
  return match?.[1] !== undefined ? match[1].trim() : trimmed;
}

function parseWorkingDirectory(text: string): string | undefined {
  const quoted = /Current working directory:\s*("(?:\\.|[^"\\])*")/.exec(text);
  if (quoted?.[1] !== undefined) {
    try {
      const parsed: unknown = JSON.parse(quoted[1]);
      if (typeof parsed === "string" && parsed.length > 0) return parsed;
    } catch {
      // Ignore malformed JSON string.
    }
  }
  const bare = /Current working directory:\s*([^\r\n"]+?)\.?\s*(?:\r?\n|$)/.exec(text);
  return bare?.[1] !== undefined && bare[1].trim().length > 0 ? bare[1].trim() : undefined;
}

function parseSandboxPolicy(
  text: string,
): Pick<NativeSessionContext, "sandboxMode" | "workspaceRoot" | "additionalWritableRoots"> {
  const modeMatch =
    /\bCurrent DSH file policy:\s*(read-only|workspace-write|danger-full-access)\b/.exec(text);
  if (modeMatch?.[1] === undefined) return {};
  const sandboxMode = modeMatch[1] as NativeSandboxMode;
  let workspaceRoot: string | undefined;
  const rootMatch = /\bunder the session workspace:\s*("(?:\\.|[^"\\])*")/.exec(text);
  if (rootMatch?.[1] !== undefined) {
    try {
      const parsed: unknown = JSON.parse(rootMatch[1]);
      if (typeof parsed === "string" && parsed.length > 0) workspaceRoot = parsed;
    } catch {
      // Ignore malformed JSON string.
    }
  }
  let additionalWritableRoots: string[] | undefined;
  const extraMatch =
    /\bAdditional writable directories:\s*(\[(?:\s*"(?:\\.|[^"\\])*"\s*,?)*\])/.exec(text);
  if (extraMatch?.[1] !== undefined) {
    try {
      const parsed: unknown = JSON.parse(extraMatch[1]);
      if (Array.isArray(parsed)) {
        const dirs = parsed.filter(
          (item): item is string => typeof item === "string" && item.length > 0,
        );
        if (dirs.length > 0) additionalWritableRoots = dirs;
      }
    } catch {
      // Ignore malformed array.
    }
  }
  return {
    sandboxMode,
    ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
    ...(additionalWritableRoots !== undefined ? { additionalWritableRoots } : {}),
  };
}

function parseRuntimeContext(message: RequestMessage): {
  cleared: boolean;
  isSnapshot: boolean;
  entry: NativeSessionContext;
} {
  const rawText = stripSystemReminder(textOf(message.content));
  if (/^Current runtime context:\s*none\b/i.test(rawText)) {
    return { cleared: true, isSnapshot: true, entry: {} };
  }
  const source = (message as { source?: { form?: unknown; sections?: unknown } }).source;
  const sections = Array.isArray(source?.sections)
    ? (source.sections as { name?: unknown; text?: unknown }[])
    : undefined;
  const isSnapshot =
    source?.form === "snapshot" ||
    /This snapshot supersedes earlier runtime-context snapshots/i.test(rawText);

  let cwd: string | undefined;
  let policy: Pick<
    NativeSessionContext,
    "sandboxMode" | "workspaceRoot" | "additionalWritableRoots"
  > = {};
  let teamIdentity: string | undefined;

  if (sections !== undefined) {
    for (const sec of sections) {
      if (sec === null || typeof sec !== "object") continue;
      const secText = typeof sec.text === "string" ? sec.text : "";
      if (sec.name === "working-directory:current") {
        cwd = parseWorkingDirectory(secText) ?? cwd;
      } else if (sec.name === "sandbox:policy") {
        const parsed = parseSandboxPolicy(secText);
        if (parsed.sandboxMode !== undefined) policy = parsed;
      } else if (sec.name === "team:identity") {
        const trimmed = secText.trim();
        if (trimmed.length > 0) teamIdentity = trimmed;
      }
    }
  }
  cwd ??= parseWorkingDirectory(rawText);
  if (policy.sandboxMode === undefined) policy = parseSandboxPolicy(rawText);

  return {
    cleared: false,
    isSnapshot,
    entry: {
      ...(cwd !== undefined ? { cwd } : {}),
      ...policy,
      ...(teamIdentity !== undefined ? { teamIdentity } : {}),
    },
  };
}

/** Resolve active tool schemas under direct declarations or `toolUpdate: 'in-history'`. */
export function resolveActiveToolSchemas(
  rawTools: readonly ToolSchema[] | undefined,
  messages: readonly RequestMessage[],
): ToolSchema[] {
  if (rawTools === undefined || rawTools.length === 0) return [];
  const byName = new Map(rawTools.map((t) => [t.name, t]));
  const active = new Map<string, ToolSchema>();
  for (const tool of rawTools) {
    if (tool.deferLoading !== true) active.set(tool.name, tool);
  }
  for (const message of messages) {
    if (message.role !== "developer") continue;
    for (const block of message.content) {
      if (block.type === "tool-addition") {
        const schema = byName.get(block.toolName);
        if (schema !== undefined) {
          const { deferLoading: _defer, ...rest } = schema;
          active.set(block.toolName, rest);
        }
      } else if (block.type === "tool-removal") {
        active.delete(block.toolName);
      }
    }
  }
  return [...active.values()];
}

function shortenText(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (clean.length <= maxChars) return clean;
  const sentenceEnd = clean.indexOf(". ");
  if (sentenceEnd >= 32 && sentenceEnd + 1 <= maxChars) return clean.slice(0, sentenceEnd + 1);
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function compactSchemaNode(value: unknown, maxDescChars: number): unknown {
  if (Array.isArray(value)) return value.map((item) => compactSchemaNode(item, maxDescChars));
  if (value === null || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === "description" && typeof entry === "string") {
      if (maxDescChars > 0) out[key] = shortenText(entry, maxDescChars);
      continue;
    }
    out[key] = compactSchemaNode(entry, maxDescChars);
  }
  return out;
}

function compactBridgeTool(tool: BridgeTool): BridgeTool {
  if (Buffer.byteLength(JSON.stringify(tool), "utf8") <= MAX_EAGER_BRIDGE_TOOL_BYTES) return tool;
  const pass1: BridgeTool = {
    name: tool.name,
    description: shortenText(tool.description, 220),
    inputSchema: compactSchemaNode(tool.inputSchema, 90) as Record<string, unknown>,
  };
  if (Buffer.byteLength(JSON.stringify(pass1), "utf8") <= MAX_EAGER_BRIDGE_TOOL_BYTES) return pass1;
  return {
    name: tool.name,
    description: shortenText(tool.description, 140),
    inputSchema: compactSchemaNode(tool.inputSchema, 0) as Record<string, unknown>,
  };
}

/**
 * Filter out tools overlapping with `agy` built-ins, compacting oversized
 * schemas for eager MCP loading while preserving compacted full descriptions
 * for `<harness_tool_contracts>`.
 */
export function toSupplementalBridgeTools(tools: readonly ToolSchema[]): {
  tools: BridgeTool[];
  fullContracts: string;
} {
  const bridgeTools: BridgeTool[] = [];
  const compactedContracts: string[] = [];

  for (const t of tools) {
    if (NATIVE_OVERLAPPING_DSH_TOOLS.has(t.name)) continue;
    const parameters =
      t.parameters.type === undefined ? { type: "object", ...t.parameters } : t.parameters;
    const raw: BridgeTool = {
      name: t.name,
      description: t.description,
      inputSchema: parameters as Record<string, unknown>,
    };
    const compacted = compactBridgeTool(raw);
    bridgeTools.push(compacted);
    if (compacted !== raw && t.description.trim().length > 0) {
      compactedContracts.push(`### ${AGENT_TOOL_PREFIX}${t.name}\n${t.description.trim()}`);
    }
  }

  const fullContracts =
    compactedContracts.length > 0
      ? `<harness_tool_contracts>\nFull instructions for compacted DeepSeek Harness MCP tools:\n\n${compactedContracts.join("\n\n")}\n</harness_tool_contracts>`
      : "";
  return { tools: bridgeTools, fullContracts };
}

/**
 * Extract native session context, lifted system appendix, filtered messages,
 * and non-overlapping supplemental MCP tools from a DSH `GenerateOptions`.
 */
export function prepareRequest(options: GenerateOptions): PreparedRequest {
  const isAuxiliary = options.purpose !== undefined;
  const leadingSystems: string[] = [];
  if (options.system !== undefined && options.system.length > 0) {
    leadingSystems.push(options.system);
  }

  let idx = 0;
  for (const msg of options.messages) {
    if (msg.role !== "system") break;
    const text = textOf(msg.content);
    if (text.length > 0) leadingSystems.push(text);
    idx += 1;
  }

  const liftedRules: string[] = [];
  const remaining: RequestMessage[] = [];
  let sessionContext: NativeSessionContext = {};
  let sawAssistant = false;

  for (let i = idx; i < options.messages.length; i += 1) {
    const msg = options.messages[i]!;
    if (msg.role === "assistant") sawAssistant = true;
    const kind = messageSourceKind(msg);

    if (!sawAssistant && msg.role === "user" && kind === "agent-instructions") {
      const cleaned = stripSystemReminder(textOf(msg.content));
      if (cleaned.length > 0) liftedRules.push(cleaned);
      continue;
    }

    if (msg.role === "user" && kind === "runtime-context") {
      const parsed = parseRuntimeContext(msg);
      if (parsed.cleared) {
        sessionContext = {};
      } else if (parsed.isSnapshot) {
        sessionContext = { ...parsed.entry };
      } else {
        sessionContext = { ...sessionContext, ...parsed.entry };
      }
      continue;
    }

    remaining.push(msg);
  }

  const activeSchemas = resolveActiveToolSchemas(options.tools, remaining);
  const hasDeferredTools =
    !isAuxiliary && (options.tools?.some((t) => t.deferLoading === true) ?? false);
  const { tools: supplementalTools, fullContracts } = isAuxiliary
    ? { tools: [] as BridgeTool[], fullContracts: "" }
    : toSupplementalBridgeTools(activeSchemas);
  const activeToolNames = supplementalTools.map((t) => t.name);

  const appendParts: string[] = [];
  if (isAuxiliary) {
    // Auxiliary calls (title generation, compaction) carry task-specific system prompts.
    if (leadingSystems.length > 0) appendParts.push(leadingSystems.join("\n\n"));
  } else {
    // Main turns keep `agy`'s native identity and built-in workspace tools; we only
    // append workspace rules, team identity, and supplemental MCP tool guidance.
    if (liftedRules.length > 0) {
      appendParts.push(`<user_rules>\n${liftedRules.join("\n\n")}\n</user_rules>`);
    }
    if (sessionContext.teamIdentity !== undefined) {
      appendParts.push(sessionContext.teamIdentity);
    }
    if (supplementalTools.length === 1 && supplementalTools[0]?.name === "run_code") {
      appendParts.push(
        `DeepSeek Harness is running in PTC mode: \`${AGENT_TOOL_PREFIX}run_code\` is the ONLY directly callable harness MCP tool. Use your built-in tools for workspace file/shell operations, and invoke harness capabilities (such as skill, todo, subagents, or ask_user_question) through \`${AGENT_TOOL_PREFIX}run_code\` instead of calling them directly. Never call your built-in \`ask_question\` tool (it has no interactive UI in this host); ask clarifying questions via \`ask_user_question\` inside \`${AGENT_TOOL_PREFIX}run_code\`.`,
      );
    } else if (supplementalTools.length > 0) {
      const names = supplementalTools.map((t) => `${AGENT_TOOL_PREFIX}${t.name}`).join(", ");
      const hasAskUser = supplementalTools.some((t) => t.name === "ask_user_question");
      const askGuidance = hasAskUser
        ? ` Never call your built-in \`ask_question\` tool (it has no interactive UI in this host); always use \`${AGENT_TOOL_PREFIX}ask_user_question\` instead.`
        : "";
      appendParts.push(
        `DeepSeek Harness supplemental tools are available via MCP (${names}). Use your built-in tools for file/shell operations and these MCP tools for harness features (subagents, skills, todos, questions, workflows).${askGuidance}`,
      );
    }
    if (fullContracts.length > 0) {
      appendParts.push(fullContracts);
    }
  }

  const systemAppend = appendParts.filter(Boolean).join("\n\n");
  return {
    systemAppend,
    systemDigest: digest(systemAppend),
    messages: remaining,
    sessionContext,
    supplementalTools,
    activeToolNames,
    hasDeferredTools,
  };
}

/** Render a `<harness_tool_update>` block when supplemental tools change mid-session. */
export function consumeToolDelta(
  advertisedNames: ReadonlySet<string>,
  knownTools: Map<string, string>,
  tools: readonly BridgeTool[],
): string {
  const lines: string[] = [];
  const active = new Set<string>();
  for (const tool of tools) {
    active.add(tool.name);
    const hash = digest(tool);
    if (knownTools.get(tool.name) === hash) continue;
    knownTools.set(tool.name, hash);
    if (advertisedNames.has(tool.name)) {
      lines.push(`[tool restored: ${AGENT_TOOL_PREFIX}${tool.name}]`);
    } else {
      lines.push(
        `[tool available via ${AGENT_TOOL_PREFIX}${CALL_TOOL_NAME} with {"name":"${tool.name}","arguments":{...}}]: ${JSON.stringify({ name: tool.name, description: tool.description, parameters: tool.inputSchema })}`,
      );
    }
  }
  for (const name of [...knownTools.keys()]) {
    if (!active.has(name)) {
      knownTools.delete(name);
      lines.push(`[tool disabled: ${name}]`);
    }
  }
  return lines.length > 0
    ? `<harness_tool_update>\n${lines.join("\n")}\n</harness_tool_update>`
    : "";
}

function renderHistoryMessage(message: RequestMessage): string {
  switch (message.role) {
    case "user":
    case "developer":
    case "system": {
      const parts: string[] = [];
      for (const block of message.content) {
        if (block.type === "text" && block.text.length > 0) parts.push(block.text);
        else if (block.type === "image") parts.push("[image omitted in history replay]");
      }
      return parts.length > 0 ? `[${message.role}]\n${parts.join("\n")}` : "";
    }
    case "assistant": {
      const parts: string[] = [];
      for (const block of message.content) {
        if (block.type === "text" && block.text.length > 0) parts.push(block.text);
        else if (block.type === "tool-call") {
          parts.push(
            `[tool-call ${AGENT_TOOL_PREFIX}${block.name} id=${block.id}] ${block.arguments}`,
          );
        }
      }
      return parts.length > 0 ? `[assistant]\n${parts.join("\n")}` : "";
    }
    case "tool": {
      const body = textOf(message.content);
      const tag = message.isError ? "tool-error" : "tool-result";
      return `[${tag} id=${message.toolCallId}]\n${boundToolOutput(body, 4_096)}`;
    }
  }
}

function buildReplayTranscript(history: readonly RequestMessage[]): string {
  if (history.length === 0) return "";
  const entries = history.map(renderHistoryMessage).filter(Boolean);
  if (entries.length === 0) return "";

  const kept: string[] = [];
  let usedBytes = 0;
  let omitted = 0;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const entry = entries[i]!;
    const cost = Buffer.byteLength(entry, "utf8") + 2;
    if (usedBytes + cost > REPLAY_BUDGET_BYTES && kept.length > 0) {
      omitted += 1;
      continue;
    }
    kept.unshift(entry);
    usedBytes += cost;
  }

  const header = omitted > 0 ? `[... ${omitted} earlier history messages omitted ...]\n\n` : "";
  return `<dsh_history>\n${header}${kept.join("\n\n")}\n</dsh_history>\n\n`;
}

/** Build ACP prompt content blocks from optional history replay, tool delta, and live input messages. */
export async function buildPromptBlocks(input: {
  history: readonly RequestMessage[];
  messages: readonly RequestMessage[];
  deferredToolNames?: ReadonlyMap<string, string> | undefined;
  toolDelta?: string;
  imageResolver?: ImageResolver | undefined;
  allowImages: boolean;
}): Promise<AcpPromptBlock[]> {
  const blocks: AcpPromptBlock[] = [];
  const prefixParts: string[] = [];
  if (input.history.length > 0) {
    const replay = buildReplayTranscript(input.history);
    if (replay.length > 0) prefixParts.push(replay);
  }
  if (input.toolDelta !== undefined && input.toolDelta.length > 0) {
    prefixParts.push(input.toolDelta);
  }
  if (prefixParts.length > 0) {
    blocks.push({ type: "text", text: prefixParts.join("\n\n") });
  }

  for (const msg of input.messages) {
    if (msg.role === "tool") {
      const textParts: string[] = [];
      const imageBlocks: AcpPromptBlock[] = [];
      for (const block of msg.content) {
        if (block.type === "text" && block.text.length > 0) {
          textParts.push(block.text);
        } else if (block.type === "image") {
          if (input.allowImages && !block.offloaded && input.imageResolver !== undefined) {
            const resolved = await input.imageResolver(block);
            if (resolved !== undefined) {
              imageBlocks.push({ type: "image", data: resolved.data, mimeType: resolved.mimeType });
              continue;
            }
          }
          imageBlocks.push({ type: "text", text: "[image attachment]" });
        }
      }
      const toolName = input.deferredToolNames?.get(msg.toolCallId);
      const label = toolName !== undefined ? `${AGENT_TOOL_PREFIX}${toolName}` : "harness tool";
      const status = msg.isError === true ? "error" : "ok";
      const body = boundToolOutput(textParts.join("\n"));
      blocks.push({
        type: "text",
        text: [
          "[DeepSeek Harness deferred tool result]",
          `Tool: ${label} (id=${msg.toolCallId}, status=${status})`,
          "The earlier MCP HTTP wait ended before DeepSeek Harness finished executing this tool. Here is the completed result:",
          `<tool_result name="${toolName ?? "unknown"}" id="${msg.toolCallId}">`,
          body,
          "</tool_result>",
          "Continue the task using this tool result.",
        ].join("\n"),
      });
      blocks.push(...imageBlocks);
      continue;
    }

    for (const block of msg.content) {
      if (block.type === "text" && block.text.length > 0) {
        blocks.push({ type: "text", text: block.text });
      } else if (block.type === "image") {
        if (input.allowImages && !block.offloaded && input.imageResolver !== undefined) {
          const resolved = await input.imageResolver(block);
          if (resolved !== undefined) {
            blocks.push({ type: "image", data: resolved.data, mimeType: resolved.mimeType });
            continue;
          }
        }
        blocks.push({ type: "text", text: "[image attachment]" });
      }
    }
  }

  if (blocks.length === 0) {
    blocks.push({ type: "text", text: "Continue the task from the latest context above." });
  } else if (input.messages.length === 0 && input.history.at(-1)?.role === "tool") {
    blocks.push({ type: "text", text: "Continue the task using the latest tool result above." });
  }
  return blocks;
}

/** Bound MCP tool output below `agy`'s 10,240-byte middle-truncation threshold. */
export function boundToolOutput(text: string, maxBytes: number = MAX_BRIDGE_RESULT_BYTES): string {
  const totalBytes = Buffer.byteLength(text, "utf8");
  if (totalBytes <= maxBytes) return text;

  const lines = text.split("\n");
  const markerReserve = 160;
  const budget = Math.max(64, maxBytes - markerReserve);
  const headBudget = Math.floor(budget * HEAD_SHARE);
  const tailBudget = budget - headBudget;

  let headCount = 0;
  let headBytes = 0;
  while (headCount < lines.length) {
    const cost = Buffer.byteLength(lines[headCount]!, "utf8") + (headCount > 0 ? 1 : 0);
    if (headBytes + cost > headBudget) break;
    headBytes += cost;
    headCount += 1;
  }

  let tailCount = 0;
  let tailBytes = 0;
  while (tailCount < lines.length - headCount) {
    const cost =
      Buffer.byteLength(lines[lines.length - 1 - tailCount]!, "utf8") + (tailCount > 0 ? 1 : 0);
    if (tailBytes + cost > tailBudget) break;
    tailBytes += cost;
    tailCount += 1;
  }

  const head =
    headCount > 0 ? lines.slice(0, headCount).join("\n") : utf8Head(lines[0] ?? "", headBudget);
  const tail =
    tailCount > 0
      ? lines.slice(lines.length - tailCount).join("\n")
      : utf8Tail(lines.at(-1) ?? "", tailBudget);
  const omittedBytes = Math.max(
    0,
    totalBytes - Buffer.byteLength(head, "utf8") - Buffer.byteLength(tail, "utf8"),
  );
  const omittedLines = Math.max(0, lines.length - headCount - tailCount);
  const bounded = `${head}\n[... ${omittedBytes} bytes (${omittedLines} lines) omitted to fit MCP limit ...]\n${tail}`;
  return Buffer.byteLength(bounded, "utf8") <= maxBytes ? bounded : utf8Head(bounded, maxBytes);
}

function utf8Head(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let end = Math.max(0, maxBytes);
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return buf.subarray(0, end).toString("utf8");
}

function utf8Tail(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.length <= maxBytes) return text;
  let start = buf.length - Math.max(0, maxBytes);
  while (start < buf.length && ((buf[start] ?? 0) & 0xc0) === 0x80) start += 1;
  return buf.subarray(start).toString("utf8");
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

/** Record structured tool-call reports emitted by `agy` over `session/update`. */
export function recordReportedToolCall(
  table: Map<string, ReportedToolCall>,
  update: AcpSessionUpdate,
): "created" | "merged" | "conflict" | undefined {
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update")
    return undefined;
  if (typeof update.toolCallId !== "string" || update.toolCallId.length === 0) return undefined;

  const { serverName, toolName, name, conflict: selfConflict } = extractMcpIdentity(update);
  const title = nonEmpty(update.title);
  const kind = typeof update.kind === "string" ? update.kind : undefined;
  const existing = table.get(update.toolCallId);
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
  table.set(update.toolCallId, merged);
  if (conflict) return "conflict";
  return existing === undefined ? "created" : "merged";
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
  toolCall: AcpPermissionRequest["toolCall"],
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

/**
 * Evaluate `session/request_permission` for both native `agy` built-in tools
 * (enforcing DSH `sandbox:policy`) and supplemental DSH MCP tools.
 */
export function evaluatePermission(
  state: PermissionContext,
  request: AcpPermissionRequest,
  port: {
    hasHandshake(tenantKey: string): boolean;
    warn(message: string): void;
  },
): AcpPermissionOutcome {
  const pick = (kind: string): AcpPermissionOutcome | undefined => {
    const option = request.options.find((o) => o.kind === kind);
    return option === undefined ? undefined : { outcome: "selected", optionId: option.optionId };
  };
  const reject = (reason: string): AcpPermissionOutcome => {
    port.warn(
      `agy-acp: refused permission (${reason}): ${request.toolCall?.title ?? request.toolCall?.name ?? "unknown"}`,
    );
    return pick("reject_once") ?? { outcome: "cancelled" };
  };

  if (state.sessionId === undefined || request.sessionId !== state.sessionId)
    return reject("session mismatch");
  if (!state.turnLive) return reject("no live turn");
  const toolCallId = request.toolCall?.toolCallId;
  if (typeof toolCallId !== "string" || toolCallId.length === 0)
    return reject("missing toolCallId");

  const reported = state.reportedToolCalls.get(toolCallId);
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
    if (state.tenantKey === undefined || !port.hasHandshake(state.tenantKey)) {
      return reject("probe without completed MCP handshake");
    }
    return pick("allow_once") ?? { outcome: "cancelled" };
  }

  if (isMcp) {
    if (state.tenantKey === undefined) return reject("no MCP bridge mounted");
    if (reported === undefined) return reject(`unreported MCP call ${toolCallId}`);
    if (reported.conflict === true || claimed.conflict === true)
      return reject("conflicting MCP tool identity");
    if (claimed.serverName !== undefined && claimed.serverName !== reported.serverName)
      return reject("MCP server mismatch");
    if (claimed.toolName !== undefined && claimed.toolName !== reported.toolName)
      return reject("MCP tool mismatch");
    if (reported.serverName !== MCP_SERVER_NAME)
      return reject(`unknown MCP server ${reported.serverName ?? "(none)"}`);
    const allowed = new Set([...state.advertisedToolNames, CALL_TOOL_NAME]);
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
  const sandboxMode: NativeSandboxMode = state.sandboxMode ?? "workspace-write";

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
    if (rawTargets.length === 0) return reject("edit missing target path in workspace-write mode");
    const roots = state.writableRoots
      .map((root) => normalizeFsPath(root, state.sessionCwd))
      .filter((r): r is string => r !== undefined);
    if (roots.length === 0) return reject("no writable roots configured");
    for (const rawTarget of rawTargets) {
      const normalized = normalizeFsPath(rawTarget, state.sessionCwd);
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

const AGENT_RETRY_NOTICE = /^\s*⚠\ufe0f?\s*(?:Error:\s*)?API error \(attempt \d+\)/i;
const WARNING_PREFIX = /^\s*⚠\ufe0f?(?:\s*e(?:r(?:r(?:o(?:r:?)?)?)?)?)?\s*$/i;
const QUOTA_PATTERNS = [
  "individual quota reached",
  "quota exceeded",
  "quota limit",
  "quota reached",
  "you have exhausted your capacity on this model",
  "insufficient quota",
  "insufficient credits",
] as const;
const AUTH_PATTERNS = [
  "unauthenticated",
  "authentication required",
  "not logged in",
  "not signed in",
  "invalid_grant",
  "validation_required",
] as const;

/**
 * Classify buffered `agent_message_chunk` text against `agy`'s known in-band
 * warning/error notices so terminal upstream failures map to `LlmError` codes
 * instead of leaking as assistant prose.
 */
export function classifyAgentNotice(raw: string, final = false): AgentNoticeVerdict {
  const normalized = raw.replace(/⚠\ufe0f/g, "⚠");
  if (AGENT_RETRY_NOTICE.test(normalized)) return { kind: "drop" };

  const trimmed = normalized.trimStart();
  if (!trimmed.startsWith("⚠")) {
    const lower = trimmed.toLowerCase();
    if (lower.startsWith("there was a network issue connecting to the server")) {
      return final
        ? { kind: "error", code: "TRANSPORT", message: trimmed.trim() }
        : { kind: "hold" };
    }
    if (lower.startsWith("our servers are experiencing high traffic right now")) {
      return final
        ? { kind: "error", code: "RATE_LIMIT", message: trimmed.trim() }
        : { kind: "hold" };
    }
    if (
      lower.startsWith("individual quota reached.") ||
      lower.startsWith("you have exhausted your capacity on this model")
    ) {
      return final ? { kind: "error", code: "QUOTA", message: trimmed.trim() } : { kind: "hold" };
    }
    return { kind: "emit" };
  }

  if (!final && WARNING_PREFIX.test(normalized)) return { kind: "hold" };
  const lineEnded = normalized.slice(normalized.indexOf("⚠") + 1).includes("\n");
  if (!final && !lineEnded) return { kind: "hold" };

  const body =
    trimmed
      .replace(/^⚠\s*(?:Error:\s*)?/i, "")
      .split("\n")[0]
      ?.trim() ?? "";
  const lower = body.toLowerCase();
  if (lower.startsWith("resource_exhausted")) {
    const isQuota =
      QUOTA_PATTERNS.some((p) => lower.includes(p)) ||
      /weekly limit|(?:five|5)[- ]?hour limit/i.test(lower);
    return { kind: "error", code: isQuota ? "QUOTA" : "RATE_LIMIT", message: body };
  }
  if (QUOTA_PATTERNS.some((p) => lower.startsWith(p))) {
    return { kind: "error", code: "QUOTA", message: body };
  }
  if (AUTH_PATTERNS.some((p) => lower.startsWith(p))) {
    return { kind: "error", code: "AUTH", message: body };
  }
  if (lower.startsWith("invalid_argument (code 400):")) {
    return { kind: "error", code: "INVALID_REQUEST", message: body };
  }
  return { kind: "emit" };
}

export interface NormalizeUsageOptions {
  /** Authoritative current single-request context occupancy from ACP `usage_update.used`. */
  contextUsed?: number | undefined;
  /** Estimated number of internal model calls in this turn (fallback divisor when `contextUsed` is absent). */
  internalCalls?: number | undefined;
}

/**
 * Fallback converter from cumulative ACP `AcpUsage` + optional `usage_update.used`
 * into a single-step disjoint DSH `TokenUsage` when the ACP peer does not emit
 * per-call `_meta.antigravity.turnUsage` snapshots.
 *
 * `agy acp`'s `inputTokens` is already uncached input (disjoint from
 * `cachedReadTokens` / `cachedWriteTokens`).
 */
export function normalizeUsage(
  usage: AcpUsage | undefined,
  options: NormalizeUsageOptions = {},
): TokenUsage | undefined {
  const rawInput = Math.max(0, usage?.inputTokens ?? 0);
  const rawCacheRead = Math.max(0, usage?.cachedReadTokens ?? 0);
  const rawCacheWrite = Math.max(0, usage?.cachedWriteTokens ?? 0);
  const output = Math.max(0, usage?.outputTokens ?? 0);
  const rawThought = Math.max(0, usage?.thoughtTokens ?? 0);
  const rawPromptSum = rawInput + rawCacheRead + rawCacheWrite;

  const contextUsed =
    options.contextUsed !== undefined &&
    Number.isFinite(options.contextUsed) &&
    options.contextUsed > 0
      ? Math.round(options.contextUsed)
      : undefined;

  let input: number;
  let cacheRead: number;
  let cacheWrite: number;

  if (contextUsed !== undefined && rawPromptSum > 0) {
    // Anchor prompt occupancy to ACP's live `usage_update.used` while preserving
    // the real cache-read/write ratios observed in `result.usage`.
    const promptBudget = Math.max(0, contextUsed - output);
    const targetPrompt = promptBudget > 0 ? promptBudget : contextUsed;
    const ratio = Math.min(1, targetPrompt / rawPromptSum);
    cacheRead = Math.round(rawCacheRead * ratio);
    cacheWrite = Math.round(rawCacheWrite * ratio);
    input = Math.max(0, targetPrompt - cacheRead - cacheWrite);
  } else if (contextUsed !== undefined) {
    input = contextUsed;
    cacheRead = 0;
    cacheWrite = 0;
  } else {
    const divisor = Math.max(1, options.internalCalls ?? 1);
    input = Math.round(rawInput / divisor);
    cacheRead = Math.round(rawCacheRead / divisor);
    cacheWrite = Math.round(rawCacheWrite / divisor);
  }

  const reasoning = rawThought > 0 ? Math.min(output, rawThought) : 0;
  const total = input + cacheRead + cacheWrite + output;

  if (total === 0 && output === 0 && input === 0) return undefined;
  return {
    inputTokens: input,
    outputTokens: output,
    totalTokens: total,
    ...(cacheRead > 0 ? { cacheReadTokens: cacheRead } : {}),
    ...(cacheWrite > 0 ? { cacheWriteTokens: cacheWrite } : {}),
    ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
  };
}

interface CumulativeUsageSnapshot {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly thoughtTokens: number;
}

const ZERO_USAGE: CumulativeUsageSnapshot = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  thoughtTokens: 0,
};

function toUsageSnapshot(usage: AcpUsage): CumulativeUsageSnapshot {
  return {
    inputTokens: Math.max(0, Math.round(usage.inputTokens ?? 0)),
    outputTokens: Math.max(0, Math.round(usage.outputTokens ?? 0)),
    cacheReadTokens: Math.max(0, Math.round(usage.cachedReadTokens ?? 0)),
    cacheWriteTokens: Math.max(0, Math.round(usage.cachedWriteTokens ?? 0)),
    thoughtTokens: Math.max(0, Math.round(usage.thoughtTokens ?? 0)),
  };
}

/**
 * Tracks cumulative `agy acp` `turnUsage` snapshots emitted on every internal
 * model call (`usage_update._meta.antigravity.turnUsage`), converting them into
 * exact per-step DSH `TokenUsage` values:
 * - Prompt buckets (`inputTokens`, `cacheReadTokens`, `cacheWriteTokens`) reflect
 *   the latest single internal call's exact occupancy (anchoring `ContextMeter`
 *   and auto-compaction without inflating by multi-call turn sums).
 * - Output buckets (`outputTokens`, `reasoningTokens`) reflect the exact delta
 *   generated during the current DSH step, so `dsh-session-stats` pairs each
 *   step's output with its own decode window instead of piling turn totals onto
 *   the final step.
 */
export class TurnUsageTracker {
  private prevTurn: CumulativeUsageSnapshot = ZERO_USAGE;
  private stepBase: CumulativeUsageSnapshot = ZERO_USAGE;
  private lastCallPrompt: { input: number; cacheRead: number; cacheWrite: number } | undefined;
  private latestContextUsed: number | undefined;
  private sawTurnUsage = false;
  private dirty = false;

  observeUpdate(update: AcpSessionUpdate): void {
    if (typeof update.used === "number" && Number.isFinite(update.used) && update.used > 0) {
      this.latestContextUsed = Math.round(update.used);
    }
    const turnUsage = update.usage ?? update._meta?.antigravity?.turnUsage;
    if (turnUsage !== undefined) {
      this.observeTurnUsage(turnUsage);
    }
  }

  private observeTurnUsage(usage: AcpUsage): void {
    const curr = toUsageSnapshot(usage);
    const dInput = Math.max(0, curr.inputTokens - this.prevTurn.inputTokens);
    const dCacheRead = Math.max(0, curr.cacheReadTokens - this.prevTurn.cacheReadTokens);
    const dCacheWrite = Math.max(0, curr.cacheWriteTokens - this.prevTurn.cacheWriteTokens);
    const dOutput = Math.max(0, curr.outputTokens - this.prevTurn.outputTokens);
    const dThought = Math.max(0, curr.thoughtTokens - this.prevTurn.thoughtTokens);
    if (dInput + dCacheRead + dCacheWrite > 0) {
      this.lastCallPrompt = { input: dInput, cacheRead: dCacheRead, cacheWrite: dCacheWrite };
    }
    if (dInput + dCacheRead + dCacheWrite + dOutput + dThought > 0) {
      this.prevTurn = curr;
      this.sawTurnUsage = true;
      this.dirty = true;
    }
  }

  /** Consume and emit the current DSH step's `TokenUsage`, if any new usage arrived. */
  takeStepUsage(
    finalUsage?: AcpUsage,
    fallback?: { internalCalls?: number },
  ): TokenUsage | undefined {
    if (finalUsage !== undefined) {
      if (!this.sawTurnUsage) {
        this.dirty = false;
        return normalizeUsage(finalUsage, {
          contextUsed: this.latestContextUsed,
          internalCalls: fallback?.internalCalls,
        });
      }
      this.observeTurnUsage(finalUsage);
    }

    if (!this.dirty) return undefined;
    this.dirty = false;

    const output = Math.max(0, this.prevTurn.outputTokens - this.stepBase.outputTokens);
    const rawThought = Math.max(0, this.prevTurn.thoughtTokens - this.stepBase.thoughtTokens);
    const reasoning = rawThought > 0 ? Math.min(output, rawThought) : 0;
    this.stepBase = this.prevTurn;

    const prompt = this.lastCallPrompt ?? { input: 0, cacheRead: 0, cacheWrite: 0 };
    const total = prompt.input + prompt.cacheRead + prompt.cacheWrite + output;
    if (total === 0 && output === 0 && prompt.input === 0) return undefined;

    return {
      inputTokens: prompt.input,
      outputTokens: output,
      totalTokens: total,
      ...(prompt.cacheRead > 0 ? { cacheReadTokens: prompt.cacheRead } : {}),
      ...(prompt.cacheWrite > 0 ? { cacheWriteTokens: prompt.cacheWrite } : {}),
      ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
    };
  }
}

const INTERNAL_MCP_SCHEMA_PATH = /[\\/]\.gemini[\\/][^\\/]+[\\/]mcp[\\/]dsh[\\/]/i;

/**
 * Whether a `tool_call` / `tool_call_update` is internal MCP bridge plumbing
 * (either an MCP tool invocation handled by our bridge or `agy` reading our
 * lazy MCP schema files under `.gemini/.../mcp/dsh/`).
 */
export function isInternalMcpPlumbing(update: AcpSessionUpdate): boolean {
  const meta = update._meta;
  if (
    nonEmpty(update.mcpServerName) ??
    nonEmpty(meta?.mcpServerName) ??
    nonEmpty(meta?.serverName) ??
    nonEmpty(meta?.server)
  ) {
    return true;
  }
  if (nonEmpty(update.mcpToolName) ?? nonEmpty(meta?.mcpToolName) ?? nonEmpty(meta?.toolName)) {
    return true;
  }
  const name = nonEmpty(update.name) ?? nonEmpty(meta?.name) ?? "";
  const title = nonEmpty(update.title) ?? "";
  if (
    name === "call_mcp_tool" ||
    name.startsWith("mcp_") ||
    title.startsWith("MCP Tool ") ||
    title.startsWith("mcp_")
  ) {
    return true;
  }
  if (name === "read_file" || name === "view_file" || update.kind === "read") {
    const paths = collectTargetPaths(undefined, {
      ...(update.locations !== undefined ? { locations: update.locations } : {}),
      rawInput: update.rawInput,
    });
    if (paths.some((p) => INTERNAL_MCP_SCHEMA_PATH.test(p))) return true;
  }
  return false;
}

export interface NativeToolCallInfo {
  readonly detail: AgyStepDetail;
  readonly hasRichDetail: boolean;
}

function relativizeDisplayPath(rawPath: string, sessionCwd: string | undefined): string {
  if (sessionCwd === undefined || sessionCwd.length === 0 || !isAbsolute(rawPath)) return rawPath;
  const rel = relative(sessionCwd, rawPath);
  if (rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel)) return rel;
  return rawPath;
}

function normalizeNativeKind(tool: string, rawKind?: string): AgyStepKind {
  const k = rawKind?.toLowerCase();
  if (
    k === "read" ||
    k === "edit" ||
    k === "delete" ||
    k === "move" ||
    k === "search" ||
    k === "execute" ||
    k === "fetch" ||
    k === "other"
  ) {
    return k;
  }
  const lower = tool.toLowerCase();
  if (lower.includes("read") || lower.includes("view") || lower.includes("list_dir")) return "read";
  if (lower.includes("write") || lower.includes("edit") || lower.includes("replace")) return "edit";
  if (lower.includes("grep") || lower.includes("find") || lower.includes("search")) return "search";
  if (
    lower.includes("command") ||
    lower.includes("exec") ||
    lower.includes("bash") ||
    lower.includes("shell")
  )
    return "execute";
  if (lower.includes("fetch") || lower.includes("web")) return "fetch";
  return "other";
}

/**
 * Project an ACP native built-in `tool_call` / `tool_call_update` into
 * structured `NativeMirrorArgs` for rich DSH cards or clean fallback traces.
 */
export function describeNativeToolCall(
  update: AcpSessionUpdate,
  sessionCwd: string | undefined,
): NativeToolCallInfo | undefined {
  if (isInternalMcpPlumbing(update)) return undefined;
  const rawName = nonEmpty(update.name) ?? nonEmpty(update._meta?.name);
  const rawTitle = nonEmpty(update.title)?.replace(/\s+/gu, " ").trim();
  const rawKind = nonEmpty(update.kind);
  const tool = rawName ?? rawTitle ?? rawKind;
  if (tool === undefined || tool === "other") return undefined;

  const kind = normalizeNativeKind(tool, rawKind);
  const rec =
    update.rawInput !== null &&
    typeof update.rawInput === "object" &&
    !Array.isArray(update.rawInput)
      ? (update.rawInput as Record<string, unknown>)
      : undefined;

  const command = nonEmpty(rec?.CommandLine) ?? nonEmpty(rec?.command) ?? nonEmpty(rec?.cmd);
  const cwd = nonEmpty(rec?.Cwd) ?? nonEmpty(rec?.cwd) ?? sessionCwd;
  const loc = update.locations?.find((l) => typeof l.path === "string" && l.path.length > 0);
  const rawPath =
    nonEmpty(loc?.path) ??
    nonEmpty(rec?.Path) ??
    nonEmpty(rec?.path) ??
    nonEmpty(rec?.TargetFile) ??
    nonEmpty(rec?.targetFile) ??
    nonEmpty(rec?.file_path) ??
    nonEmpty(rec?.filePath);
  const displayPath =
    rawPath !== undefined ? relativizeDisplayPath(rawPath, sessionCwd) : undefined;
  const line =
    typeof loc?.line === "number" && Number.isFinite(loc.line)
      ? loc.line
      : typeof rec?.StartLine === "number" && Number.isFinite(rec.StartLine)
        ? rec.StartLine
        : undefined;
  const query =
    nonEmpty(rec?.Query) ??
    nonEmpty(rec?.query) ??
    nonEmpty(rec?.Pattern) ??
    nonEmpty(rec?.pattern);

  let diffs: AgyStepDiff[] | undefined;
  if (kind === "edit") {
    const collected: AgyStepDiff[] = [];
    if (displayPath !== undefined && rec !== undefined) {
      if (typeof rec.Target === "string" && typeof rec.Replacement === "string") {
        collected.push({ path: displayPath, oldText: rec.Target, newText: rec.Replacement });
      } else if (typeof rec.old_string === "string" && typeof rec.new_string === "string") {
        collected.push({
          path: displayPath,
          oldText: rec.old_string || null,
          newText: rec.new_string,
        });
      } else if (
        typeof rec.TargetContent === "string" &&
        typeof rec.ReplacementContent === "string"
      ) {
        collected.push({
          path: displayPath,
          oldText: rec.TargetContent,
          newText: rec.ReplacementContent,
        });
      } else if (Array.isArray(rec.Edits) && rec.Edits.length > 0) {
        for (const entry of rec.Edits) {
          if (entry === null || typeof entry !== "object") continue;
          const editRec = entry as Record<string, unknown>;
          if (typeof editRec.Target === "string" && typeof editRec.Replacement === "string") {
            collected.push({
              path: displayPath,
              oldText: editRec.Target,
              newText: editRec.Replacement,
            });
          }
        }
      } else {
        const writeContent =
          typeof rec.Content === "string"
            ? rec.Content
            : typeof rec.content === "string"
              ? rec.content
              : typeof rec.CodeContent === "string"
                ? rec.CodeContent
                : undefined;
        if (writeContent !== undefined) {
          collected.push({ path: displayPath, oldText: null, newText: writeContent });
        }
      }
    }
    if (collected.length === 0 && Array.isArray(update.content)) {
      for (const item of update.content) {
        if (item === null || typeof item !== "object") continue;
        if (item.type !== "diff" || typeof item.newText !== "string") continue;
        const itemPath =
          nonEmpty(item.path) !== undefined
            ? relativizeDisplayPath(nonEmpty(item.path)!, sessionCwd)
            : displayPath;
        if (itemPath === undefined) continue;
        const oldText = typeof item.oldText === "string" ? item.oldText : null;
        collected.push({ path: itemPath, oldText, newText: item.newText });
      }
    }
    if (collected.length > 0) diffs = collected;
  }
  const diff = diffs?.[0];

  const titleDetail = rawTitle !== undefined && rawTitle !== tool ? rawTitle : undefined;
  const detail = command ?? displayPath ?? query ?? titleDetail;
  const title = nonEmpty(rec?.toolSummary) ?? titleDetail;

  return {
    hasRichDetail: detail !== undefined || diff !== undefined,
    detail: {
      tool,
      kind,
      ...(typeof update.toolCallId === "string" && update.toolCallId.length > 0
        ? { acpCallId: update.toolCallId }
        : {}),
      ...(title !== undefined ? { title } : {}),
      ...(detail !== undefined ? { detail } : {}),
      ...(command !== undefined ? { command } : {}),
      ...(cwd !== undefined && kind === "execute" ? { cwd } : {}),
      ...(displayPath !== undefined ? { path: displayPath } : {}),
      ...(line !== undefined ? { line } : {}),
      ...(diff !== undefined ? { diff } : {}),
      ...(diffs !== undefined && diffs.length > 1 ? { diffs } : {}),
    },
  };
}

/** Extract concise text output and optional exit code from a terminal `tool_call_update`. */
export function extractToolUpdateOutput(update: AcpSessionUpdate): {
  output?: string;
  exitCode?: number;
} {
  const parts: string[] = [];
  let exitCode: number | undefined;

  if (Array.isArray(update.content)) {
    for (const item of update.content) {
      if (item === null || typeof item !== "object") continue;
      const text =
        nonEmpty(item.text) ??
        (item.content !== null && typeof item.content === "object"
          ? nonEmpty((item.content as Record<string, unknown>).text)
          : undefined);
      if (text !== undefined) parts.push(text);
    }
  } else if (
    update.content !== undefined &&
    typeof update.content.text === "string" &&
    update.content.text.length > 0
  ) {
    parts.push(update.content.text);
  }

  if (typeof update.rawOutput === "string" && update.rawOutput.trim().length > 0) {
    if (parts.length === 0) parts.push(update.rawOutput);
  } else if (
    update.rawOutput !== null &&
    typeof update.rawOutput === "object" &&
    !Array.isArray(update.rawOutput)
  ) {
    const rec = update.rawOutput as Record<string, unknown>;
    if (typeof rec.exitCode === "number" && Number.isFinite(rec.exitCode)) exitCode = rec.exitCode;
    else if (typeof rec.exit_code === "number" && Number.isFinite(rec.exit_code))
      exitCode = rec.exit_code;
    const out =
      nonEmpty(rec.output) ?? nonEmpty(rec.stdout) ?? nonEmpty(rec.stderr) ?? nonEmpty(rec.error);
    if (out !== undefined && parts.length === 0) parts.push(out);
  }

  const joined = parts.join("\n").trim();
  return {
    ...(joined.length > 0 ? { output: boundToolOutput(joined, 4_096) } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  };
}
