/**
 * Thin Antigravity (`agy acp`) adapter plugin for `dsh-acp`.
 *
 * Declares how to launch `agy acp --process-per-session` and isolates the few
 * Antigravity-specific protocol quirks behind `AcpDialect`, delegating all
 * ACP transport, session lifecycle, event projection, and UI rendering to `dsh-acp`.
 */

import type { Context } from "@deepseek-ai/cordis";
import Schema from "@deepseek-ai/schemastery";
import type {
  AcpAgentRegistration,
  AcpDialect,
  AcpNoticeClassification,
  AcpOptionDescriptor,
  AcpPlanEntryWire,
  AcpService,
  AcpSessionUpdate,
} from "../../dsh-acp/src/types.ts";

export const DEFAULT_CONTEXT_WINDOW = 512_000;
export const EFFORTS = ["low", "medium", "high", "xhigh"] as const;
export type AgyEffort = (typeof EFFORTS)[number];

const EFFORT_LABELS: Readonly<Record<string, string>> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra High",
};

export interface Config {
  readonly id: string;
  readonly displayName: string;
  readonly command: string;
  readonly extraArgs: readonly string[];
  readonly defaultEffort: AgyEffort;
  readonly contextWindow: number;
  readonly order: number;
}

export const Config = Schema.object({
  id: Schema.string().default("agy").description("ACP agent slug (preset id becomes `acp:<id>`)."),
  displayName: Schema.string().default("Antigravity").description("Display name in DSH pickers."),
  command: Schema.string().default("agy").description("`agy` binary on PATH or absolute path."),
  extraArgs: Schema.array(Schema.string())
    .default([])
    .description("Extra arguments appended after `acp --process-per-session`."),
  defaultEffort: Schema.union(EFFORTS)
    .default("high")
    .description("Preferred default `thought_level` when advertised by the model."),
  contextWindow: Schema.natural()
    .default(DEFAULT_CONTEXT_WINDOW)
    .description("Forwarded via `AGY_CLI_AUTO_COMPACT_OVERRIDE` when positive."),
  order: Schema.natural().default(40).description("Sort order in DSH's agent-preset roster."),
});

function classifyAgyNotice(text: string): AcpNoticeClassification | undefined {
  const trimmed = text.trim();
  if (!trimmed.startsWith("⚠")) return undefined;
  const lower = trimmed.toLowerCase();
  if (lower.includes("exhausted your capacity") || lower.includes("quota")) {
    return { kind: "error", code: "QUOTA", message: trimmed };
  }
  if (
    lower.includes("rate limit") ||
    lower.includes("429") ||
    lower.includes("resource_exhausted")
  ) {
    return { kind: "error", code: "RATE_LIMIT", message: trimmed };
  }
  if (
    lower.includes("unauthenticated") ||
    lower.includes("not logged in") ||
    lower.includes("sign in")
  ) {
    return { kind: "error", code: "AUTH", message: trimmed };
  }
  return undefined;
}

function extractUpdateStepsPlan(update: AcpSessionUpdate): AcpPlanEntryWire[] | undefined {
  if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") {
    return undefined;
  }
  const toolName = typeof update.name === "string" ? update.name : "";
  if (toolName !== "update_steps" && toolName !== "default_api:update_steps") return undefined;
  const rawInput =
    update.rawInput !== null && typeof update.rawInput === "object"
      ? (update.rawInput as { steps?: unknown })
      : undefined;
  if (!Array.isArray(rawInput?.steps)) return undefined;
  const entries: AcpPlanEntryWire[] = [];
  for (const step of rawInput.steps) {
    if (step === null || typeof step !== "object") continue;
    const obj = step as { title?: unknown; status?: unknown };
    if (typeof obj.title !== "string" || obj.title.trim().length === 0) continue;
    const rawStatus = typeof obj.status === "string" ? obj.status.toLowerCase() : "pending";
    const status =
      rawStatus === "done" || rawStatus === "completed"
        ? "completed"
        : rawStatus === "in_progress"
          ? "in_progress"
          : "pending";
    entries.push({ content: obj.title.trim(), status });
  }
  return entries.length > 0 ? entries : undefined;
}

export function createAntigravityDialect(config: Pick<Config, "contextWindow">): AcpDialect {
  return {
    id: "antigravity",
    prepareLaunch(base) {
      if (config.contextWindow <= 0) return base;
      return {
        ...base,
        env: {
          ...base.env,
          AGY_CLI_AUTO_COMPACT_OVERRIDE: String(config.contextWindow),
        },
      };
    },
    normalizeOption(option: AcpOptionDescriptor): AcpOptionDescriptor {
      if (option.id === "thought_level" || option.role === "reasoning") {
        return {
          ...option,
          role: "reasoning",
          name: "Reasoning",
          options: option.options.map((choice) => ({
            ...choice,
            name: EFFORT_LABELS[choice.value.toLowerCase()] ?? choice.name,
          })),
        };
      }
      return option;
    },
    transformUpdate(update: AcpSessionUpdate) {
      const planEntries = extractUpdateStepsPlan(update);
      if (planEntries !== undefined) {
        return [update, { sessionUpdate: "plan", entries: planEntries }];
      }
      return update;
    },
    classifyNotice: classifyAgyNotice,
  };
}

export function createAntigravityRegistration(config: Config): AcpAgentRegistration {
  return {
    source: "plugin",
    spec: {
      id: config.id || "agy",
      name: config.displayName || "Antigravity",
      description: "Local Antigravity CLI (`agy acp`) running natively over ACP.",
      command: config.command || "agy",
      args: ["acp", "--process-per-session", ...config.extraArgs],
      processMode: "shared",
      order: config.order,
      defaultOptions: {
        reasoning: config.defaultEffort,
      },
    },
    dialect: createAntigravityDialect(config),
  };
}

export const name = "acp-agy";
export const inject = ["acp"];

export function apply(ctx: Context, config: Config): void {
  const acp = ctx.get("acp") as AcpService | undefined;
  if (acp === undefined) return;
  const registration = createAntigravityRegistration(config);
  ctx.effect(
    () => acp.registerAgent(registration),
    `dsh-acp-agy: register ${registration.spec.id}`,
  );
}
