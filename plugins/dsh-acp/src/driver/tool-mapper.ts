/**
 * Provider-neutral mapping from ACP `tool_call` / `tool_call_update` / `plan`
 * updates into standard DSH `tool/call`, `tool/result`, and `todo/write` events.
 */

import { isAbsolute, relative } from "node:path";
import type { AcpPlanEntryWire, AcpSessionUpdate, AcpUsageWire } from "../types.ts";
import type { AcpToolDiff, AcpToolKind, AcpToolMeta, AcpToolStatus } from "../shared.ts";
import type { TokenUsage } from "@deepseek-ai/dsh-llm";

const VALID_KINDS = new Set<AcpToolKind>([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
]);

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeDisplayPath(
  rawPath: string | undefined,
  sessionCwd: string | undefined,
): string | undefined {
  if (rawPath === undefined) return undefined;
  if (sessionCwd !== undefined && isAbsolute(rawPath) && isAbsolute(sessionCwd)) {
    const rel = relative(sessionCwd, rawPath);
    if (rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel)) return rel;
  }
  return rawPath;
}

export function normalizeToolKind(rawKind: unknown): AcpToolKind {
  if (typeof rawKind === "string" && VALID_KINDS.has(rawKind as AcpToolKind)) {
    return rawKind as AcpToolKind;
  }
  return "other";
}

export function normalizeToolStatus(rawStatus: unknown): AcpToolStatus | undefined {
  if (typeof rawStatus !== "string") return undefined;
  const lower = rawStatus.toLowerCase();
  if (lower === "pending" || lower === "in_progress" || lower === "running") return "running";
  if (lower === "completed" || lower === "done" || lower === "ok") return "completed";
  if (lower === "failed" || lower === "error") return "failed";
  if (lower === "cancelled" || lower === "canceled") return "cancelled";
  return undefined;
}

function extractDiffs(
  update: AcpSessionUpdate,
  sessionCwd: string | undefined,
): AcpToolDiff[] | undefined {
  if (!Array.isArray(update.content)) return undefined;
  const diffs: AcpToolDiff[] = [];
  for (const item of update.content) {
    const obj = asRecord(item);
    if (obj?.type !== "diff") continue;
    const rawPath = asNonEmptyString(obj.path);
    const newText = typeof obj.newText === "string" ? obj.newText : undefined;
    const oldText = typeof obj.oldText === "string" ? obj.oldText : null;
    if (rawPath === undefined || newText === undefined) continue;
    diffs.push({
      path: normalizeDisplayPath(rawPath, sessionCwd) ?? rawPath,
      oldText,
      newText,
    });
  }
  return diffs.length > 0 ? diffs : undefined;
}

