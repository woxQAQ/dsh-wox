import { describe, expect, test } from "bun:test";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Context } from "@deepseek-ai/cordis";
import AgentRegistry from "@deepseek-ai/dsh-agent";
import { brandString } from "@deepseek-ai/dsh-brand";
import LlmRuntime from "@deepseek-ai/dsh-llm";
import type { SessionId } from "@deepseek-ai/dsh-session";
import SessionDataPersisted from "@deepseek-ai/dsh-session-data-persisted";
import SessionProjectionRegistry from "@deepseek-ai/dsh-session-projection";
import SessionStore from "@deepseek-ai/dsh-session-store";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import ToolRegistry from "@deepseek-ai/dsh-tools";
import * as ToolRegistryNative from "@deepseek-ai/dsh-tool-registry-native";
import AcpRuntimeService, { presetIdForAcpAgent } from "../../dsh-acp/src/index.ts";
import * as agyPlugin from "../src/index.ts";

const FAKE_AGENT_SCRIPT = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "dsh-acp",
  "tests",
  "fake-acp-agent.ts",
);

async function createAgyTestHarness() {
  const ctx = new Context();
  await ctx.plugin(SessionStore);
  await ctx.plugin(SessionProjectionRegistry);
  await ctx.plugin(SessionDataPersisted);
  await ctx.plugin(LlmRuntime);
  await ctx.plugin(ToolRegistry);
  await ctx.plugin(ToolRegistryNative);
  await ctx.plugin(SystemPrompt, { personaPrefix: "Test" });
  await ctx.plugin(AgentRegistry);
  await ctx.plugin(AcpRuntimeService, {});
  await ctx.plugin(agyPlugin, {
    id: "agy",
    displayName: "Antigravity",
    command: process.execPath,
    extraArgs: [],
    defaultEffort: "high",
    contextWindow: 400_000,
    order: 40,
  });
  return ctx;
}

describe("dsh-acp-agy plugin integration", () => {
  test("registers into ctx.acp, applies Antigravity dialect hooks, and unregisters cleanly", async () => {
    const ctx = new Context();
    await ctx.plugin(SessionStore);
    await ctx.plugin(SessionProjectionRegistry);
    await ctx.plugin(SessionDataPersisted);
    await ctx.plugin(LlmRuntime);
    await ctx.plugin(ToolRegistry);
    await ctx.plugin(ToolRegistryNative);
    await ctx.plugin(SystemPrompt, { personaPrefix: "Test" });
    await ctx.plugin(AgentRegistry);
    await ctx.plugin(AcpRuntimeService, {});

    try {
      // Mount the adapter plugin using fake-acp-agent with FAKE_ACP_EMIT_AGY_QUIRKS=1
      const reg = agyPlugin.createAntigravityRegistration({
        id: "agy",
        displayName: "Antigravity",
        command: process.execPath,
        extraArgs: [],
        defaultEffort: "high",
        contextWindow: 400_000,
        order: 40,
      });
      const disposeReg = ctx.acp.registerAgent({
        ...reg,
        spec: {
          ...reg.spec,
          command: process.execPath,
          args: [FAKE_AGENT_SCRIPT],
          env: { FAKE_ACP_EMIT_AGY_QUIRKS: "1" },
        },
      });

      expect(ctx.acp.listAgents().map((a) => a.id)).toEqual(["agy"]);

      const caps = await ctx.acp.probeAgent("agy", process.cwd());
      const reasoning = caps.options.find((o) => o.role === "reasoning");
      expect(reasoning?.name).toBe("Reasoning");
      expect(reasoning?.options.map((o) => o.name)).toEqual(["Low", "High"]);

      const handle = await ctx.agents.create({
        sessionId: brandString<SessionId>("sess-agy-1"),
        meta: { cwd: process.cwd(), agentPreset: presetIdForAcpAgent("agy") },
      });

      handle.agent.followup({
        id: brandString("msg-1"),
        role: "user",
        content: [{ type: "text", text: "build feature" }],
        source: { kind: "user" },
      });
      await handle.agent.whenIdle();

      const events = handle.agent.session.snapshotEvents();
      // `update_steps` was uplifted into standard `todo/write`
      const todoEvent = events.find((e) => e.type === "todo/write");
      expect(todoEvent?.data.todos).toEqual([
        { content: "Inspect workspace", status: "completed" },
        { content: "Implement change", status: "in_progress" },
      ]);

      // `AGY_CLI_AUTO_COMPACT_OVERRIDE` and defaultEffort=high were applied
      const replyText = events
        .filter((e) => e.type === "assistant/message")
        .flatMap((e) => e.data.message.content)
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join("");
      expect(replyText).toContain("effort=high");
      expect(replyText).toContain("compact=400000");

      // In-band `⚠` quota notice is classified as QUOTA turn failure
      handle.agent.followup({
        id: brandString("msg-2"),
        role: "user",
        content: [{ type: "text", text: "trigger-quota" }],
        source: { kind: "user" },
      });
      await handle.agent.whenIdle();

      const turnEnds = handle.agent.session.snapshotEvents().filter((e) => e.type === "turn/end");
      const lastTurnEnd = turnEnds[turnEnds.length - 1];
      expect(lastTurnEnd?.data.reason.kind).toBe("error");
      if (lastTurnEnd?.data.reason.kind === "error") {
        expect(lastTurnEnd.data.reason.error.code).toBe("QUOTA");
      }

      await handle.dispose();
      disposeReg();
      expect(ctx.acp.listAgents()).toEqual([]);
    } finally {
      await ctx.fiber.dispose();
    }
  });

  test("plugin entry mounts via Cordis inject=['acp'] cleanly", async () => {
    const ctx = await createAgyTestHarness();
    try {
      const agents = ctx.acp.listAgents();
      expect(agents.length).toBe(1);
      expect(agents[0]!.id).toBe("agy");
      expect(agents[0]!.presetId).toBe("acp:agy");
      expect(agents[0]!.name).toBe("Antigravity");
    } finally {
      await ctx.fiber.dispose();
    }
  });
});
