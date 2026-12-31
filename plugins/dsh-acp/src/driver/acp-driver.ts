/**
 * `AcpAgentDriver`: owns ACP process pooling (`shared` vs `per-session`),
 * `AcpAgent` lifecycle (mirroring `dsh-agent-loop`'s rollback-covered
 * initialization and teardown), live session snapshots, and capability probing.
 */

import { homedir } from "node:os";
import type { Context } from "@deepseek-ai/cordis";
import type {
  AgentHandle,
  AgentOptions,
  AgentSetup,
  AgentStartRequest,
  SessionStartSource,
} from "@deepseek-ai/dsh-agent";
import type { Session, SessionId } from "@deepseek-ai/dsh-session";
import type { SessionData } from "@deepseek-ai/dsh-session-data";
import { SessionPreparation } from "@deepseek-ai/dsh-session-store";
import { normalizeSessionOptions } from "../capabilities.ts";
import { AcpClient } from "../protocol/client.ts";
import type { AcpSpawner } from "../protocol/spawner.ts";
import {
  acpAgentIdFromPreset,
  presetIdForAcpAgent,
  type AcpCapabilitySnapshot,
  type AcpPermissionOutcome,
  type AcpSessionSnapshot,
} from "../shared.ts";
import type { AcpAgentRegistration } from "../types.ts";
import type { AcpStore } from "../storage.ts";
import { AcpAgent, type AcpAgentHost, type ImageAttachmentReader } from "./acp-agent.ts";
import type { InboxProjectionLike } from "./inbox.ts";

function isFiberActive(ctx: Context): boolean {
  try {
    ctx.fiber.assertActive();
    return true;
  } catch {
    return false;
  }
}

export interface AcpDriverOptions {
  readonly ctx: Context;
  readonly spawn: AcpSpawner;
  readonly store: AcpStore;
  readonly getAgent: (id: string) => AcpAgentRegistration | undefined;
  readonly readInbox: (session: Session) => InboxProjectionLike;
  readonly readImage?: ImageAttachmentReader["readImage"] | undefined;
  readonly handshakeTimeoutMs: number;
  readonly sessionTimeoutMs: number;
  readonly idleSessionTtlMs: number;
  readonly cancelGraceMs: number;
  readonly clientVersion?: string;
}

interface SharedClientEntry {
  client: AcpClient | undefined;
  starting: Promise<AcpClient> | undefined;
  refCount: number;
  lastUsed: number;
}

function creationAborted(id: SessionId, reason: unknown): Error {
  if (reason instanceof Error) return reason;
  return new Error(`acp agent "${id}" creation aborted`, { cause: reason });
}

async function raceAbort<T>(
  operation: PromiseLike<T> | T,
  signal: AbortSignal,
  id: SessionId,
): Promise<T> {
  if (signal.aborted) throw creationAborted(id, signal.reason);
  const aborted = Promise.withResolvers<never>();
  const listener = (): void => aborted.reject(creationAborted(id, signal.reason));
  signal.addEventListener("abort", listener, { once: true });
  try {
    return await Promise.race([Promise.resolve(operation), aborted.promise]);
  } finally {
    signal.removeEventListener("abort", listener);
  }
}

export class AcpAgentDriver {
  private readonly liveAgents = new Map<
    SessionId,
    { agent: AcpAgent; dispose: () => Promise<void> }
  >();
  private readonly sharedClients = new Map<string, SharedClientEntry>();
  private readonly subscribers = new Map<string, Set<(snapshot: AcpSessionSnapshot) => void>>();
  private readonly teardown = new AbortController();
  private readonly reaper: ReturnType<typeof setInterval>;
  private readonly host: AcpAgentHost;
  private disposed = false;

