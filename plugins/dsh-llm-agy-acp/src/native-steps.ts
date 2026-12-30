/**
 * Per-turn tracker projecting Antigravity native built-in tool updates and
 * `plan` checklists onto durable DSH session records (`step-start`/`step-end`/
 * `todo/write`) or fallback markdown reasoning traces while filtering internal
 * MCP bridge plumbing.
 */

import { isAbsolute, relative } from "node:path";
import type { AcpSessionUpdate } from "./acp-client.ts";
import { boundToolOutput, MCP_SERVER_NAME } from "./prompt-codec.ts";
import {
  AGY_STEP_END_EVENT,
  AGY_STEP_START_EVENT,
  TODO_WRITE_EVENT,
  type AgySessionEvent,
  type AgyStepDetail,
  type AgyStepDiff,
  type AgyStepEndPayload,
  type AgyStepKind,
  type AgyStepStartPayload,
  type AgyStepStatus,
  type AgyTodoItem,
} from "./step-events.ts";

const TERMINAL_TOOL_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "failed",
  "refused",
  "cancelled",
  "canceled",
  "error",
]);

const INTERNAL_MCP_SCHEMA_PATH = new RegExp(
  `[\\\\/]\\.gemini[\\\\/][^\\\\/]+[\\\\/]mcp[\\\\/]${MCP_SERVER_NAME}[\\\\/]`,
  "i",
);

interface NativeToolCallInfo {
  readonly detail: AgyStepDetail;
  readonly hasRichDetail: boolean;
}

export interface NativeStepTrackerOptions {
  readonly turnTag: string;
  readonly sessionCwd: string | undefined;
  readonly emitSessionEvent?: ((event: AgySessionEvent) => void) | undefined;
  readonly traceNativeTools: boolean;
  readonly onTrace: (markdown: string) => void;
  readonly onStepStarted?: (() => void) | undefined;
}

export class NativeStepTracker {
  private readonly pendingDescriptions = new Map<string, NativeToolCallInfo>();
  private readonly openStepIds = new Map<string, string>();
  private readonly emittedToolIds = new Set<string>();
  private readonly ignoredToolIds = new Set<string>();
  private nextStepSeq = 0;
  private count = 0;

  constructor(private readonly options: NativeStepTrackerOptions) {}

  get observedCount(): number {
    return this.count;
  }

  /** Handle `plan`, `tool_call`, and `tool_call_update` updates. Returns true if consumed. */
  observe(update: AcpSessionUpdate): boolean {
    if (update.sessionUpdate === "plan") {
      const todos = parsePlanTodos(update);
      if (todos !== undefined && this.options.emitSessionEvent !== undefined) {
        this.options.emitSessionEvent({ type: TODO_WRITE_EVENT, data: { todos } });
      }
      return true;
    }

    if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") {
      return false;
    }

    const acpId =
      typeof update.toolCallId === "string" && update.toolCallId.length > 0
        ? update.toolCallId
        : undefined;
    if (acpId === undefined) return true;
    if (this.ignoredToolIds.has(acpId) || isInternalMcpPlumbing(update)) {
      this.ignoredToolIds.add(acpId);
      this.pendingDescriptions.delete(acpId);
      return true;
    }

    const status = typeof update.status === "string" ? update.status.toLowerCase() : undefined;
    const isTerminal = status !== undefined && TERMINAL_TOOL_STATUSES.has(status);

    if (!this.emittedToolIds.has(acpId)) {
      const incoming = describeNativeToolCall(update, this.options.sessionCwd);
      const existing = this.pendingDescriptions.get(acpId);
      const merged = mergeToolCallInfo(existing, incoming);
      if (merged !== undefined) {
        if (merged.hasRichDetail || isTerminal) {
          this.pendingDescriptions.delete(acpId);
          this.emitNativeTool(acpId, merged, isTerminal ? status : undefined, update);
        } else {
          this.pendingDescriptions.set(acpId, merged);
        }
      }
      return true;
    }

