/**
 * Multi-driver `AgentFactory` router for pure-plugin ACP integration.
 *
 * Mounts stock `@deepseek-ai/dsh-agent-loop` through a thin `agents` proxy that
 * captures its factory as `nativeFactory` while preserving `ctx.agentLoop`,
 * shared `inbox`/`modelSelection` projections, and prompt variables intact.
 *
 * Then registers a unified routing factory on the real `ctx.agents.setFactory`:
 * - Ordinary DSH presets (`standard`, `ptc`, `chat`, `minimal`, custom DSH) -> `nativeFactory`
 * - ACP presets (`acp:<id>`) or persisted ACP sessions -> `AcpAgentDriver`
 * - Blank sessions (`lastTurn === 0`) that switch across `native <-> acp` via
 *   `agent-preset/selected` seamlessly hand off to the target driver before
 *   their first turn starts.
 */

import type {} from "@deepseek-ai/dsh-agent-preset-registry";
import type { Context } from "@deepseek-ai/cordis";
import type {
  AgentFactory,
  AgentHandle,
  AgentOptions,
  AgentSetup,
  AgentStartRequest,
} from "@deepseek-ai/dsh-agent";
import type { Session, SessionEvent, SessionId } from "@deepseek-ai/dsh-session";
import type { SessionData } from "@deepseek-ai/dsh-session-data";
import { acpAgentIdFromPreset } from "./shared.ts";
import type { AcpStore } from "./storage.ts";
import type { AcpAgentDriver } from "./driver/acp-driver.ts";

interface LiveHandleRecord {
  readonly driverKind: "native" | "acp";
  readonly handle: AgentHandle;
  readonly ownerCtx: Context;
  readonly agentOptions: AgentOptions | undefined;
  readonly setup: AgentSetup | undefined;
}

function readLatestPresetFromEvents(
  headerPreset: string | undefined,
  events: readonly SessionEvent[],
): string | undefined {
  let preset = headerPreset;
  for (const event of events) {
    if (event.type === "agent-preset/selected") {
      preset = event.data.agentPreset;
    }
  }
  return preset;
}

export class AgentFactoryRouter {
  private readonly liveHandles = new Map<SessionId, LiveHandleRecord>();
  private readonly swapping = new Set<SessionId>();
  private nativeFactory: AgentFactory | undefined;

  constructor(
    private readonly ctx: Context,
    private readonly driver: AcpAgentDriver,
    private readonly store: AcpStore,
    private readonly hasAgent: (agentId: string) => boolean,
  ) {}

  /** Capture the factory registered by stock `@deepseek-ai/dsh-agent-loop`. */
  captureNativeFactory(factory: AgentFactory): () => void {
    this.nativeFactory = factory;
    return () => {
      if (this.nativeFactory === factory) this.nativeFactory = undefined;
    };
  }

  /** Build the unified `AgentFactory` installed on real `ctx.agents.setFactory`. */
  asAgentFactory(): AgentFactory {
    return {
      start: (ownerCtx, request) => this.start(ownerCtx, request),
    };
  }

  /**
   * Handle `agent-preset/selected` on a blank live session:
   * - `acp:a -> acp:b`: switch in place on `AcpAgent`.
   * - `native <-> acp`: dispose the idle blank driver and resume under the new driver.
   */
  handlePresetSelected(session: Session, nextPreset: string): void {
    const id = session.id;
    if (this.swapping.has(id)) return;
    const record = this.liveHandles.get(id);
    if (record === undefined) return;
    const boundary = this.ctx.agents.turnBoundaryOf(session);
    if (boundary.lastTurn > 0 || boundary.openTurnStartSeq !== null) return;
    if (record.handle.agent.status !== "idle") return;

    const nextAcpId = this.resolveRegisteredAcpId(nextPreset);
    const desiredKind: "native" | "acp" = nextAcpId !== undefined ? "acp" : "native";

    if (record.driverKind === "acp" && desiredKind === "acp" && nextAcpId !== undefined) {
      this.driver.getLiveAgent(id)?.switchAgent(nextAcpId);
      return;
    }
    if (record.driverKind === desiredKind) return;

    this.swapping.add(id);
    queueMicrotask(() => {
      void this.swapBlankDriver(id, record).finally(() => {
        this.swapping.delete(id);
      });
    });
  }