  constructor(private readonly options: AcpDriverOptions) {
    this.host = {
      resolveRegistration: (agentId) => this.options.getAgent(agentId),
      acquireClient: (agentId, cwd, signal) => this.acquireClient(agentId, cwd, signal),
      releaseClient: (agentId, client) => this.releaseClient(agentId, client),
      readSavedBinding: (sessionId) => this.options.store.getSession(sessionId),
      saveBinding: (sessionId, binding) =>
        this.options.store.putSession(sessionId, {
          agentId: binding.agentId,
          ...(binding.acpSessionId !== undefined ? { acpSessionId: binding.acpSessionId } : {}),
          selectedOptions: { ...binding.selectedOptions },
          updatedAt: Date.now(),
        }),
      readCachedCapabilities: (agentId) => this.options.store.getCapabilities(agentId),
      saveCapabilities: (agentId, snapshot) =>
        this.options.store.putCapabilities(agentId, snapshot),
      ...(this.options.readImage !== undefined ? { readImage: this.options.readImage } : {}),
      sessionTimeoutMs: this.options.sessionTimeoutMs,
      cancelGraceMs: this.options.cancelGraceMs,
      onSnapshotChanged: (sessionId) => this.publishSnapshot(sessionId),
      logWarn: (message) => this.options.ctx.logger.warn(message),
    };

    this.reaper = setInterval(() => {
      void this.reapIdleSharedClients();
    }, 30_000);
    this.reaper.unref?.();
  }

  getLiveAgent(sessionId: SessionId): AcpAgent | undefined {
    return this.liveAgents.get(sessionId)?.agent;
  }

  async startPrepared(
    ownerCtx: Context,
    args: {
      readonly agentId: string;
      readonly session: Session;
      readonly data: SessionData;
      readonly agentOptions: AgentOptions;
      readonly source: SessionStartSource;
      readonly setup?: AgentSetup | undefined;
      readonly signal?: AbortSignal | undefined;
    },
  ): Promise<AgentHandle> {
    const { agentId, session, data, agentOptions, source, setup, signal: callerSignal } = args;
    const id = session.id;
    const hostCtx = this.options.ctx;

    const abort = new AbortController();
    const onCallerAbort = (): void => abort.abort(creationAborted(id, callerSignal?.reason));
    const onDriverTeardown = (): void => abort.abort(this.teardown.signal.reason);
    callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
    this.teardown.signal.addEventListener("abort", onDriverTeardown, { once: true });

    let machine: AcpAgent | undefined;
    let detachSession: (() => void) | undefined;
    let detachAgent: (() => void) | undefined;
    let disposing: Promise<void> | undefined;
    let publication: ReturnType<typeof Promise.withResolvers<void>> | undefined;
    let ready = false;
    const machineReady = Promise.withResolvers<void>();

    const teardown = (): Promise<void> =>
      (disposing ??= (async () => {
        abort.abort(new Error(`acp agent "${id}" disposed`));
        callerSignal?.removeEventListener("abort", onCallerAbort);
        this.teardown.signal.removeEventListener("abort", onDriverTeardown);
        if (publication !== undefined) await publication.promise;
        if (machine === undefined) await machineReady.promise;
        if (machine !== undefined) {
          try {
            machine.cancel({ kind: "disposed" }, { keepInbox: !ready });
          } catch {
            // Keep tearing down.
          }
          await machine.whenIdle().catch(() => undefined);
          await machine.shutdown().catch(() => undefined);
        }
        await machine?.scope.dispose().catch(() => undefined);
        await data.close().catch(() => undefined);
        detachAgent?.();
        detachSession?.();
        this.liveAgents.delete(id);
        this.publishSnapshot(id);
      })());

    let unfollowOwner: (() => Promise<void> | void) | undefined;
    let unfollowScope: (() => Promise<void> | void) | undefined;
    const dispose = async (): Promise<void> => {
      try {
        await teardown();
      } finally {
        await Promise.all([unfollowOwner?.(), unfollowScope?.()]);
      }
    };

    const argsSessionInbox = (s: Session): InboxProjectionLike => this.options.readInbox(s);
    const driverHost = this.host;

    try {
      ownerCtx.fiber.assertActive();
      if (this.disposed) throw new Error("ACP driver is disposed");
      if (callerSignal?.aborted) throw creationAborted(id, callerSignal.reason);

      const lastTurn = hostCtx.agents.turnBoundaryOf(session).lastTurn;
      unfollowOwner = ownerCtx.effect(function* () {
        const created = (machine = new AcpAgent(
          hostCtx,
          id,
          agentOptions,
          session,
          agentId,
          () => argsSessionInbox(session),
          lastTurn,
          abort.signal,
          driverHost,
        ));
        machineReady.resolve();
        if (isFiberActive(hostCtx)) {
          unfollowScope = hostCtx.effect(function* () {
            yield created.scope.rawDispose;
            yield () => teardown();
          }, `acp.scope(${id})`);
        }
        yield async () => {
          abort.abort(new Error(`acp agent "${id}" owner disposed`));
          try {
            await teardown();
          } finally {
            await unfollowScope?.();
          }
        };
      }, `acp.lifecycle(${id})`);
    } catch (error) {
      machineReady.resolve();
      callerSignal?.removeEventListener("abort", onCallerAbort);
      this.teardown.signal.removeEventListener("abort", onDriverTeardown);
      await data.close().catch(() => undefined);
      throw error;
    }

    const assertLive = (): void => {
      if (!abort.signal.aborted) return;
      throw abort.signal.reason instanceof Error
        ? abort.signal.reason
        : new Error(String(abort.signal.reason));
    };

    try {
      if (machine === undefined) throw new Error(`acp agent "${id}" did not initialize`);
      const agent = machine;
      assertLive();

      return await agent.runMaintenance(async () => {
        publication = Promise.withResolvers<void>();
        try {
          assertLive();
          await data.flush();
          assertLive();
          detachSession = agent.ctx.sessions.enter(session);
          agent.ctx.sessions.announce(session);
          assertLive();
          agent.inbox.restoreInterrupted();
          assertLive();
          const setupCommit = await raceAbort(setup?.(agent.ctx, agent), abort.signal, id);
          assertLive();
          // A direct launch records its runtime during setup. Persist it before
          // publishing the Agent so even an untouched blank can be restored.
          if (setup !== undefined) await data.flush();
          assertLive();
          setupCommit?.commit();
          assertLive();
          detachAgent = hostCtx.agents.enter(agent);
          this.liveAgents.set(id, { agent, dispose });
          await hostCtx.agents.announce(agent, source, abort.signal);
          assertLive();
          ready = true;
          callerSignal?.removeEventListener("abort", onCallerAbort);
          this.publishSnapshot(id);
          return { agent, dispose };
        } catch (error) {
          agent.cancel({ kind: "disposed" }, { keepInbox: true });
          throw error;
        } finally {
          publication.resolve();
          publication = undefined;
        }
      });
    } catch (error) {
      await dispose().catch(() => undefined);
      throw error;
    }
  }