function extractOutputText(update: AcpSessionUpdate): { output?: string; exitCode?: number } {
  const parts: string[] = [];
  let exitCode: number | undefined;

  if (Array.isArray(update.content)) {
    for (const item of update.content) {
      const obj = asRecord(item);
      if (obj === undefined) continue;
      if (obj.type === "content") {
        const inner = asRecord(obj.content);
        if (inner?.type === "text" && typeof inner.text === "string" && inner.text.length > 0) {
          parts.push(inner.text);
        }
      } else if (obj.type === "text" && typeof obj.text === "string" && obj.text.length > 0) {
        parts.push(obj.text);
      }
    }
  }

  const rawOut = update.rawOutput;
  if (typeof rawOut === "string" && rawOut.length > 0) {
    parts.push(rawOut);
  } else {
    const outObj = asRecord(rawOut);
    if (outObj !== undefined) {
      if (typeof outObj.exitCode === "number") exitCode = outObj.exitCode;
      else if (typeof outObj.exit_code === "number") exitCode = outObj.exit_code;
      const textCandidate =
        asNonEmptyString(outObj.output) ??
        asNonEmptyString(outObj.stdout) ??
        asNonEmptyString(outObj.stderr) ??
        asNonEmptyString(outObj.content) ??
        asNonEmptyString(outObj.error);
      if (textCandidate !== undefined && parts.length === 0) {
        parts.push(textCandidate);
      }
    }
  }

  const combined = parts.join("\n").trim();
  return {
    ...(combined.length > 0 ? { output: combined.slice(0, 32_000) } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  };
}

export function mergeToolUpdate(
  prev: AcpToolMeta | undefined,
  update: AcpSessionUpdate,
  sessionCwd: string | undefined,
): AcpToolMeta {
  const input = asRecord(update.rawInput);
  const firstLoc = Array.isArray(update.locations) ? update.locations[0] : undefined;
  const rawPath =
    asNonEmptyString(firstLoc?.path) ??
    asNonEmptyString(input?.path) ??
    asNonEmptyString(input?.file_path) ??
    asNonEmptyString(input?.filePath) ??
    asNonEmptyString(input?.target_file) ??
    asNonEmptyString(input?.directory);
  const line =
    typeof firstLoc?.line === "number"
      ? firstLoc.line
      : typeof input?.line === "number"
        ? input.line
        : prev?.line;
  const command =
    asNonEmptyString(input?.command) ??
    asNonEmptyString(input?.cmd) ??
    asNonEmptyString(input?.CommandLine) ??
    prev?.command;
  const cwd =
    asNonEmptyString(input?.cwd) ??
    asNonEmptyString(input?.workdir) ??
    asNonEmptyString(input?.Cwd) ??
    prev?.cwd;
  const title = asNonEmptyString(update.title) ?? prev?.title;
  const tool =
    asNonEmptyString(update.name) ??
    asNonEmptyString(update._meta?.toolName) ??
    prev?.tool ??
    title ??
    "tool";
  const kind = update.kind !== undefined ? normalizeToolKind(update.kind) : (prev?.kind ?? "other");
  const status = normalizeToolStatus(update.status) ?? prev?.status ?? "running";
  const diffs = extractDiffs(update, sessionCwd) ?? prev?.diffs;
  const { output, exitCode } = extractOutputText(update);
  const path = normalizeDisplayPath(rawPath, sessionCwd) ?? prev?.path;

  return {
    tool,
    ...(typeof update.toolCallId === "string"
      ? { acpCallId: update.toolCallId }
      : prev?.acpCallId !== undefined
        ? { acpCallId: prev.acpCallId }
        : {}),
    kind,
    status,
    ...(title !== undefined ? { title } : {}),
    ...(command !== undefined ? { command } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(path !== undefined ? { path } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(diffs !== undefined ? { diffs } : {}),
    ...(output !== undefined
      ? { output }
      : prev?.output !== undefined
        ? { output: prev.output }
        : {}),
    ...(exitCode !== undefined
      ? { exitCode }
      : prev?.exitCode !== undefined
        ? { exitCode: prev.exitCode }
        : {}),
  };
}

export interface DshTodoItem {
  readonly content: string;
  readonly status: "pending" | "in_progress" | "completed";
}

export function normalizePlanEntries(
  entries: readonly AcpPlanEntryWire[] | undefined,
): DshTodoItem[] | undefined {
  if (!Array.isArray(entries)) return undefined;
  const todos: DshTodoItem[] = [];
  for (const item of entries) {
    const content = asNonEmptyString(item.content);
    if (content === undefined) continue;
    const rawStatus = typeof item.status === "string" ? item.status.toLowerCase() : "pending";
    const status: DshTodoItem["status"] =
      rawStatus === "completed" || rawStatus === "done"
        ? "completed"
        : rawStatus === "in_progress" || rawStatus === "running"
          ? "in_progress"
          : "pending";
    todos.push({ content, status });
  }
  return todos;
}

export function normalizeUsage(usage: AcpUsageWire | undefined): TokenUsage | undefined {
  if (usage === undefined) return undefined;
  const inputTokens = typeof usage.inputTokens === "number" ? usage.inputTokens : undefined;
  const outputTokens = typeof usage.outputTokens === "number" ? usage.outputTokens : undefined;
  if (inputTokens === undefined && outputTokens === undefined) return undefined;
  return {
    inputTokens: inputTokens ?? 0,
    outputTokens: outputTokens ?? 0,
    ...(typeof usage.cachedReadTokens === "number"
      ? { cacheReadTokens: usage.cachedReadTokens }
      : {}),
    ...(typeof usage.cachedWriteTokens === "number"
      ? { cacheWriteTokens: usage.cachedWriteTokens }
      : {}),
  };
}