  private async swapBlankDriver(id: SessionId, previous: LiveHandleRecord): Promise<void> {
    if (this.liveHandles.get(id) !== previous) return;
    if (previous.handle.agent.status !== "idle") return;
    const prevSession = previous.handle.agent.session;
    const header = prevSession.header;
    const latestPreset = readLatestPresetFromEvents(
      header.agentPreset,
      prevSession.snapshotEvents(),
    );
    const hasPersistence = this.ctx.get("sessionPersistence") !== undefined;
    try {
      await previous.handle.dispose();
      if (hasPersistence) {
        await previous.ownerCtx.agents.resume({
          resumeSessionId: id,
          ...(previous.agentOptions !== undefined ? { agentOptions: previous.agentOptions } : {}),
          ...(previous.setup !== undefined ? { setup: previous.setup } : {}),
        });
      } else {
        await previous.ownerCtx.agents.create({
          sessionId: id,
          meta: {
            ...(header.cwd !== undefined ? { cwd: header.cwd } : {}),
            ...(latestPreset !== undefined ? { agentPreset: latestPreset } : {}),
          },
          ...(previous.agentOptions !== undefined ? { agentOptions: previous.agentOptions } : {}),
          ...(previous.setup !== undefined ? { setup: previous.setup } : {}),
        });
      }
    } catch (error) {
      this.ctx.logger.warn(
        `dsh-acp: failed to switch blank session "${id}" driver: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async start(ownerCtx: Context, request: AgentStartRequest): Promise<AgentHandle> {
    if (request.kind === "create") {
      const acpId = this.resolveRegisteredAcpId(request.meta?.agentPreset);
      if (acpId !== undefined) {
        return this.track(
          ownerCtx,
          request,
          "acp",
          await this.driver.startFromRequest(ownerCtx, request, acpId),
        );
      }
      return this.track(
        ownerCtx,
        request,
        "native",
        await this.requireNativeFactory().start(ownerCtx, request),
      );
    }

    if (request.kind === "data") {
      const data = request.data;
      const acpId = await this.detectAcpIdFromData(data);
      if (acpId !== undefined) {
        return this.track(
          ownerCtx,
          request,
          "acp",
          await this.driver.startFromRequest(ownerCtx, request, acpId, data),
        );
      }
      return this.track(
        ownerCtx,
        request,
        "native",
        await this.requireNativeFactory().start(ownerCtx, request),
      );
    }

    // `resume`: check persisted ACP binding first, then inspect stored preset events.
    const saved = this.store.getSession(request.sessionId);
    if (saved !== undefined && this.hasAgent(saved.agentId)) {
      return this.track(
        ownerCtx,
        request,
        "acp",
        await this.driver.startFromRequest(ownerCtx, request, saved.agentId),
      );
    }

    let data: SessionData | undefined;
    try {
      data = await this.ctx.sessionData.open(request.sessionId, {
        mode: "write",
        ...(request.signal !== undefined ? { signal: request.signal } : {}),
      });
      const acpId = await this.detectAcpIdFromData(data);
      if (acpId !== undefined) {
        const owned = data;
        data = undefined;
        return this.track(
          ownerCtx,
          request,
          "acp",
          await this.driver.startFromRequest(ownerCtx, request, acpId, owned),
        );
      }
      // Close before delegating to stock AgentLoop so it acquires the writer cleanly.
      await data.close();
      data = undefined;
      return this.track(
        ownerCtx,
        request,
        "native",
        await this.requireNativeFactory().start(ownerCtx, request),
      );
    } catch (error) {
      if (data !== undefined) {
        await data.close().catch(() => undefined);
      }
      throw error;
    }
  }

  private async detectAcpIdFromData(data: SessionData): Promise<string | undefined> {
    const saved = this.store.getSession(data.header.id);
    if (saved !== undefined && this.hasAgent(saved.agentId)) return saved.agentId;
    try {
      const events = await data.readEvents();
      const preset = readLatestPresetFromEvents(data.header.agentPreset, events);
      return this.resolveRegisteredAcpId(preset);
    } catch {
      return this.resolveRegisteredAcpId(data.header.agentPreset);
    }
  }

  private resolveRegisteredAcpId(presetId: string | undefined): string | undefined {
    const candidate = acpAgentIdFromPreset(presetId);
    if (candidate === undefined) return undefined;
    return this.hasAgent(candidate) ? candidate : undefined;
  }

  private requireNativeFactory(): AgentFactory {
    if (this.nativeFactory === undefined) {
      throw new Error("dsh-acp: native agent-loop factory is not initialized");
    }
    return this.nativeFactory;
  }

  private track(
    ownerCtx: Context,
    request: AgentStartRequest,
    driverKind: "native" | "acp",
    handle: AgentHandle,
  ): AgentHandle {
    const id = handle.agent.id;
    const wrapped: AgentHandle = {
      agent: handle.agent,
      dispose: async () => {
        if (this.liveHandles.get(id)?.handle === wrapped) {
          this.liveHandles.delete(id);
        }
        await handle.dispose();
      },
    };
    this.liveHandles.set(id, {
      driverKind,
      handle: wrapped,
      ownerCtx,
      agentOptions: request.agentOptions,
      setup: request.setup,
    });
    return wrapped;
  }
}
