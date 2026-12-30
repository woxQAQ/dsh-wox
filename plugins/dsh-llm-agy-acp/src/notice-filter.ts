/**
 * Stateful in-band warning/error notice filter for `agent_message_chunk` text.
 *
 * Buffers ambiguous prefixes across streamed chunks so transient `agy` retry
 * banners are dropped silently and terminal upstream errors map to typed
 * `LlmError` codes instead of leaking as assistant prose.
 */

import { LlmError } from "@deepseek-ai/dsh-llm";

export type NoticeAction =
  | { readonly kind: "none" }
  | { readonly kind: "emit"; readonly text: string }
  | { readonly kind: "error"; readonly error: LlmError };

type NoticeVerdict =
  | { kind: "emit" }
  | { kind: "hold" }
  | { kind: "drop" }
  | {
      kind: "error";
      code: "TRANSPORT" | "RATE_LIMIT" | "QUOTA" | "AUTH" | "INVALID_REQUEST";
      message: string;
    };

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

function classifyNotice(raw: string, final: boolean): NoticeVerdict {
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

export class NoticeFilter {
  private held = "";

  ingest(chunk: string): NoticeAction {
    const candidate = this.held + chunk;
    const verdict = classifyNotice(candidate, false);
    switch (verdict.kind) {
      case "hold":
        this.held = candidate;
        return { kind: "none" };
      case "drop":
        this.held = "";
        return { kind: "none" };
      case "error":
        this.held = "";
        return { kind: "error", error: new LlmError(verdict.message, verdict.code) };
      case "emit":
        this.held = "";
        return { kind: "emit", text: candidate };
    }
  }

  flush(final: boolean): NoticeAction {
    if (this.held.length === 0) return { kind: "none" };
    const candidate = this.held;
    this.held = "";
    const verdict = classifyNotice(candidate, final);
    if (verdict.kind === "drop") return { kind: "none" };
    if (verdict.kind === "error") {
      return { kind: "error", error: new LlmError(verdict.message, verdict.code) };
    }
    return { kind: "emit", text: candidate };
  }
}
