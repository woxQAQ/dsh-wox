import { describe, expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Context } from "@deepseek-ai/cordis";
import AgentRegistry from "@deepseek-ai/dsh-agent";
import { brandString } from "@deepseek-ai/dsh-brand";
import LlmRuntime, { createUserMessage, LlmAdapter } from "@deepseek-ai/dsh-llm";
import type {
  GenerateOptions,
  LlmModelInfo,
  LlmProviderInfo,
  LlmResolvedModelInfo,
  StreamChunk,
} from "@deepseek-ai/dsh-llm";
import type { SessionId } from "@deepseek-ai/dsh-session";
import SessionDataPersisted from "@deepseek-ai/dsh-session-data-persisted";
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection";
import SessionStore from "@deepseek-ai/dsh-session-store";
import { runtimeFromLog } from "../src/router.ts";
import { registerAcpHttpRoutes } from "../src/http-api.ts";
import { connectWorkbench } from "../src/client/workbench.ts";
import type { LauncherItem } from "../../_shared/workbench.ts";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import ToolRegistry from "@deepseek-ai/dsh-tools";
import * as ToolRegistryNative from "@deepseek-ai/dsh-tool-registry-native";
import AcpRuntimeService, {
  ACP_TOOL_NAME,
  presetIdForAcpAgent,
  type AcpSessionSnapshot,
} from "../src/index.ts";

const FAKE_AGENT_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "fake-acp-agent.ts");

class MockNativeLlmAdapter extends LlmAdapter {
  calls = 0;

  override providerInfo(provider: string): LlmProviderInfo {
    return { id: provider, name: "Mock Native" };
  }

  override async listModels(provider: string): Promise<readonly LlmModelInfo[]> {
    return [{ provider, id: "mock-1", name: "Mock 1" }];
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model };
  }

  override async *stream(_options: GenerateOptions): AsyncGenerator<StreamChunk> {
    this.calls += 1;
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "text-delta", index: 0, text: `native-llm-reply #${this.calls}` };
    yield {
      type: "block-end",
      index: 0,
      block: { type: "text", text: `native-llm-reply #${this.calls}` },
    };
    yield { type: "finish", reason: { kind: "stop" } };
  }
}

async function createTestHarness(acpConfig: Record<string, unknown> = {}) {
  const ctx = new Context();
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  await ctx.plugin(SessionDataPersisted);
  await ctx.plugin(LlmRuntime);
  await ctx.plugin(ToolRegistry);
  await ctx.plugin(ToolRegistryNative);
  await ctx.plugin(SystemPrompt, { personaPrefix: "Test persona" });
  await ctx.plugin(AgentRegistry);
  await ctx.plugin(AcpRuntimeService, acpConfig);

  const mockLlm = new MockNativeLlmAdapter();
  ctx.llm.registerAdapter(["mock-native"], mockLlm);

  return { ctx, mockLlm };
}

function userMsg(text: string) {
  return createUserMessage({
    content: [{ type: "text", text }],
    source: { kind: "user" },
  });
}