  async startFromRequest(
    ownerCtx: Context,
    request: AgentStartRequest,
    agentId: string,
    preopenedData?: SessionData,
  ): Promise<AgentHandle> {
    const ctx = this.options.ctx;
    const { signal, setup, agentOptions = {} } = request;
    const resume = request.kind === "resume";

    let data: SessionData | undefined = preopenedData;
    if (data === undefined) {
      if (request.kind === "data") {
        data = request.data;
      } else if (request.kind === "resume") {
        data = await ctx.sessionData.open(request.sessionId, {
          mode: "write",
          ...(signal !== undefined ? { signal } : {}),
        });
      } else {
        data = await ctx.sessionData.create(
          request.sessionId,
          { ...request.meta },
          signal !== undefined ? { signal } : {},
        );
      }
    }

    try {
      if (signal?.aborted) throw creationAborted(data.header.id, signal.reason);
      using preparation = SessionPreparation.create(
        ctx.sessions.prepare(data, { mode: resume ? "restore" : "create" }),
      );
      if (resume) await data.flush();
      const owned = data;
      data = undefined;
      return await this.startPrepared(ownerCtx, {
        agentId,
        session: preparation.session,
        data: owned,
        agentOptions,
        source: resume ? "resume" : "startup",
        setup,
        signal,
      });
    } finally {
      if (data !== undefined) {
        await data.close().catch(() => undefined);
      }
    }
  }

