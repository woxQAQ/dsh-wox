/**
 * Pure request/prompt codec between DeepSeek Harness (`GenerateOptions`,
 * `RequestMessage`, `ToolSchema`) and Antigravity ACP prompts, incremental
 * reuse vs `<dsh_history>` replay plans, supplemental MCP tool descriptors,
 * and bounded tool results.
 */

import { createHash } from "node:crypto";
import type {
  ContentBlock,
  GenerateOptions,
  RequestMessage,
  ToolSchema,
} from "@deepseek-ai/dsh-llm";
import type { BridgeContent, BridgeTool, BridgeToolResult } from "./mcp-bridge.ts";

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
  readonly data: string;
  readonly mimeType: string;
}

export type ImageResolver = (
  block: Extract<ContentBlock, { type: "image" }>,
) => Promise<ResolvedImage | undefined>;

export interface PromptPlan {
  readonly rebuild: boolean;
  readonly history: readonly RequestMessage[];
  readonly input: readonly RequestMessage[];
}

export interface SessionReuseCursor {
  readonly isAuxiliary: boolean;
  readonly hasLiveSession: boolean;
  readonly systemDigest: string | undefined;
  readonly cwd: string | undefined;
  readonly knownMessageIds: readonly string[] | undefined;
  readonly deliveredToolIds: ReadonlySet<string>;
  readonly deferredToolCalls: ReadonlyMap<string, string>;
}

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

function resolveActiveToolSchemas(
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

function toSupplementalBridgeTools(tools: readonly ToolSchema[]): {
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
    if (leadingSystems.length > 0) appendParts.push(leadingSystems.join("\n\n"));
  } else {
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

function isOwnMessage(
  message: RequestMessage,
  provider: string,
  deliveredToolIds: ReadonlySet<string>,
): boolean {
  if (message.role === "assistant") {
    return message.source.kind === "model" && message.source.provider === provider;
  }
  if (message.role === "tool") return deliveredToolIds.has(message.toolCallId);
  return false;
}

/** Decide whether the live ACP session can accept an incremental prompt or must rebuild via `<dsh_history>`. */
export function planPrompt(
  cursor: SessionReuseCursor,
  systemDigest: string,
  cwd: string,
  messages: readonly RequestMessage[],
  provider: string,
): PromptPlan {
  const prefixIntact =
    cursor.hasLiveSession &&
    !cursor.isAuxiliary &&
    cursor.systemDigest === systemDigest &&
    cursor.cwd === cwd &&
    cursor.knownMessageIds !== undefined &&
    cursor.knownMessageIds.length <= messages.length &&
    cursor.knownMessageIds.every((id, index) => messages[index]?.id === id);

  if (prefixIntact) {
    const tail = messages.slice(cursor.knownMessageIds!.length);
    let skip = 0;
    while (skip < tail.length && isOwnMessage(tail[skip]!, provider, cursor.deliveredToolIds)) {
      skip += 1;
    }
    const fresh = tail.slice(skip);
    if (
      fresh.length > 0 &&
      fresh.every(
        (m) =>
          m.role === "user" ||
          m.role === "developer" ||
          m.role === "system" ||
          (m.role === "tool" && cursor.deferredToolCalls.has(m.toolCallId)),
      )
    ) {
      return { rebuild: false, history: [], input: fresh };
    }
  }

  let cut = messages.length;
  while (cut > 0) {
    const role = messages[cut - 1]?.role;
    if (role !== "user" && role !== "developer" && role !== "system") break;
    cut -= 1;
  }
  return {
    rebuild: true,
    history: messages.slice(0, cut),
    input: messages.slice(cut),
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
  for (const name of knownTools.keys()) {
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

/** Convert a DSH `role: "tool"` message into a bounded MCP `BridgeToolResult`. */
export async function formatBridgeToolResult(
  message: Extract<RequestMessage, { role: "tool" }>,
  imageResolver: ImageResolver | undefined,
): Promise<BridgeToolResult> {
  const content: BridgeContent[] = [];
  const textParts: string[] = [];
  for (const block of message.content) {
    if (block.type === "text" && block.text.length > 0) {
      textParts.push(block.text);
    } else if (block.type === "image" && !block.offloaded && imageResolver !== undefined) {
      const resolved = await imageResolver(block);
      if (resolved !== undefined) {
        content.push({ type: "image", data: resolved.data, mimeType: resolved.mimeType });
      }
    }
  }
  if (textParts.length > 0 || content.length === 0) {
    content.unshift({ type: "text", text: boundToolOutput(textParts.join("\n")) });
  }
  return {
    content,
    ...(message.isError === true ? { isError: true } : {}),
  };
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