    if (isTerminal) {
      const stepId = this.openStepIds.get(acpId);
      if (stepId !== undefined && this.options.emitSessionEvent !== undefined) {
        this.openStepIds.delete(acpId);
        const extracted = extractToolUpdateOutput(update);
        const enriched = describeNativeToolCall(update, this.options.sessionCwd)?.detail;
        const payload: AgyStepEndPayload = {
          stepId,
          status: normalizeStepStatus(status),
          ...(enriched?.title !== undefined ? { title: enriched.title } : {}),
          ...(enriched?.detail !== undefined ? { detail: enriched.detail } : {}),
          ...(enriched?.command !== undefined ? { command: enriched.command } : {}),
          ...(enriched?.cwd !== undefined ? { cwd: enriched.cwd } : {}),
          ...(enriched?.path !== undefined ? { path: enriched.path } : {}),
          ...(enriched?.line !== undefined ? { line: enriched.line } : {}),
          ...(enriched?.diff !== undefined ? { diff: enriched.diff } : {}),
          ...(enriched?.diffs !== undefined ? { diffs: enriched.diffs } : {}),
          ...(extracted.output !== undefined ? { output: extracted.output } : {}),
          ...(extracted.exitCode !== undefined ? { exitCode: extracted.exitCode } : {}),
        };
        this.options.emitSessionEvent({ type: AGY_STEP_END_EVENT, data: payload });
      }
    }
    return true;
  }

  /** Emit any buffered bare tool calls that never received richer details. */
  flushPending(): void {
    for (const [acpId, info] of this.pendingDescriptions) {
      this.pendingDescriptions.delete(acpId);
      if (!this.emittedToolIds.has(acpId)) {
        this.emitNativeTool(acpId, info, undefined, {
          sessionUpdate: "tool_call",
          toolCallId: acpId,
        });
      }
    }
  }

  /** Settle all still-running native steps when a turn ends, fails, or cancels. */
  settleAll(status: Exclude<AgyStepStatus, "running">, errorMessage?: string): void {
    if (this.options.emitSessionEvent === undefined || this.openStepIds.size === 0) {
      this.openStepIds.clear();
      return;
    }
    for (const stepId of this.openStepIds.values()) {
      const payload: AgyStepEndPayload = {
        stepId,
        status,
        ...(errorMessage !== undefined && status !== "completed" ? { output: errorMessage } : {}),
      };
      this.options.emitSessionEvent({ type: AGY_STEP_END_EVENT, data: payload });
    }
    this.openStepIds.clear();
  }

  private emitNativeTool(
    acpId: string,
    info: NativeToolCallInfo,
    terminalStatus: string | undefined,
    update: AcpSessionUpdate,
  ): void {
    this.emittedToolIds.add(acpId);
    this.count += 1;
    this.options.onStepStarted?.();

    if (this.options.emitSessionEvent !== undefined) {
      const stepId = `agy_step_${this.options.turnTag}_${++this.nextStepSeq}`;
      const status: AgyStepStatus =
        terminalStatus !== undefined ? normalizeStepStatus(terminalStatus) : "running";
      const extracted = terminalStatus !== undefined ? extractToolUpdateOutput(update) : {};
      const payload: AgyStepStartPayload = {
        stepId,
        ...info.detail,
        status,
        ...(extracted.output !== undefined ? { output: extracted.output } : {}),
        ...(extracted.exitCode !== undefined ? { exitCode: extracted.exitCode } : {}),
      };
      if (status === "running") {
        this.openStepIds.set(acpId, stepId);
      }
      this.options.emitSessionEvent({ type: AGY_STEP_START_EVENT, data: payload });
      return;
    }

    if (this.options.traceNativeTools) {
      this.options.onTrace(formatMarkdownTrace(info));
    }
  }
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function normalizeStepStatus(rawStatus: string | undefined): Exclude<AgyStepStatus, "running"> {
  const lower = rawStatus?.toLowerCase();
  if (lower === "failed" || lower === "error" || lower === "refused") return "failed";
  if (lower === "cancelled" || lower === "canceled") return "cancelled";
  return "completed";
}

function parsePlanTodos(update: AcpSessionUpdate): AgyTodoItem[] | undefined {
  if (update.sessionUpdate !== "plan" || !Array.isArray(update.entries)) return undefined;
  const todos: AgyTodoItem[] = [];
  for (const entry of update.entries) {
    if (entry === null || typeof entry !== "object") continue;
    const content = typeof entry.content === "string" ? entry.content.trim() : "";
    if (content.length === 0) continue;
    const raw = typeof entry.status === "string" ? entry.status.toLowerCase() : "pending";
    const status: AgyTodoItem["status"] =
      raw === "completed" || raw === "done"
        ? "completed"
        : raw === "in_progress" || raw === "in-progress" || raw === "running"
          ? "in_progress"
          : "pending";
    todos.push({ content, status });
  }
  return todos;
}

function collectUpdatePaths(update: AcpSessionUpdate): string[] {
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
  if (Array.isArray(update.locations)) {
    for (const loc of update.locations) {
      if (loc !== null && typeof loc === "object") push(loc.path);
    }
  }
  if (
    update.rawInput !== null &&
    typeof update.rawInput === "object" &&
    !Array.isArray(update.rawInput)
  ) {
    const rec = update.rawInput as Record<string, unknown>;
    for (const key of ["Path", "path", "TargetFile", "targetFile", "file_path", "filePath"]) {
      push(rec[key]);
    }
  }
  return paths;
}

function isInternalMcpPlumbing(update: AcpSessionUpdate): boolean {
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
    if (collectUpdatePaths(update).some((p) => INTERNAL_MCP_SCHEMA_PATH.test(p))) return true;
  }
  return false;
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
  ) {
    return "execute";
  }
  if (lower.includes("fetch") || lower.includes("web")) return "fetch";
  return "other";
}

function describeNativeToolCall(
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

function extractToolUpdateOutput(update: AcpSessionUpdate): {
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
    else if (typeof rec.exit_code === "number" && Number.isFinite(rec.exit_code)) {
      exitCode = rec.exit_code;
    }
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

function mergeToolCallInfo(
  existing: NativeToolCallInfo | undefined,
  incoming: NativeToolCallInfo | undefined,
): NativeToolCallInfo | undefined {
  if (existing === undefined) return incoming;
  if (incoming === undefined) return existing;
  return {
    hasRichDetail: existing.hasRichDetail || incoming.hasRichDetail,
    detail: {
      ...existing.detail,
      ...incoming.detail,
      tool: incoming.detail.tool !== "builtin" ? incoming.detail.tool : existing.detail.tool,
    },
  };
}

function shortenMiddle(text: string, max: number): string {
  if (text.length <= max) return text;
  const keepTail = Math.max(24, Math.floor(max * 0.55));
  const keepHead = Math.max(12, max - keepTail - 1);
  return `${text.slice(0, keepHead)}…${text.slice(text.length - keepTail)}`;
}

function formatMarkdownTrace(info: NativeToolCallInfo): string {
  const { tool, command, detail } = info.detail;
  const body = command ?? detail;
  if (body !== undefined && body.length > 0) {
    const clean = body.replace(/\s+/gu, " ").trim();
    const clipped =
      command !== undefined
        ? clean.length > 140
          ? `${clean.slice(0, 139)}…`
          : clean
        : shortenMiddle(clean, 96);
    return `\n\n- \`${tool}\` \`${clipped.replace(/`/g, "'")}\`\n\n`;
  }
  return `\n\n- \`${tool}\`\n\n`;
}