  async probeAgent(agentId: string, cwd = homedir()): Promise<AcpCapabilitySnapshot> {
    const reg = this.options.getAgent(agentId);
    if (reg === undefined) {
      throw new Error(`ACP agent "${agentId}" is not registered`);
    }
    const client = await this.acquireClient(agentId, cwd);
    try {
      const baseParams = { cwd, mcpServers: [] as readonly unknown[] };
      const params = reg.dialect?.prepareNewSession
        ? reg.dialect.prepareNewSession(baseParams, { cwd })
        : baseParams;
      const session = await client.openSession(
        params,
        { onUpdate: () => undefined },
        this.options.sessionTimeoutMs,
      );
      const normalized = normalizeSessionOptions(session.optionsSource, reg.dialect);
      const snapshot: AcpCapabilitySnapshot = {
        protocolVersion: client.protocolVersion,
        ...(client.initializeResult?.agentInfo !== undefined
          ? { agentInfo: client.initializeResult.agentInfo }
          : {}),
        loadSession: client.supportsLoadSession,
        resumeSession: client.supportsResumeSession,
        imageInput: client.supportsImageInput,
        mcpHttp: client.supportsMcpHttp,
        options: normalized,
        probedAt: Date.now(),
      };
      await session.close();
      await this.options.store.putCapabilities(agentId, snapshot);
      return snapshot;
    } finally {
      await this.releaseClient(agentId, client);
    }
  }

  getSessionSnapshot(sessionId: string): AcpSessionSnapshot {
    const live = this.liveAgents.get(sessionId as SessionId)?.agent;
    if (live !== undefined) return live.snapshot();

    const saved = this.options.store.getSession(sessionId);
    const liveSession = this.options.ctx.sessions.get(sessionId as SessionId);
    const presetId =
      liveSession !== undefined
        ? (this.options.ctx.get("agentPresets")?.presetForSession(liveSession) ??
          liveSession.header.agentPreset)
        : undefined;
    const agentId = saved?.agentId ?? acpAgentIdFromPreset(presetId);

    if (agentId === undefined) {
      return {
        sessionId,
        isAcp: false,
        connected: false,
        options: [],
        pendingPermissions: [],
      };
    }

    const reg = this.options.getAgent(agentId);
    const caps = this.options.store.getCapabilities(agentId);
    const options = (caps?.options ?? []).map((opt) => {
      const selected = saved?.selectedOptions[opt.id];
      return selected !== undefined ? { ...opt, currentValue: selected } : opt;
    });
    return {
      sessionId,
      isAcp: true,
      agentId,
      agentName: reg?.spec.name ?? agentId,
      presetId: presetIdForAcpAgent(agentId),
      connected: false,
      ...(saved?.acpSessionId !== undefined ? { acpSessionId: saved.acpSessionId } : {}),
      options,
      pendingPermissions: [],
      ...(caps !== undefined ? { capabilities: caps } : {}),
    };
  }

  async setSessionConfigOption(
    sessionId: string,
    configId: string,
    value: string,
  ): Promise<AcpSessionSnapshot> {
    const live = this.liveAgents.get(sessionId as SessionId)?.agent;
    if (live !== undefined) {
      return live.setConfigOption(configId, value);
    }
    const existing = this.getSessionSnapshot(sessionId);
    if (!existing.isAcp || existing.agentId === undefined) {
      throw new Error(`Session "${sessionId}" is not an ACP session`);
    }
    const saved = this.options.store.getSession(sessionId);
    const nextSelected = { ...saved?.selectedOptions, [configId]: value };
    await this.options.store.putSession(sessionId, {
      agentId: existing.agentId,
      ...(saved?.acpSessionId !== undefined ? { acpSessionId: saved.acpSessionId } : {}),
      selectedOptions: nextSelected,
      updatedAt: Date.now(),
    });
    this.publishSnapshot(sessionId);
    return this.getSessionSnapshot(sessionId);
  }

  async answerPermission(
    sessionId: string,
    requestId: string,
    outcome: AcpPermissionOutcome,
  ): Promise<void> {
    const live = this.liveAgents.get(sessionId as SessionId)?.agent;
    if (live === undefined || !live.answerPermission(requestId, outcome)) {
      throw new Error(`Permission request "${requestId}" is no longer pending`);
    }
  }

  subscribeSession(
    sessionId: string,
    listener: (snapshot: AcpSessionSnapshot) => void,
  ): () => void {
    let set = this.subscribers.get(sessionId);
    if (set === undefined) {
      set = new Set();
      this.subscribers.set(sessionId, set);
    }
    set.add(listener);
    return () => {
      const current = this.subscribers.get(sessionId);
      if (current === undefined) return;
      current.delete(listener);
      if (current.size === 0) this.subscribers.delete(sessionId);
    };
  }

