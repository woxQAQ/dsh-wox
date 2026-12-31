/**
 * Live assistant-stream publisher and durable `assistant/message` accumulator for
 * `AcpAgent`. Emits standard `agent/assistant-stream` frames so the Web UI
 * renders smooth token-by-token reasoning and prose without custom stream plumbing.
 */

import { brandString } from "@deepseek-ai/dsh-brand";
import type { AssistantStreamFrame } from "@deepseek-ai/dsh-agent";
import {
  AssistantStreamAccumulator,
  BlockAssembler,
  createAssistantMessage,
  type AssistantStreamRecord,
  type ContentBlock,
  type LlmAttemptId,
  type StreamChunk,
  type TokenUsage,
} from "@deepseek-ai/dsh-llm";
import type { Session, SessionId, SessionSeq } from "@deepseek-ai/dsh-session";

export class AcpStreamAttempt {
  private readonly accumulator = new AssistantStreamAccumulator();
  private readonly assembler = new BlockAssembler();
  private readonly attemptId: LlmAttemptId;
  private index = 0;
  private blockIndex = 0;
  private activeKind: "reasoning" | "text" | undefined;
  private activeText = "";
  private started = false;
  private ended = false;
  private hasContent = false;

  constructor(
    sessionId: SessionId,
    attemptNumber: number,
    private readonly nextRevision: () => number,
    private readonly turn: number,
    private readonly step: number,
    private readonly emitFrame: (frame: AssistantStreamFrame) => void,
  ) {
    this.attemptId = brandString<LlmAttemptId>(`${sessionId}:acp:${attemptNumber}`);
  }

  get hasVisibleContent(): boolean {
    return this.hasContent;
  }

  get isOpen(): boolean {
    return this.started && !this.ended;
  }

  pushThought(text: string): void {
    if (text.length === 0 || this.ended) return;
    this.ensureStarted();
    this.hasContent = true;
    this.emitDelta("reasoning", text);
  }

  pushText(text: string): void {
    if (text.length === 0 || this.ended) return;
    this.ensureStarted();
    this.hasContent = true;
    this.emitDelta("text", text);
  }

  commit(options: {
    readonly session: Session;
    readonly provider: string;
    readonly model: string;
    readonly usage?: TokenUsage;
    readonly interrupted?: true;
    readonly finishKind?: "stop" | "max-tokens" | "aborted";
  }): SessionSeq | undefined {
    if (this.ended) return undefined;
    if (!this.started || !this.hasContent) {
      if (this.started) this.abandon();
      return undefined;
    }

    this.closeActiveBlock();
    if (options.usage !== undefined) {
      this.pushChunk({ type: "usage", usage: options.usage });
    }
    const finishKind = options.finishKind ?? (options.interrupted ? "aborted" : "stop");
    if (finishKind === "aborted") {
      this.pushChunk({
        type: "finish",
        reason: { kind: "aborted", failure: { code: "ABORTED", message: "ACP turn cancelled" } },
      });
    } else {
      this.pushChunk({ type: "finish", reason: { kind: finishKind } });
    }

    const blocks: ContentBlock[] = this.assembler.blocks();
    if (blocks.length === 0) {
      this.abandon();
      return undefined;
    }

    let seq: SessionSeq;
    try {
      seq = options.session.append(
        "assistant/message",
        {
          turn: this.turn,
          step: this.step,
          message: createAssistantMessage({
            content: blocks,
            source: { provider: options.provider, model: options.model },
          }),
          stream: [...this.accumulator.snapshot()] as AssistantStreamRecord[],
          ...(options.usage !== undefined ? { usage: options.usage } : {}),
          ...(options.interrupted === true ? { interrupted: true } : {}),
        },
        { surfaceOp: "append" },
      ).seq;
    } catch (error) {
      this.abandon();
      throw error;
    }

    this.ended = true;
    this.emitFrame({
      type: "end",
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      index: this.index,
      outcome: { kind: "committed", eventType: "assistant/message", seq },
    });
    return seq;
  }

  abandon(): void {
    if (this.ended) return;
    this.ended = true;
    if (!this.started) return;
    this.emitFrame({
      type: "end",
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      index: this.index,
      outcome: { kind: "abandoned" },
    });
  }

  private ensureStarted(): void {
    if (this.started) return;
    this.started = true;
    this.emitFrame({
      type: "start",
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      turn: this.turn,
      step: this.step,
    });
  }

  private emitDelta(kind: "reasoning" | "text", text: string): void {
    if (this.activeKind !== kind) {
      this.closeActiveBlock();
      this.activeKind = kind;
      this.activeText = "";
      this.pushChunk({ type: "block-start", index: this.blockIndex, blockType: kind });
    }
    this.activeText += text;
    this.pushChunk(
      kind === "reasoning"
        ? { type: "reasoning-delta", index: this.blockIndex, text }
        : { type: "text-delta", index: this.blockIndex, text },
    );
  }

  private closeActiveBlock(): void {
    if (this.activeKind === undefined) return;
    const kind = this.activeKind;
    const text = this.activeText;
    this.activeKind = undefined;
    this.activeText = "";
    this.pushChunk({
      type: "block-end",
      index: this.blockIndex,
      block: kind === "reasoning" ? { type: "reasoning", text } : { type: "text", text },
    });
    this.blockIndex += 1;
  }

  private pushChunk(chunk: StreamChunk): void {
    const timed = this.accumulator.push({ time: Date.now(), chunk });
    this.assembler.push(timed.chunk);
    this.emitFrame({
      type: "chunk",
      attemptId: this.attemptId,
      revision: this.nextRevision(),
      index: this.index++,
      time: timed.time,
      chunk: timed.chunk,
    });
  }
}
