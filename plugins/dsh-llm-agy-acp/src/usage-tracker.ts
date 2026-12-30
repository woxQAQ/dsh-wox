/**
 * Per-step token usage tracking for Antigravity ACP turns.
 *
 * Converts cumulative `usage_update._meta.antigravity.turnUsage` snapshots into
 * exact per-step DSH `TokenUsage` deltas, falling back to `usage_update.used` +
 * `result.usage` normalization when `turnUsage` is unavailable.
 */

import type { TokenUsage } from "@deepseek-ai/dsh-llm";
import type { AcpSessionUpdate, AcpUsage } from "./acp-client.ts";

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

function normalizeUsage(
  usage: AcpUsage | undefined,
  options: { contextUsed?: number | undefined; internalCalls?: number | undefined } = {},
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
