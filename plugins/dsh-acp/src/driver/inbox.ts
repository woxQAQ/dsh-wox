/**
 * Durable Inbox implementation for `AcpAgent`, sharing the standard `inbox`
 * session projection registered by `@deepseek-ai/dsh-agent-loop` so QueueDock,
 * queue editing/removal, steering, and restart recovery work identically.
 */

import type {
  AgentEventDispatch,
  Inbox as InboxContract,
  InboxState,
  InboxTarget,
} from "@deepseek-ai/dsh-agent";
import type { MessageId } from "@deepseek-ai/dsh-llm";
import type { Session, SessionEventMap, UserMessage } from "@deepseek-ai/dsh-session";

export interface InboxProjectionLike {
  readonly queues: InboxState;
  readonly claim: {
    readonly pending: readonly UserMessage[];
    readonly interrupted: readonly UserMessage[];
  };
}

type InboxSplice = SessionEventMap["agent/inbox/spliced"];

export class AcpInbox implements InboxContract {
  private claimDiscarded = false;

  constructor(
    private readonly readState: () => InboxProjectionLike,
    private readonly session: Session,
    private readonly dispatch: AgentEventDispatch,
  ) {}

  get nextTurn(): readonly UserMessage[] {
    return this.readState().queues["next-turn"];
  }

  get nextStep(): readonly UserMessage[] {
    return this.readState().queues["next-step"];
  }

  get hasPending(): boolean {
    const { queues } = this.readState();
    return queues["next-turn"].length > 0 || queues["next-step"].length > 0;
  }

  returnClaims(): void {
    if (!this.claimDiscarded) this.returnClaim("pending");
  }

  restoreInterrupted(): void {
    this.returnClaim("interrupted");
  }

  clear(): void {
    this.claimDiscarded = true;
    this.splice("next-step", 0, this.nextStep.length, []);
    this.splice("next-turn", 0, this.nextTurn.length, []);
  }

  claim(target: InboxTarget, turn: number): UserMessage[] {
    this.claimDiscarded = false;
    const claimed = this.mutate("next-step", 0, this.nextStep.length, [], false);
    if (target === "next-turn") {
      claimed.push(...this.mutate("next-turn", 0, 1, [], false));
    }
    for (const message of claimed) {
      this.dispatch.emit("agent/inbox/claimed", { message, turn });
    }
    return claimed;
  }

  append(target: InboxTarget, message: UserMessage): void {
    this.splice(target, this.readState().queues[target].length, 0, [message]);
  }

  prepend(target: InboxTarget, message: UserMessage): void {
    this.splice(target, 0, 0, [message]);
  }

  replace(messageId: MessageId, newMessage: UserMessage): boolean {
    const location = this.locate(messageId);
    if (location === undefined) return false;
    this.splice(location.target, location.index, 1, [newMessage]);
    return true;
  }

  remove(messageId: MessageId): boolean {
    const location = this.locate(messageId);
    if (location === undefined) return false;
    this.splice(location.target, location.index, 1, []);
    return true;
  }

  splice(
    target: InboxTarget,
    start: number,
    deleteCount: number,
    inserted: UserMessage[],
  ): UserMessage[] {
    return this.mutate(target, start, deleteCount, inserted, true);
  }

  private returnClaim(source: keyof InboxProjectionLike["claim"]): void {
    const state = this.readState();
    const claims = state.claim[source];
    if (claims.length === 0) return;
    const queued = new Set(
      [...state.queues["next-turn"], ...state.queues["next-step"]].map((m) => m.id),
    );
    this.splice(
      "next-turn",
      0,
      0,
      claims.filter((m) => !queued.has(m.id)),
    );
  }

  private locate(messageId: MessageId): { target: InboxTarget; index: number } | undefined {
    const { queues } = this.readState();
    for (const target of ["next-turn", "next-step"] as const) {
      const index = queues[target].findIndex((m) => m.id === messageId);
      if (index >= 0) return { target, index };
    }
    return undefined;
  }

  private mutate(
    target: InboxTarget,
    start: number,
    deleteCount: number,
    inserted: UserMessage[],
    discardRemoved: boolean,
  ): UserMessage[] {
    const { queues } = this.readState();
    const inbox = queues[target];
    const truncatedStart = Math.trunc(start);
    const offset = Number.isNaN(truncatedStart) ? 0 : truncatedStart;
    const actualStart =
      offset < 0 ? Math.max(inbox.length + offset, 0) : Math.min(offset, inbox.length);
    const truncatedDelete = Math.trunc(deleteCount);
    const actualDelete = Math.min(
      Math.max(Number.isNaN(truncatedDelete) ? 0 : truncatedDelete, 0),
      inbox.length - actualStart,
    );
    if (actualDelete === 0 && inserted.length === 0) return [];
    const removed = inbox.slice(actualStart, actualStart + actualDelete);
    const outcome = discardRemoved && actualDelete > 0 ? ("canceled" as const) : undefined;
    const splice: InboxSplice = {
      target,
      start: actualStart,
      ...(actualDelete === 0 ? {} : { removedCount: actualDelete }),
      inserted,
      ...(outcome === undefined ? {} : { outcome }),
    };
    const event = this.session.append("agent/inbox/spliced", splice);
    if (discardRemoved) {
      for (const message of removed) {
        this.dispatch.emit("agent/inbox/discarded", { message });
      }
    }
    for (const message of event.data.inserted) {
      this.dispatch.emit("agent/inbox/inserted", { message });
    }
    return removed;
  }
}