  async stopSharedClient(agentId: string): Promise<void> {
    const entry = this.sharedClients.get(agentId);
    if (entry === undefined) return;
    this.sharedClients.delete(agentId);
    await entry.client?.stop(1_000).catch(() => undefined);
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    clearInterval(this.reaper);
    this.teardown.abort(new Error("ACP driver disposed"));

    const agents = [...this.liveAgents.values()].map((item) => item.dispose());
    const clients = [...this.sharedClients.values()].map((entry) => entry.client?.stop(1_000));
    this.sharedClients.clear();
    await Promise.allSettled([...agents, ...clients]);
  }

  private publishSnapshot(sessionId: string): void {
    const set = this.subscribers.get(sessionId);
    if (set === undefined || set.size === 0) return;
    const snap = this.getSessionSnapshot(sessionId);
    for (const listener of Array.from(set)) {
      try {
        listener(snap);
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  private buildLaunch(
    reg: AcpAgentRegistration,
    cwd: string,
  ): {
    argv: readonly string[];
    cwd: string;
    env: Readonly<Record<string, string>>;
  } {
    const base = {
      argv: [reg.spec.command, ...(reg.spec.args ?? [])],
      cwd,
      env: { ...reg.spec.env },
    };
    return reg.dialect?.prepareLaunch ? reg.dialect.prepareLaunch(base, { cwd }) : base;
  }

  private async acquireClient(
    agentId: string,
    cwd: string,
    signal?: AbortSignal,
  ): Promise<AcpClient> {
    const reg = this.options.getAgent(agentId);
    if (reg === undefined) throw new Error(`ACP agent "${agentId}" is not registered`);

    if ((reg.spec.processMode ?? "per-session") === "per-session") {
      const launch = this.buildLaunch(reg, cwd);
      const client = new AcpClient({
        argv: launch.argv,
        cwd: launch.cwd,
        env: launch.env,
        spawn: this.options.spawn,
        clientName: "dsh-acp",
        clientVersion: this.options.clientVersion ?? "0.1.0",
        log: (msg) => this.options.ctx.logger.warn(msg),
      });
      await client.start(this.options.handshakeTimeoutMs, signal);
      return client;
    }

    let entry = this.sharedClients.get(agentId);
    if (entry === undefined) {
      entry = { client: undefined, starting: undefined, refCount: 0, lastUsed: Date.now() };
      this.sharedClients.set(agentId, entry);
    }
    entry.refCount += 1;
    entry.lastUsed = Date.now();

    if (entry.client?.alive === true) return entry.client;
    if (entry.starting === undefined) {
      const launch = this.buildLaunch(reg, homedir());
      const client = new AcpClient({
        argv: launch.argv,
        cwd: launch.cwd,
        env: launch.env,
        spawn: this.options.spawn,
        clientName: "dsh-acp",
        clientVersion: this.options.clientVersion ?? "0.1.0",
        log: (msg) => this.options.ctx.logger.warn(msg),
      });
      client.onExit(() => {
        if (entry?.client === client) entry.client = undefined;
      });
      entry.starting = client
        .start(this.options.handshakeTimeoutMs, signal)
        .then(() => {
          entry!.client = client;
          return client;
        })
        .catch(async (error) => {
          await client.stop(500).catch(() => undefined);
          throw error;
        })
        .finally(() => {
          entry!.starting = undefined;
        });
    }
    try {
      return await entry.starting;
    } catch (error) {
      entry.refCount = Math.max(0, entry.refCount - 1);
      throw error;
    }
  }

  private async releaseClient(agentId: string, client: AcpClient): Promise<void> {
    const reg = this.options.getAgent(agentId);
    if ((reg?.spec.processMode ?? "per-session") === "per-session") {
      await client.stop(1_000).catch(() => undefined);
      return;
    }
    const entry = this.sharedClients.get(agentId);
    if (entry !== undefined && entry.client === client) {
      entry.refCount = Math.max(0, entry.refCount - 1);
      entry.lastUsed = Date.now();
    }
  }

  private async reapIdleSharedClients(): Promise<void> {
    const now = Date.now();
    for (const [agentId, entry] of Array.from(this.sharedClients.entries())) {
      if (entry.refCount > 0 || entry.client === undefined) continue;
      if (now - entry.lastUsed < this.options.idleSessionTtlMs) continue;
      this.sharedClients.delete(agentId);
      await entry.client.stop(1_000).catch(() => undefined);
    }
  }
}