describe("dsh-acp integration", () => {
  test("launches through the Workspace controller, persists the driver and does not redirect late results", async () => {
    const { ctx, mockLlm } = await createTestHarness();
    const client = new Context();
    const routes = new Map<string, (request: Request) => Promise<Response>>();
    const handles: Awaited<ReturnType<typeof ctx.agents.create>>[] = [];
    const items = new Map<string, LauncherItem>();
    let workspace = { id: "project", path: process.cwd() };
    let selected = "";
    let label: ((id: string) => string | undefined) | undefined;
    const ready = Promise.withResolvers<void>();
    ctx.provide("connection", {
      fetch: {
        register(route: { path: string; fetch: (request: Request) => Promise<Response> }) {
          routes.set(route.path, route.fetch);
          return async () => {
            routes.delete(route.path);
          };
        },
      },
    } as never);
    ctx.provide("sessionController", {
      async create({ sessionId, workspaceId }: { sessionId: SessionId; workspaceId: string }) {
        expect(workspaceId).toBe("project");
        handles.push(
          await ctx.agents.create({
            sessionId,
            meta: { cwd: process.cwd(), agentPreset: "standard" },
            setup: () => {
              throw new Error("native preset mounted");
            },
          }),
        );
        return { sessionId };
      },
    } as never);
    const disposeRoutes = registerAcpHttpRoutes(ctx, ctx.acp);
    client.provide("sessions", {
      refresh: async () => {},
      list: { getSnapshot: () => ({ byId: {} }) },
    } as never);
    client.provide("uiWorkspace", {
      openSession(id: string) {
        selected = id;
      },
    } as never);
    client.provide("workbench", {
      getWorkspace: () => workspace,
      registerSessionLabel(fn: typeof label) {
        label = fn;
        return () => {
          label = undefined;
        };
      },
      registerLauncher(item: LauncherItem) {
        items.set(item.id, item);
        ready.resolve();
        return () => items.delete(item.id);
      },
    } as never);
    const unregister = ctx.acp.registerAgent({
      spec: { id: "fake", name: "Fake", command: process.execPath, args: [FAKE_AGENT_SCRIPT] },
    });
    const disposeClient = connectWorkbench(client, {
      fetch: async (path, init) => {
        const request = new Request(`http://localhost${path}`, init);
        return routes.get(path)!(request);
      },
    });
    try {
      await ready.promise;
      const launch = items.get("acp:fake")!;
      await launch.create(workspace);
      const session = handles[0]!.agent.session;
      expect(selected).toBe(session.id);
      expect(label?.(selected)).toBe("Fake");
      expect(session.header.agentPreset).toBeUndefined();
      expect(runtimeFromLog(session.snapshotEvents())).toBe("fake");
      expect(ctx.sessionProjections.getProjections(session).values.acpRuntime).toBe("fake");
      session.append("agent-preset/selected", { agentPreset: "standard" });
      await Promise.resolve();
      expect(ctx.acp.getSessionSnapshot(session.id).isAcp).toBe(true);
      const late = launch.create(workspace);
      workspace = { ...workspace, id: "other" };
      await late;
      expect(selected).toBe(session.id);
      expect(handles.length).toBe(2);
      expect(mockLlm.calls).toBe(0);
      const copy = (id: string) =>
        ctx.sessionData.create(
          brandString<SessionId>(id),
          { cwd: process.cwd() },
          { seed: session.snapshotEvents() },
        );
      const fork = await ctx.agents.createFromData(await copy("copied-acp"));
      handles.push(fork);
      expect(ctx.acp.getSessionSnapshot(fork.agent.id).agentId).toBe("fake");
      unregister();
      await expect(ctx.agents.createFromData(await copy("missing-acp"))).rejects.toThrow(
        "is not registered",
      );
      await expect(ctx.acp.createSession("missing", "project")).rejects.toThrow(
        "is not registered",
      );
    } finally {
      disposeClient();
      expect(items.size).toBe(0);
      await disposeRoutes();
      for (const handle of handles) await handle.dispose();
      await client.fiber.dispose();
      await ctx.fiber.dispose();
    }
  });

  test("negotiates ACP v2 with automatic v1 fallback and normalizes config options on probe", async () => {
    const { ctx } = await createTestHarness();
    try {
      ctx.acp.registerAgent({
        spec: {
          id: "v1-agent",
          name: "V1 Fallback Agent",
          command: process.execPath,
          args: [FAKE_AGENT_SCRIPT],
          env: { FAKE_ACP_REJECT_V2: "1" },
          processMode: "per-session",
        },
      });

      const caps = await ctx.acp.probeAgent("v1-agent", process.cwd());
      expect(caps.protocolVersion).toBe(1);
      expect(caps.loadSession).toBe(true);
      expect(caps.resumeSession).toBe(true);
      expect(caps.imageInput).toBe(true);
      expect(caps.options.map((o) => `${o.id}:${o.role}`)).toEqual([
        "model:model",
        "thought_level:reasoning",
        "mode:mode",
      ]);
    } finally {
      await ctx.fiber.dispose();
    }
  });

  test("routes native presets to ReactLoopAgent and ACP presets to AcpAgent with standard DSH events", async () => {
    const { ctx, mockLlm } = await createTestHarness();
    try {
      ctx.acp.registerAgent({
        spec: {
          id: "fake",
          name: "Fake ACP",
          command: process.execPath,
          args: [FAKE_AGENT_SCRIPT],
          processMode: "shared",
        },
      });

      // 1. Ordinary DSH session must keep using ReactLoopAgent + ctx.llm
      const nativeHandle = await ctx.agents.create({
        sessionId: brandString<SessionId>("sess-native-1"),
        agentOptions: { provider: "mock-native", model: "mock-1" },
        meta: { cwd: process.cwd(), agentPreset: "standard" },
      });
      nativeHandle.agent.followup(userMsg("hello native"));
      await nativeHandle.agent.whenIdle();

      expect(mockLlm.calls).toBe(1);
      expect(ctx.acp.getSessionSnapshot("sess-native-1").isAcp).toBe(false);
      const nativeAssistant = nativeHandle.agent.session
        .snapshotEvents()
        .find((e) => e.type === "assistant/message");
      expect(nativeAssistant).toBeDefined();

      // 2. ACP session must bypass ctx.llm completely and project standard DSH events
      const acpHandle = await ctx.agents.create({
        sessionId: brandString<SessionId>("sess-acp-1"),
        agentOptions: { provider: "mock-native", model: "mock-1" },
        meta: { cwd: process.cwd(), agentPreset: presetIdForAcpAgent("fake") },
      });

      const streamFrames: string[] = [];
      ctx.on("agent/assistant-stream", ({ agent, frame }) => {
        if (agent.id === acpHandle.agent.id) streamFrames.push(frame.type);
      });

      await ctx.acp.setSessionConfigOption("sess-acp-1", "model", "fake-pro");
      await ctx.acp.setSessionConfigOption("sess-acp-1", "thought_level", "high");

      acpHandle.agent.followup(userMsg("inspect readme"));
      await acpHandle.agent.whenIdle();

      // Native LLM must NEVER be called by an ACP session.
      expect(mockLlm.calls).toBe(1);
      expect(acpHandle.agent.model.current()).toBeUndefined();

      const events = acpHandle.agent.session.snapshotEvents();
      const types = events.map((e) => e.type);
      expect(types).toContain("turn/start");
      expect(types).toContain("step/start");
      expect(types).toContain("user/message");
      expect(types).toContain("tool/call");
      expect(types).toContain("tool/result");
      expect(types).toContain("todo/write");
      expect(types).toContain("assistant/message");
      expect(types).toContain("step/end");
      expect(types).toContain("turn/end");

      // Stream frames emitted for smooth UI rendering.
      expect(streamFrames[0]).toBe("start");
      expect(streamFrames).toContain("chunk");
      expect(streamFrames[streamFrames.length - 1]).toBe("end");

      const toolCall = events.find((e) => e.type === "tool/call");
      expect(toolCall?.data.name).toBe(ACP_TOOL_NAME);

      const toolResult = events.find((e) => e.type === "tool/result");
      const meta = (
        toolResult?.data.meta as { acp?: { kind?: string; status?: string; path?: string } }
      )?.acp;
      expect(meta?.kind).toBe("read");
      expect(meta?.status).toBe("completed");
      expect(meta?.path).toBe("README.md");

      const assistantEvents = events.filter((e) => e.type === "assistant/message");
      const replyText = assistantEvents
        .flatMap((e) => e.data.message.content)
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("");
      expect(replyText).toContain("model=fake-pro");
      expect(replyText).toContain("effort=high");
      expect(replyText).toContain("inspect readme");

      const snap = ctx.acp.getSessionSnapshot("sess-acp-1");
      expect(snap.isAcp).toBe(true);
      expect(snap.connected).toBe(true);
      expect(snap.options.find((o) => o.role === "model")?.currentValue).toBe("fake-pro");

      await nativeHandle.dispose();
      await acpHandle.dispose();
    } finally {
      await ctx.fiber.dispose();
    }
  });

  test("bridges native ACP session/request_permission options and records approval audit", async () => {
    const { ctx } = await createTestHarness();
    try {
      ctx.acp.registerAgent({
        spec: {
          id: "perm-agent",
          name: "Permission Agent",
          command: process.execPath,
          args: [FAKE_AGENT_SCRIPT],
          env: { FAKE_ACP_REQUIRE_PERMISSION: "1" },
          processMode: "per-session",
        },
      });

      const handle = await ctx.agents.create({
        sessionId: brandString<SessionId>("sess-perm-1"),
        meta: { cwd: process.cwd(), agentPreset: presetIdForAcpAgent("perm-agent") },
      });

      const seenPermissions: AcpSessionSnapshot["pendingPermissions"][number][] = [];
      const unsub = ctx.acp.subscribeSession("sess-perm-1", (snap) => {
        const perm = snap.pendingPermissions[0];
        if (perm !== undefined && !seenPermissions.some((p) => p.requestId === perm.requestId)) {
          seenPermissions.push(perm);
          // Approve using native `allow_always` optionId.
          void ctx.acp.answerPermission("sess-perm-1", perm.requestId, {
            outcome: "selected",
            optionId: "allow_always",
          });
        }
      });

      handle.agent.followup(userMsg("run command"));
      await handle.agent.whenIdle();
      unsub();

      expect(seenPermissions.length).toBe(1);
      expect(seenPermissions[0]!.options.map((o) => o.optionId)).toEqual([
        "allow_once",
        "allow_always",
        "reject_once",
      ]);

      const events = handle.agent.session.snapshotEvents();
      expect(events.some((e) => e.type === "approval/asked")).toBe(true);
      expect(events.some((e) => e.type === "approval/decided")).toBe(true);

      const replyText = events
        .filter((e) => e.type === "assistant/message")
        .flatMap((e) => e.data.message.content)
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("");
      expect(replyText).toContain("perm=selected:allow_always");

      await handle.dispose();
    } finally {
      await ctx.fiber.dispose();
    }
  });

  test("switches a blank native session seamlessly to AcpAgent on agent-preset/selected", async () => {
    const { ctx, mockLlm } = await createTestHarness();
    try {
      ctx.acp.registerAgent({
        spec: {
          id: "switchable",
          name: "Switchable ACP",
          command: process.execPath,
          args: [FAKE_AGENT_SCRIPT],
          processMode: "shared",
        },
      });

      const sid = brandString<SessionId>("sess-switch-1");
      const handle = await ctx.agents.create({
        sessionId: sid,
        agentOptions: { provider: "mock-native", model: "mock-1" },
        meta: { cwd: process.cwd(), agentPreset: "standard" },
      });

      expect(ctx.acp.getSessionSnapshot(sid).isAcp).toBe(false);

      // Simulate selecting an ACP preset in the Hero picker before turn 1.
      handle.agent.session.append("agent-preset/selected", {
        agentPreset: presetIdForAcpAgent("switchable"),
      });

      // Wait briefly for the microtask driver swap (dispose blank native -> resume ACP).
      for (let i = 0; i < 40 && !ctx.acp.getSessionSnapshot(sid).isAcp; i++) {
        await new Promise((r) => setTimeout(r, 15));
      }

      expect(ctx.acp.getSessionSnapshot(sid).isAcp).toBe(true);
      const liveAgent = ctx.agents.get(sid);
      expect(liveAgent).toBeDefined();
      liveAgent!.followup(userMsg("hello after switch"));
      await liveAgent!.whenIdle();

      expect(mockLlm.calls).toBe(0);
      const replyText = liveAgent!.session
        .snapshotEvents()
        .filter((e) => e.type === "assistant/message")
        .flatMap((e) => e.data.message.content)
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("");
      expect(replyText).toContain("acp-reply");
      expect(replyText).toContain("hello after switch");
    } finally {
      await ctx.fiber.dispose();
    }
  });
});
