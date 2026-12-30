/**
 * DeepSeek Harness `LlmAdapter` backed by `AgyRuntime`.
 */

import { LlmAdapter, resolveRetryPolicy } from "@deepseek-ai/dsh-llm";
import type {
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  ReasoningEffortId,
  ResolvedRetryPolicy,
  StreamChunk,
} from "@deepseek-ai/dsh-llm";
import { EFFORT_NAMES, nearestEffort } from "./catalog.ts";
import type { AgyRuntime } from "./runtime.ts";

const AGY_RETRY_POLICY: ResolvedRetryPolicy = resolveRetryPolicy(
  {
    mode: "normal",
    maxRetries: 3,
    retryableCodes: ["EMPTY_RESPONSE", "RATE_LIMIT", "SERVER", "TIMEOUT", "TRANSPORT"],
    backoff: {
      initialDelayMs: 1_500,
      maxDelayMs: 12_000,
      jitterRatio: 0.15,
    },
  },
  "llm-agy-acp.retryPolicy",
);

export class AgyAdapter extends LlmAdapter {
  constructor(private readonly runtime: AgyRuntime) {
    super();
  }

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: this.runtime.displayName() };
  }

  override providerRetryPolicy(_provider: string): ResolvedRetryPolicy {
    return AGY_RETRY_POLICY;
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    await this.runtime.ensureCatalog();
    const modalities = this.runtime.canAcceptImages()
      ? (["text", "image"] as const)
      : (["text"] as const);
    return this.runtime.catalog.list().map((model) => ({
      provider,
      id: model.id,
      name: model.name,
      description: "Local Antigravity CLI via ACP",
      inputModalities: modalities,
    }));
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    await this.runtime.ensureCatalog();
    const entry = this.runtime.catalog.find(model);
    const efforts = this.runtime.catalog.effortsFor(model);
    const defaultEffort =
      efforts.length > 0 ? nearestEffort(this.runtime.defaultEffort(), efforts) : undefined;
    const modalities = this.runtime.canAcceptImages()
      ? (["text", "image"] as const)
      : (["text"] as const);

    return {
      provider,
      id: model,
      name: entry?.name ?? model,
      inputModalities: modalities,
      context: { contextWindow: this.runtime.contextWindow() },
      ...(efforts.length > 0
        ? {
            reasoning: {
              efforts: efforts.map((id) => ({
                id: id as ReasoningEffortId,
                name: EFFORT_NAMES[id],
              })),
              ...(defaultEffort !== undefined
                ? { defaultEffort: defaultEffort as ReasoningEffortId }
                : {}),
            },
          }
        : {}),
      systemPromptUpdate: "in-history",
      toolUpdate: "in-history",
    };
  }

  override stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
    return this.runtime.stream(options);
  }
}
