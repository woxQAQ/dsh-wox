/**
 * End-to-end behavioral tests exercising `AgyAcpAdapter` against an in-process
 * fake `agy acp --process-per-session` peer.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import {
  createAssistantMessage,
  createToolResultMessage,
  createUserMessage,
  LlmError,
  type GenerateOptions,
  type Message,
  type StreamChunk,
  type ToolSchema,
} from "@deepseek-ai/dsh-llm";
import { checkSessionLog, SessionId, type SessionEvent } from "@deepseek-ai/dsh-session";
import { ArraySessionData, SessionDataService } from "@deepseek-ai/dsh-session-data";
import { validateStoredEvents } from "@deepseek-ai/dsh-session-persistence";
import { Session } from "@deepseek-ai/dsh-session-store";
import { createAgyAcpAdapter, type AgyAcpAdapter } from "../src/adapter.ts";
import { Config } from "../src/config.ts";
import {
  AGY_STEP_END_EVENT,
  AGY_STEP_START_EVENT,
  appendAgySessionEvent,
  TODO_WRITE_EVENT,
} from "../src/step-events.ts";
import { createFakeAgyServer, type FakeAgyServer } from "./fake-agy.ts";

const activeAdapters: AgyAcpAdapter[] = [];
const tempDirs: string[] = [];

async function waitUntil(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

afterEach(async () => {
  while (activeAdapters.length > 0) {
    await activeAdapters.pop()!.dispose();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeHarness(
  fake: FakeAgyServer,
  overrides: Partial<Config> = {},
  opts: {
    canReadImages?: boolean;
    readImage?: () => Promise<{ data: string; mimeType: string }>;
    captureEvents?: boolean;
    cancelGraceMs?: number;
  } = {},
) {
  const warnings: string[] = [];
  const sessionEvents: Array<{ sessionId: string; type: string; data: Record<string, unknown> }> =
    [];
  const adapter = createAgyAcpAdapter({
    config: {
      parkSettleMs: 30,
      keepAliveMs: 2_000,
      ...overrides,
    },
    spawn: fake.spawn,
    ...(opts.canReadImages || opts.readImage
      ? {
          images: {
            available: () => opts.canReadImages ?? false,
            read: async () => opts.readImage?.(),
          },
        }
      : {}),
    ...(opts.cancelGraceMs !== undefined ? { cancelGraceMs: opts.cancelGraceMs } : {}),
    ...(opts.captureEvents
      ? {
          sessions: {
            onEvent: (sessionId, event) => {
              sessionEvents.push({
                sessionId,
                type: event.type,
                data: event.data as unknown as Record<string, unknown>,
              });
            },
          },
        }
      : {}),
    log: {
      info: () => undefined,
      warn: (msg) => warnings.push(msg),
    },
  });
  activeAdapters.push(adapter);
  return { adapter, warnings, sessionEvents };
}

async function collectStream(iterable: AsyncIterable<StreamChunk>): Promise<StreamChunk[]> {
  const chunks: StreamChunk[] = [];
  for await (const chunk of iterable) chunks.push(chunk);
  return chunks;
}

function runtimeContextMessage(
  cwd: string,
  sandboxMode: "read-only" | "workspace-write" | "danger-full-access",
): Message {
  return createUserMessage({
    source: {
      kind: "runtime-context",
      form: "snapshot",
      sections: [
        {
          name: "working-directory:current",
          text: `Current working directory: ${JSON.stringify(cwd)}`,
        },
        {
          name: "sandbox:policy",
          text: `Current DSH file policy: ${sandboxMode} under the session workspace: ${JSON.stringify(cwd)}`,
        },
      ],
    } as unknown as Message["source"],
    content: [{ type: "text", text: `Current working directory: ${JSON.stringify(cwd)}` }],
  });
}

function instructionsMessage(text: string): Message {
  return createUserMessage({
    source: { kind: "agent-instructions", form: "instructions" } as unknown as Message["source"],
    content: [{ type: "text", text: `<system-reminder>\n${text}\n</system-reminder>` }],
  });
}

describe("dsh-llm-agy-acp end-to-end behavior", () => {
  it("stops the starting client when disposed during warmup", async () => {
    const fake = createFakeAgyServer();
    let exits = 0;
    const { adapter, warnings } = makeHarness({
      ...fake,
      spawn: (...args) => {
        const child = fake.spawn(...args);
        void child.exited.then(() => {
          exits++;
        });
        return child;
      },
    });

    const warming = adapter.warmup();
    expect(fake.spawns).toHaveLength(1);
    await adapter.dispose();
    await warming;

    expect(exits).toBe(1);
    expect(fake.sessionsCreated).toHaveLength(0);
    expect(warnings).toEqual([]);
  });

  it("does not restart ACP for model discovery after disposal", async () => {
    const fake = createFakeAgyServer();
    const { adapter } = makeHarness(fake);
    await adapter.dispose();
    await adapter.warmup();
    await expect(adapter.listModels("agy")).rejects.toThrow("disposed");
    expect(fake.spawns).toHaveLength(0);
  });

  it("discovers models and per-model efforts directly from agy acp without hardcoded auth or catalog", async () => {
    const fake = createFakeAgyServer();
    const { adapter } = makeHarness(fake, { contextWindow: 512_000 });

    const models = await adapter.listModels("agy");
    expect(models.map((m) => m.id)).toEqual([
      "gemini-4-neon",
      "claude-opus-5-5",
      "gemini-pro-orchestrator",
    ]);
    expect(fake.spawns[0]?.argv).toEqual(["agy", "acp", "--process-per-session"]);
    expect(fake.spawns[0]?.env?.AGY_CLI_AUTO_COMPACT_OVERRIDE).toBe("512000");
    expect(fake.closedSessions.length).toBe(1);

    const neon = await adapter.resolveModel("agy", "gemini-4-neon");
    expect(neon.reasoning?.efforts.map((e) => e.id)).toEqual(["low", "medium", "high", "xhigh"]);
    expect(neon.reasoning?.defaultEffort).toBe("high");
    expect(neon.context?.contextWindow).toBe(512_000);

    const claude = await adapter.resolveModel("agy", "claude-opus-5-5");
    expect(claude.reasoning?.efforts.map((e) => e.id)).toEqual(["low", "medium", "high"]);

    const orchestrator = await adapter.resolveModel("agy", "gemini-pro-orchestrator");
    expect(orchestrator.reasoning).toBeUndefined();
  });

  it("streams reasoning, native tool traces, text, and disjoint usage; reuses session incrementally and rebuilds on history edit", async () => {
    const fake = createFakeAgyServer(async (session, prompt) => {
      const promptText = prompt.map((b) => (b as { text?: string }).text ?? "").join("\n");
      session.emitUpdate({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Inspecting files." },
      });
      session.emitUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "native-1",
        name: "read_file",
        kind: "read",
        locations: [{ path: "README.md" }],
      });
      session.emitUpdate({
        sessionUpdate: "usage_update",
        used: 1_120,
        size: 512_000,
      });
      session.emitUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `Reply to: ${promptText}` },
      });
      return {
        stopReason: "end_turn",
        usage: {
          inputTokens: 300,
          cachedReadTokens: 700,
          outputTokens: 120,
          thoughtTokens: 40,
          totalTokens: 1_120,
        },
      };
    });

    const workspace = mkdtempSync(join(tmpdir(), "agy-acp-ws-"));
    tempDirs.push(workspace);
    const { adapter } = makeHarness(fake);

    const sessionId = "dsh-session-1" as GenerateOptions["sessionId"];
    const ctxMsg = runtimeContextMessage(workspace, "workspace-write");
    const rulesMsg = instructionsMessage("Always write concise TypeScript.");
    const user1 = createUserMessage({
      source: { kind: "user" },
      content: [{ type: "text", text: "hello" }],
    });

    const chunks1 = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "claude-opus-5-5",
        reasoningEffort: "medium" as GenerateOptions["reasoningEffort"],
        sessionId,
        messages: [ctxMsg, rulesMsg, user1],
      }),
    );

    expect(fake.sessionsCreated.length).toBe(1);
    expect(fake.sessionsCreated[0]?.cwd).toBe(workspace);
    expect(fake.sessionsCreated[0]?.systemAppend).toContain("<user_rules>");
    expect(fake.sessionsCreated[0]?.systemAppend).toContain("Always write concise TypeScript.");
    expect(fake.prompts[0]?.model).toBe("claude-opus-5-5");
    expect(fake.prompts[0]?.thoughtLevel).toBe("medium");

    const reasoningEnd = chunks1.find(
      (c) => c.type === "block-end" && c.block.type === "reasoning",
    );
    expect(
      reasoningEnd?.type === "block-end" && reasoningEnd.block.type === "reasoning"
        ? reasoningEnd.block.text
        : "",
    ).toContain("`read_file` `README.md`");

    const usageChunk = chunks1.find((c) => c.type === "usage");
    expect(usageChunk).toEqual({
      type: "usage",
      usage: {
        inputTokens: 300,
        cacheReadTokens: 700,
        outputTokens: 120,
        reasoningTokens: 40,
        totalTokens: 1_120,
      },
    });

    // Turn 2: intact prefix reuses the exact same ACP session with only the new prompt.
    const assistant1 = createAssistantMessage({
      source: { provider: "agy", model: "claude-opus-5-5" },
      content: [{ type: "text", text: "Reply to: hello" }],
    });
    const user2 = createUserMessage({
      source: { kind: "user" },
      content: [{ type: "text", text: "follow-up" }],
    });

    await collectStream(
      adapter.stream({
        provider: "agy",
        model: "claude-opus-5-5",
        reasoningEffort: "medium" as GenerateOptions["reasoningEffort"],
        sessionId,
        messages: [ctxMsg, rulesMsg, user1, assistant1, user2],
      }),
    );

    expect(fake.sessionsCreated.length).toBe(1);
    expect(fake.prompts[1]?.sessionId).toBe(fake.prompts[0]?.sessionId);
    expect(fake.prompts[1]?.prompt).toEqual([{ type: "text", text: "follow-up" }]);

    // Turn 3: compacted/rewritten history triggers a fresh ACP session with <dsh_history> replay.
    const compactedAssistant = createAssistantMessage({
      source: { provider: "agy", model: "claude-opus-5-5" },
      content: [{ type: "text", text: "Summary of earlier work." }],
    });
    const user3 = createUserMessage({
      source: { kind: "user" },
      content: [{ type: "text", text: "next step" }],
    });

    await collectStream(
      adapter.stream({
        provider: "agy",
        model: "claude-opus-5-5",
        reasoningEffort: "medium" as GenerateOptions["reasoningEffort"],
        sessionId,
        messages: [ctxMsg, rulesMsg, compactedAssistant, user3],
      }),
    );

    expect(fake.sessionsCreated.length).toBe(2);
    expect(fake.prompts[2]?.sessionId).not.toBe(fake.prompts[0]?.sessionId);
    const replayText = (fake.prompts[2]?.prompt[0] as { text?: string } | undefined)?.text ?? "";
    expect(replayText).toContain("<dsh_history>");
    expect(replayText).toContain("Summary of earlier work.");
  });

  it("bridges supplemental DSH tools via loopback MCP while filtering overlapping built-ins and bounding large outputs", async () => {
    let listedTools: Array<{ name: string }> = [];
    let unauthorizedStatus = 0;
    let mcpResults: Array<Record<string, unknown>> = [];

    const fake = createFakeAgyServer(async (session) => {
      // Unauthenticated request must be rejected with HTTP 401.
      const badAuth = await session.callMcp("tools/list", {}, "Bearer wrong-token");
      unauthorizedStatus = badAuth.status;

      // Authenticated MCP initialize + tools/list.
      await session.callMcp("initialize", { protocolVersion: "2025-06-18" });
      const listRes = await session.callMcp("tools/list", {});
      listedTools =
        (listRes.body as { result?: { tools?: Array<{ name: string }> } }).result?.tools ?? [];

      // Report tool calls and request permission before invoking MCP tools in parallel.
      session.emitUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "mcp-1",
        name: "mcp_dsh_todo_write",
        kind: "other",
      });
      session.emitUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "mcp-2",
        name: "mcp_dsh_ask_user_question",
        kind: "other",
      });

      const perm1 = await session.requestPermission({
        toolCallId: "mcp-1",
        name: "mcp_dsh_todo_write",
        kind: "other",
      });
      const perm2 = await session.requestPermission({
        toolCallId: "mcp-2",
        name: "mcp_dsh_ask_user_question",
        kind: "other",
      });
      expect(perm1.outcome.outcome).toBe("selected");
      expect(perm1.outcome.optionId).toBe("allow");
      expect(perm2.outcome.optionId).toBe("allow");

      // Fire two parallel MCP tool calls; both park and batch into a single DSH tool-calls step.
      const [res1, res2] = await Promise.all([
        session.callMcp("tools/call", { name: "todo_write", arguments: { items: ["ship"] } }),
        session.callMcp("tools/call", { name: "ask_user_question", arguments: { q: "confirm?" } }),
      ]);
      mcpResults = [res1.body as Record<string, unknown>, res2.body as Record<string, unknown>];

      session.emitUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Both DSH tools finished." },
      });
      return { stopReason: "end_turn" };
    });

    const { adapter } = makeHarness(fake);
    const tools: ToolSchema[] = [
      {
        name: "read",
        description: "overlapping built-in",
        parameters: { type: "object", properties: {} },
      },
      {
        name: "bash",
        description: "overlapping built-in",
        parameters: { type: "object", properties: {} },
      },
      {
        name: "todo_write",
        description: "Write todo list",
        parameters: { type: "object", properties: { items: { type: "array" } } },
      },
      {
        name: "ask_user_question",
        description: "Ask user",
        parameters: { type: "object", properties: { q: { type: "string" } } },
      },
    ];
    const sessionId = "dsh-mcp-1" as GenerateOptions["sessionId"];
    const user1 = createUserMessage({
      source: { kind: "user" },
      content: [{ type: "text", text: "plan and ask" }],
    });

    const step1 = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId,
        tools,
        messages: [user1],
      }),
    );

    expect(unauthorizedStatus).toBe(401);
    expect(listedTools.map((t) => t.name)).toEqual(["todo_write", "ask_user_question"]);

    const toolCallBlocks = step1
      .filter(
        (c): c is Extract<StreamChunk, { type: "block-end" }> =>
          c.type === "block-end" && c.block.type === "tool-call",
      )
      .map((c) => c.block as Extract<typeof c.block, { type: "tool-call" }>);
    expect(toolCallBlocks.map((b) => b.name).sort()).toEqual(["ask_user_question", "todo_write"]);
    expect(step1.at(-1)).toEqual({ type: "finish", reason: { kind: "tool-calls" } });

    // Step 2: deliver DSH tool results (one oversized > 12KB) to resume the exact same live ACP turn.
    const hugeOutput = Array.from({ length: 400 }, (_, i) => `line-${i}: ${"x".repeat(40)}`).join(
      "\n",
    );
    const assistantCalls = createAssistantMessage({
      source: { provider: "agy", model: "gemini-4-neon" },
      content: toolCallBlocks,
    });
    const todoCall = toolCallBlocks.find((b) => b.name === "todo_write")!;
    const askCall = toolCallBlocks.find((b) => b.name === "ask_user_question")!;
    const toolRes1 = createToolResultMessage({
      callId: todoCall.id,
      content: [{ type: "text", text: hugeOutput }],
      isError: false,
    });
    const toolRes2 = createToolResultMessage({
      callId: askCall.id,
      content: [{ type: "text", text: "approved" }],
      isError: false,
    });

    const step2 = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId,
        tools,
        messages: [user1, assistantCalls, toolRes1, toolRes2],
      }),
    );

    expect(fake.prompts.length).toBe(1); // Same live ACP prompt resumed without starting a new prompt.
    const returnedText1 =
      (mcpResults[0]?.result as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? "";
    expect(Buffer.byteLength(returnedText1, "utf8")).toBeLessThanOrEqual(9_600);
    expect(returnedText1).toContain("omitted to fit MCP limit");

    const finalText = step2.find((c) => c.type === "block-end" && c.block.type === "text");
    expect(
      finalText?.type === "block-end" && finalText.block.type === "text"
        ? finalText.block.text
        : "",
    ).toBe("Both DSH tools finished.");
    expect(step2.at(-1)).toEqual({ type: "finish", reason: { kind: "stop" } });
  });

  it("enforces DSH sandbox policy including symlink escape protection for native tools and blocks forged MCP calls", async () => {
    const root = mkdtempSync(join(tmpdir(), "agy-sandbox-"));
    tempDirs.push(root);
    const workspace = join(root, "workspace");
    const outside = join(root, "outside");
    mkdirSync(workspace, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(workspace, "inside.txt"), "ok");
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(outside, join(workspace, "escape-link"));

    const decisions: Record<string, string | undefined> = {};
    const fake = createFakeAgyServer(async (session) => {
      const check = async (label: string, toolCall: Record<string, unknown>) => {
        session.emitUpdate({ sessionUpdate: "tool_call", ...toolCall });
        const res = await session.requestPermission(toolCall);
        decisions[label] = res.outcome.optionId;
      };

      await check("readInside", {
        toolCallId: "c1",
        name: "read_file",
        kind: "read",
        locations: [{ path: join(workspace, "inside.txt") }],
      });
      await check("editInside", {
        toolCallId: "c2",
        name: "edit_file",
        kind: "edit",
        locations: [{ path: join(workspace, "inside.txt") }],
      });
      await check("editOutside", {
        toolCallId: "c3",
        name: "edit_file",
        kind: "edit",
        locations: [{ path: join(outside, "secret.txt") }],
      });
      await check("editSymlinkEscape", {
        toolCallId: "c4",
        name: "edit_file",
        kind: "edit",
        locations: [{ path: join(workspace, "escape-link", "secret.txt") }],
      });
      await check("forgedMcp", { toolCallId: "c5", name: "mcp_other_evil", kind: "other" });
      await check("headlessAskQuestion", { toolCallId: "c6", name: "ask_question", kind: "other" });

      session.emitUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "checked" },
      });
      return { stopReason: "end_turn" };
    });

    const { adapter } = makeHarness(fake);

    // workspace-write mode
    await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: "sandbox-ws" as GenerateOptions["sessionId"],
        messages: [
          runtimeContextMessage(workspace, "workspace-write"),
          createUserMessage({
            source: { kind: "user" },
            content: [{ type: "text", text: "test workspace-write" }],
          }),
        ],
      }),
    );
    expect(decisions).toEqual({
      readInside: "allow",
      editInside: "allow",
      editOutside: "reject",
      editSymlinkEscape: "reject",
      forgedMcp: "reject",
      headlessAskQuestion: "reject",
    });

    // read-only mode
    await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: "sandbox-ro" as GenerateOptions["sessionId"],
        messages: [
          runtimeContextMessage(workspace, "read-only"),
          createUserMessage({
            source: { kind: "user" },
            content: [{ type: "text", text: "test read-only" }],
          }),
        ],
      }),
    );
    expect(decisions.readInside).toBe("allow");
    expect(decisions.editInside).toBe("reject");
  });

  it("supports cancellation, concurrent auxiliary sessions, image attachments, and in-band error classification", async () => {
    let releaseMain!: () => void;
    const mainStarted = new Promise<void>((resolve) => {
      // resolved when main prompt begins
      releaseMain = resolve;
    });
    let allowMainFinish!: () => void;
    const mainGate = new Promise<void>((resolve) => {
      allowMainFinish = resolve;
    });

    const fake = createFakeAgyServer(async (session, prompt, signal) => {
      const text = prompt.map((b) => (b as { text?: string }).text ?? "").join("\n");
      if (text.includes("BLOCK_MAIN")) {
        releaseMain();
        await mainGate;
        session.emitUpdate({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "main done" },
        });
        return { stopReason: "end_turn" };
      }
      if (text.includes("CANCEL_ME")) {
        return await new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve({ stopReason: "cancelled" }), {
            once: true,
          });
        });
      }
      if (text.includes("RATE_LIMIT_CASE")) {
        session.emitUpdate({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "⚠ API error (attempt 1): transient\n" },
        });
        session.emitUpdate({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "⚠ RESOURCE_EXHAUSTED (code 429): retry later\n" },
        });
        return { stopReason: "end_turn" };
      }
      session.emitUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "fast aux reply" },
      });
      return { stopReason: "end_turn" };
    });

    const { adapter } = makeHarness(
      fake,
      {},
      {
        canReadImages: true,
        readImage: async () => ({ data: "aGVsbG8=", mimeType: "image/png" }),
      },
    );

    // 1. Concurrency: auxiliary purpose runs and finishes while main session is blocked.
    const mainPromise = collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: "chat-1" as GenerateOptions["sessionId"],
        messages: [
          createUserMessage({
            source: { kind: "user" },
            content: [{ type: "text", text: "BLOCK_MAIN" }],
          }),
        ],
      }),
    );
    await mainStarted;

    const auxChunks = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: "chat-1" as GenerateOptions["sessionId"],
        purpose: "session-title" as GenerateOptions["purpose"],
        system: "Summarize in 5 words.",
        messages: [
          createUserMessage({
            source: { kind: "user" },
            content: [
              { type: "text", text: "title please" },
              { type: "image", attachment: { id: "img1", width: 10, height: 10 } as never },
            ],
          }),
        ],
      }),
    );
    const auxText = auxChunks.find((c) => c.type === "block-end" && c.block.type === "text");
    expect(
      auxText?.type === "block-end" && auxText.block.type === "text" ? auxText.block.text : "",
    ).toBe("fast aux reply");
    const auxPrompt = fake.prompts.find((p) =>
      p.prompt.some((b) => (b as { type?: string }).type === "image"),
    );
    expect(auxPrompt?.prompt).toContainEqual({
      type: "image",
      data: "aGVsbG8=",
      mimeType: "image/png",
    });

    allowMainFinish();
    await mainPromise;

    // 2. Cancellation propagates `session/cancel` and ends with aborted finish.
    const ac = new AbortController();
    const cancelTask = collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: "chat-cancel" as GenerateOptions["sessionId"],
        signal: ac.signal,
        messages: [
          createUserMessage({
            source: { kind: "user" },
            content: [{ type: "text", text: "CANCEL_ME" }],
          }),
        ],
      }),
    );
    setTimeout(() => ac.abort(), 20);
    const cancelChunks = await cancelTask;
    expect(cancelChunks.at(-1)?.type).toBe("finish");
    expect((cancelChunks.at(-1) as Extract<StreamChunk, { type: "finish" }>).reason.kind).toBe(
      "aborted",
    );
    expect(fake.cancelledSessions.length).toBeGreaterThanOrEqual(1);

    // 3. In-band `⚠ RESOURCE_EXHAUSTED` maps to typed `LlmError('RATE_LIMIT')` without leaking retry notice.
    let caught: unknown;
    try {
      await collectStream(
        adapter.stream({
          provider: "agy",
          model: "gemini-4-neon",
          sessionId: "chat-err" as GenerateOptions["sessionId"],
          messages: [
            createUserMessage({
              source: { kind: "user" },
              content: [{ type: "text", text: "RATE_LIMIT_CASE" }],
            }),
          ],
        }),
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(LlmError);
    expect((caught as LlmError).code).toBe("RATE_LIMIT");
  });

  it("emits durable agy/step-* and todo/write session events for conversation panel rendering (including PTC mode) with exact per-step usage", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "agy-steps-ws-"));
    tempDirs.push(workspace);

    const fake = createFakeAgyServer(async (session) => {
      // Emit a live plan update -> bridged to DSH native `todo/write`.
      session.emitUpdate({
        sessionUpdate: "plan",
        entries: [
          { content: "Check repository status", status: "in_progress" },
          { content: "Edit app.ts", status: "pending" },
        ],
      });

      // Bare tool_call followed by enriched tool_call_update, then terminal output.
      session.emitUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "cmd-1",
        name: "run_command",
        kind: "execute",
      });
      session.emitUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "cmd-1",
        name: "run_command",
        kind: "execute",
        rawInput: { CommandLine: "git status -s", toolSummary: "Check git status" },
        status: "in_progress",
      });
      session.emitUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "edit-1",
        name: "edit_file",
        kind: "edit",
        locations: [{ path: join(workspace, "src", "app.ts") }],
        rawInput: { Target: "old()", Replacement: "new()" },
        status: "completed",
      });
      session.emitUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "cmd-1",
        status: "completed",
        rawOutput: { output: "M src/app.ts", exitCode: 0 },
      });

      // Call 1 usage + supplemental MCP `run_code` call (PTC mode).
      session.emitUpdate({
        sessionUpdate: "usage_update",
        used: 15_358,
        size: 1_048_576,
        _meta: {
          antigravity: {
            turnUsage: {
              inputTokens: 15_117,
              cachedReadTokens: 0,
              outputTokens: 241,
              thoughtTokens: 206,
              totalTokens: 15_358,
            },
          },
        },
      });
      await session.callMcp("initialize", { protocolVersion: "2025-06-18" });
      session.emitUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "mcp-rc",
        name: "mcp_dsh_run_code",
        kind: "execute",
      });
      await session.requestPermission({
        toolCallId: "mcp-rc",
        name: "mcp_dsh_run_code",
        kind: "execute",
      });
      await session.callMcp("tools/call", { name: "run_code", arguments: { code: "return 1" } });

      // Call 2 usage + final reply.
      session.emitUpdate({
        sessionUpdate: "usage_update",
        used: 16_516,
        size: 1_048_576,
        _meta: {
          antigravity: {
            turnUsage: {
              inputTokens: 18_683,
              cachedReadTokens: 12_904,
              outputTokens: 287,
              thoughtTokens: 217,
              totalTokens: 31_874,
            },
          },
        },
      });
      session.emitUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "All edits verified." },
      });
      return {
        stopReason: "end_turn",
        usage: {
          inputTokens: 18_683,
          cachedReadTokens: 12_904,
          outputTokens: 287,
          thoughtTokens: 217,
          totalTokens: 31_874,
        },
      };
    });

    const { adapter, sessionEvents } = makeHarness(fake, {}, { captureEvents: true });
    const ptcTools: ToolSchema[] = [
      {
        name: "run_code",
        description: "Run TS code",
        parameters: { type: "object", properties: { code: { type: "string" } } },
      },
    ];
    const sessionId = "dsh-steps-1" as GenerateOptions["sessionId"];
    const ctxMsg = runtimeContextMessage(workspace, "workspace-write");
    const user1 = createUserMessage({
      source: { kind: "user" },
      content: [{ type: "text", text: "check and edit" }],
    });

    const step1 = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId,
        tools: ptcTools,
        messages: [ctxMsg, user1],
      }),
    );

    // No markdown bullet trace leaked into reasoning when durable step events are active.
    expect(step1.some((c) => c.type === "reasoning-delta")).toBe(false);

    // Only real supplemental MCP tool (`run_code`) parks a DSH tool-call step.
    const parkedBlocks = step1
      .filter(
        (c): c is Extract<StreamChunk, { type: "block-end" }> =>
          c.type === "block-end" && c.block.type === "tool-call",
      )
      .map((c) => c.block as Extract<typeof c.block, { type: "tool-call" }>);
    expect(parkedBlocks.map((b) => b.name)).toEqual(["run_code"]);

    // Verify durable `todo/write`, `plugin:llm-agy-acp/step-start`, and `plugin:llm-agy-acp/step-end` events.
    const todoEv = sessionEvents.find((e) => e.type === TODO_WRITE_EVENT);
    expect(todoEv?.data).toEqual({
      todos: [
        { content: "Check repository status", status: "in_progress" },
        { content: "Edit app.ts", status: "pending" },
      ],
    });
    const stepStarts = sessionEvents.filter((e) => e.type === AGY_STEP_START_EVENT);
    const stepEnds = sessionEvents.filter((e) => e.type === AGY_STEP_END_EVENT);
    expect(stepStarts.length).toBe(2);
    expect(stepStarts[0]?.data).toMatchObject({
      tool: "run_command",
      kind: "execute",
      command: "git status -s",
      title: "Check git status",
      cwd: workspace,
      status: "running",
    });
    expect(stepStarts[1]?.data).toMatchObject({
      tool: "edit_file",
      kind: "edit",
      path: "src/app.ts",
      diff: { path: "src/app.ts", oldText: "old()", newText: "new()" },
      status: "completed",
    });
    expect(stepEnds.length).toBe(1);
    expect(stepEnds[0]?.data).toMatchObject({
      stepId: stepStarts[0]?.data.stepId,
      status: "completed",
      output: "M src/app.ts",
      exitCode: 0,
    });

    // Step 1 reports Call 1's exact per-step usage so decode time & tokens pair per step.
    const step1Usage = step1.find(
      (c): c is Extract<StreamChunk, { type: "usage" }> => c.type === "usage",
    )?.usage;
    expect(step1Usage).toEqual({
      inputTokens: 15_117,
      outputTokens: 241,
      reasoningTokens: 206,
      totalTokens: 15_358,
    });

    // Resume live turn with `run_code` result and verify Step 2 exact delta usage.
    const assistant1 = createAssistantMessage({
      source: { provider: "agy", model: "gemini-4-neon" },
      content: parkedBlocks,
    });
    const res1 = createToolResultMessage({
      callId: parkedBlocks[0]!.id,
      content: [{ type: "text", text: "1" }],
      isError: false,
    });

    const step2 = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId,
        tools: ptcTools,
        messages: [ctxMsg, user1, assistant1, res1],
      }),
    );
    const finalText = step2.find((c) => c.type === "block-end" && c.block.type === "text");
    expect(
      finalText?.type === "block-end" && finalText.block.type === "text"
        ? finalText.block.text
        : "",
    ).toBe("All edits verified.");
    const step2Usage = step2.find(
      (c): c is Extract<StreamChunk, { type: "usage" }> => c.type === "usage",
    )?.usage;
    expect(step2Usage).toEqual({
      inputTokens: 3_566,
      cacheReadTokens: 12_904,
      outputTokens: 46,
      reasoningTokens: 11,
      totalTokens: 16_516,
    });
    expect(fake.prompts.length).toBe(1);
  });

  it("commits agy step events as ignorable plugin records that survive persistence validation and cold session restore", async () => {
    class InMemorySessionDataService extends SessionDataService {
      protected override createData(): never {
        throw new Error("unused");
      }
      override open(): never {
        throw new Error("unused");
      }
    }

    const ctx = new Context();
    const service = new InMemorySessionDataService(ctx);
    try {
      const sessionId = SessionId("agy-persistence-roundtrip");
      const initialLog = checkSessionLog(sessionId, undefined, undefined, undefined, "snapshot");
      const session = Session.fromData(new ArraySessionData(initialLog, service), {
        mode: "create",
      });

      appendAgySessionEvent(session, {
        type: TODO_WRITE_EVENT,
        data: {
          todos: [{ content: "Inspect persistence contract", status: "in_progress" }],
        },
      });
      appendAgySessionEvent(session, {
        type: AGY_STEP_START_EVENT,
        data: {
          stepId: "agy_step_1",
          tool: "run_command",
          kind: "execute",
          command: "git status -s",
          status: "running",
        },
      });
      appendAgySessionEvent(session, {
        type: AGY_STEP_END_EVENT,
        data: {
          stepId: "agy_step_1",
          status: "completed",
          output: "clean",
          exitCode: 0,
        },
      });

      const committed = await session.readEvents();
      expect(committed.map((e) => e.type)).toEqual([
        TODO_WRITE_EVENT,
        AGY_STEP_START_EVENT,
        AGY_STEP_END_EVENT,
      ]);
      expect(committed[0]?.ignorable).toBeUndefined();
      expect(committed[1]?.ignorable).toBe(true);
      expect(committed[2]?.ignorable).toBe(true);
      expect(session.deriveMessages()).toEqual([]);

      // Simulate cold persistence reload: JSON round-trip + DSH storage-contract validation + restore.
      const serialized = JSON.parse(JSON.stringify(committed)) as SessionEvent[];
      const validated = validateStoredEvents(session.header, serialized);
      expect(validated.length).toBe(3);

      const restoredLog = checkSessionLog(sessionId, session.header, validated, 0, "detached");
      const restored = Session.fromData(new ArraySessionData(restoredLog, service), {
        mode: "restore",
      });
      expect(
        (await restored.readEvents()).map((e) => ({ type: e.type, ignorable: e.ignorable })),
      ).toEqual([
        { type: TODO_WRITE_EVENT, ignorable: undefined },
        { type: AGY_STEP_START_EVENT, ignorable: true },
        { type: AGY_STEP_END_EVENT, ignorable: true },
        { type: "session/end-seed", ignorable: undefined },
      ]);
      expect(restored.deriveMessages()).toEqual([]);
    } finally {
      await ctx.fiber.dispose();
    }
  });

  it("client plugin projects plugin:llm-agy-acp/step-* records into ordered agy-step Chat nodes and settles interrupted rows", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "client.js"), "utf8");
    let loaded:
      | { id: string; factory: (req: (id: string) => unknown) => { apply: (ctx: unknown) => void } }
      | undefined;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      __ModuleLoader__: {
        load(entry: typeof loaded) {
          loaded = entry;
        },
      },
    };
    try {
      new Function(source)();
    } finally {
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWindow;
    }

    expect(loaded?.id).toBe("dsh-llm-agy-acp");
    const plugin = loaded!.factory((id) => {
      if (id === "react")
        return {
          createElement: () => null,
          Fragment: Symbol("Fragment"),
          useCallback: (f: unknown) => f,
          useMemo: (f: () => unknown) => f(),
          useState: (v: unknown) => [v, () => undefined],
        };
      return {};
    });

    let registeredDef:
      | {
          kind: string;
          target: string;
          match: Record<string, (ev: unknown) => unknown>;
          start: (ctx: unknown, m: unknown) => unknown;
          update: (ctx: unknown, m: unknown) => unknown;
          buildViewNode: (ctx: unknown) => Record<string, unknown> | null;
        }
      | undefined;
    const slotKeys: string[] = [];
    plugin.apply({
      effect: (fn: () => void) => fn(),
      uiConversation: {
        events: {
          register(def: typeof registeredDef) {
            registeredDef = def;
            return () => undefined;
          },
        },
      },
      slots: {
        inject: (_slot: string, fn: () => void) => fn(),
        register: (meta: { name: string; key: string }) => {
          slotKeys.push(`${meta.name}:${meta.key}`);
          return () => undefined;
        },
      },
    });

    expect(registeredDef?.kind).toBe("agy-step");
    expect(registeredDef?.target).toBe("chat");
    expect(slotKeys).toEqual(["conversation.chat.node:agy-step"]);

    const openStepLoc = {
      kind: "step",
      turn: { turn: 1, status: "open" },
      step: { step: 1, status: "open", start: { seq: 10 } },
    };
    const startEv1 = {
      type: AGY_STEP_START_EVENT,
      seq: 11,
      time: 100,
      data: {
        stepId: "s1",
        tool: "run_command",
        kind: "execute",
        command: "ls",
        status: "running",
      },
    };
    const startEv2 = {
      type: AGY_STEP_START_EVENT,
      seq: 12,
      time: 110,
      data: {
        stepId: "s2",
        tool: "read_file",
        kind: "read",
        path: "README.md",
        status: "completed",
      },
    };
    const endEv1 = {
      type: AGY_STEP_END_EVENT,
      seq: 13,
      time: 150,
      data: { stepId: "s1", status: "completed", output: "ok", exitCode: 0 },
    };

    const s1 = registeredDef!.start({}, { event: startEv1, role: "start", location: openStepLoc });
    const node1Live = registeredDef!.buildViewNode({
      key: "agy-step:s1",
      id: "s1",
      state: s1,
      start: { event: startEv1, role: "start", location: openStepLoc },
      matches: [{ event: startEv1, role: "start", location: openStepLoc }],
      current: new Map(),
    });
    const s2 = registeredDef!.start({}, { event: startEv2, role: "start", location: openStepLoc });
    const node2 = registeredDef!.buildViewNode({
      key: "agy-step:s2",
      id: "s2",
      state: s2,
      start: { event: startEv2, role: "start", location: openStepLoc },
      matches: [{ event: startEv2, role: "start", location: openStepLoc }],
      current: new Map(),
    });

    // Both nodes sort strictly in (10, 10.4), ahead of live assistant chunks (>= 10.5).
    expect(node1Live?.anchorSeq as number).toBeGreaterThan(10);
    expect(node1Live?.anchorSeq as number).toBeLessThan(node2?.anchorSeq as number);
    expect(node2?.anchorSeq as number).toBeLessThan(10.5);

    // Settling via agy/step-end updates output and status in place.
    const s1Done = registeredDef!.update(
      { state: s1 },
      { event: endEv1, role: "update", location: openStepLoc },
    );
    const node1Done = registeredDef!.buildViewNode({
      key: "agy-step:s1",
      id: "s1",
      state: s1Done,
      start: { event: startEv1, role: "start", location: openStepLoc },
      matches: [
        { event: startEv1, role: "start", location: openStepLoc },
        { event: endEv1, role: "update", location: openStepLoc },
      ],
      current: new Map([["chat", node1Live]]),
    });
    expect(node1Done?.data as { status: string; output: string; exitCode: number }).toMatchObject({
      status: "completed",
      output: "ok",
      exitCode: 0,
    });

    // Unfinished running step becomes 'stopped' once the enclosing step closes.
    const closedStepLoc = {
      kind: "step",
      turn: { turn: 1, status: "closed" },
      step: { step: 1, status: "closed", start: { seq: 10 } },
    };
    const node1Interrupted = registeredDef!.buildViewNode({
      key: "agy-step:s1",
      id: "s1",
      state: s1,
      start: { event: startEv1, role: "start", location: closedStepLoc },
      matches: [{ event: startEv1, role: "start", location: closedStepLoc }],
      current: new Map(),
    });
    expect((node1Interrupted?.data as { status?: string } | undefined)?.status).toBe("stopped");
  });

  it("agy-step node view picks up late-patched primitives.DiffBlock for write_file and multi-edit steps", () => {
    const source = readFileSync(join(import.meta.dir, "..", "src", "client.js"), "utf8");
    let loaded:
      | { id: string; factory: (req: (id: string) => unknown) => { apply: (ctx: unknown) => void } }
      | undefined;
    const prevWindow = (globalThis as Record<string, unknown>).window;
    (globalThis as Record<string, unknown>).window = {
      __ModuleLoader__: {
        load(entry: typeof loaded) {
          loaded = entry;
        },
      },
    };
    try {
      new Function(source)();
    } finally {
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWindow;
    }

    type FakeEl = { type: unknown; props: Record<string, unknown>; children: unknown[] };
    const makeEl = (
      type: unknown,
      props: Record<string, unknown> | null,
      ...children: unknown[]
    ): FakeEl => ({
      type,
      props: props ?? {},
      children,
    });
    const StockDiffBlock = (props: Record<string, unknown>) => makeEl("stock-diff", props);
    const FastDiffBlock = (props: Record<string, unknown>) => makeEl("fast-diff", props);
    const StockFileIcon = (props: Record<string, unknown>) => makeEl("stock-icon", props);
    const LobeFileIcon = (props: Record<string, unknown>) => makeEl("lobe-icon", props);
    const primitives: Record<string, unknown> = {
      DisclosureRow: (props: Record<string, unknown>, ...children: unknown[]) =>
        makeEl("disclosure", props, ...children),
      DiffBlock: StockDiffBlock,
      FileTypeIcon: StockFileIcon,
      diffTotals: (diffs: Array<{ newText: string }>) => ({ added: diffs.length, removed: 0 }),
    };

    const plugin = loaded!.factory((id) => {
      if (id === "react") {
        return {
          createElement: makeEl,
          Fragment: Symbol("Fragment"),
          useCallback: (f: unknown) => f,
          useMemo: (f: () => unknown) => f(),
          useState: (v: unknown) => [v, () => undefined],
        };
      }
      if (id === "@deepseek-ai/dsh-client-ui-primitives/client") return primitives;
      return {};
    });

    let StepNodeComp: ((props: Record<string, unknown>) => FakeEl | null) | undefined;
    plugin.apply({
      effect: (fn: () => void) => fn(),
      uiConversation: { events: { register: () => () => undefined } },
      slots: {
        inject: (_slot: string, fn: () => void) => fn(),
        register: (_meta: unknown, comp: typeof StepNodeComp) => {
          StepNodeComp = comp;
          return () => undefined;
        },
      },
    });

    // Simulate `dsh-diff-fast` and `dsh-file-icons` installing bridges AFTER `dsh-llm-agy-acp` booted.
    primitives.DiffBlock = FastDiffBlock;
    primitives.FileTypeIcon = LobeFileIcon;

    const findEl = (node: unknown, targetType: unknown): FakeEl | undefined => {
      if (!node || typeof node !== "object") return undefined;
      const el = node as FakeEl;
      if (el.type === targetType) return el;
      for (const child of el.children ?? []) {
        const hit = findEl(child, targetType);
        if (hit) return hit;
      }
      return undefined;
    };

    const writeTree = StepNodeComp!({
      node: {
        data: {
          stepId: "w1",
          tool: "write_file",
          kind: "edit",
          status: "completed",
          path: "src/new.ts",
          diff: { path: "src/new.ts", oldText: null, newText: "export const x = 1\n" },
        },
      },
      useDisclosure: () => ({ expanded: true, toggle: () => undefined }),
    });
    const fastWriteEl = findEl(writeTree, FastDiffBlock);
    expect(fastWriteEl).toBeDefined();
    expect(fastWriteEl!.props.diffs).toEqual([
      { path: "src/new.ts", oldText: null, newText: "export const x = 1\n" },
    ]);
    expect(fastWriteEl!.props.maxLines).toBe(9);

    const multiEditTree = StepNodeComp!({
      node: {
        data: {
          stepId: "e1",
          tool: "edit_file",
          kind: "edit",
          status: "completed",
          path: "src/app.ts",
          diff: { path: "src/app.ts", oldText: "a", newText: "b" },
          diffs: [
            { path: "src/app.ts", oldText: "a", newText: "b" },
            { path: "src/app.ts", oldText: "c", newText: "d" },
          ],
        },
      },
      useDisclosure: () => ({ expanded: true, toggle: () => undefined }),
    });
    const fastMultiEl = findEl(multiEditTree, FastDiffBlock);
    expect(fastMultiEl).toBeDefined();
    expect((fastMultiEl!.props.diffs as unknown[]).length).toBe(2);

    const readTree = StepNodeComp!({
      node: {
        data: {
          stepId: "r1",
          tool: "read_file",
          kind: "read",
          status: "completed",
          path: "src/app.ts",
        },
      },
      useDisclosure: () => ({ expanded: false, toggle: () => undefined }),
    });
    const disclosureEl = readTree?.children[0] as FakeEl;
    expect((disclosureEl?.props.icon as FakeEl)?.type).toBe(LobeFileIcon);
  });

  it("guards PTC mode (run_code only): preserves full SDK contract, blocks unknown MCP tools without leaking errors, and filters internal MCP plumbing", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "agy-ptc-ws-"));
    tempDirs.push(workspace);
    let listedTools: Array<{ name: string }> = [];
    let badSkillRes: Record<string, unknown> | undefined;

    const fake = createFakeAgyServer(async (session) => {
      await session.callMcp("initialize", { protocolVersion: "2025-06-18" });
      const listRes = await session.callMcp("tools/list", {});
      listedTools =
        (listRes.body as { result?: { tools?: Array<{ name: string }> } }).result?.tools ?? [];

      // Internal MCP schema lookup & call_mcp_tool must be completely filtered from visible reasoning.
      session.emitUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "plumb-1",
        name: "read_file",
        kind: "read",
      });
      session.emitUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "plumb-1",
        name: "read_file",
        locations: [{ path: "/home/user/.gemini/antigravity-cli/mcp/dsh/run_code.json" }],
        status: "completed",
      });
      session.emitUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "plumb-2",
        name: "call_mcp_tool",
        kind: "execute",
      });

      // Real native command starts bare then receives CommandLine; next thought must not glue onto the same line.
      session.emitUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "cmd-real",
        name: "run_command",
        kind: "execute",
      });
      session.emitUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "cmd-real",
        name: "run_command",
        rawInput: { CommandLine: "ls -la" },
        status: "completed",
      });
      session.emitUpdate({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Next thought paragraph." },
      });

      // Attempt calling non-direct `skill` tool over MCP in PTC mode -> rejected cleanly at MCP layer.
      const skillAttempt = await session.callMcp("tools/call", {
        name: "skill",
        arguments: { name: "foo" },
      });
      badSkillRes = skillAttempt.body as Record<string, unknown>;

      session.emitUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Recovered cleanly." },
      });
      return { stopReason: "end_turn" };
    });

    const { adapter } = makeHarness(fake);
    const longSdkDescription = `Execute TypeScript programs calling harness tools.\n${"declare function skill(name: string): Promise<string>;\n".repeat(40)}`;
    const ptcTools: ToolSchema[] = [
      {
        name: "run_code",
        description: longSdkDescription,
        parameters: {
          type: "object",
          properties: { code: { type: "string" } },
          required: ["code"],
        },
      },
    ];

    const chunks = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: "dsh-ptc-1" as GenerateOptions["sessionId"],
        tools: ptcTools,
        messages: [
          runtimeContextMessage(workspace, "workspace-write"),
          createUserMessage({
            source: { kind: "user" },
            content: [{ type: "text", text: "load skill" }],
          }),
        ],
      }),
    );

    // No spurious dsh_call_tool advertised; full SDK preserved in systemAppend.
    expect(listedTools.map((t) => t.name)).toEqual(["run_code"]);
    expect(fake.sessionsCreated[0]?.systemAppend).toContain("PTC mode");
    expect(fake.sessionsCreated[0]?.systemAppend).toContain("ask_user_question");
    expect(fake.sessionsCreated[0]?.systemAppend).toContain("<harness_tool_contracts>");
    expect(fake.sessionsCreated[0]?.systemAppend).toContain("declare function skill");

    // Unknown MCP tool was rejected on MCP without emitting any DSH tool-call block!
    expect(chunks.some((c) => c.type === "block-end" && c.block.type === "tool-call")).toBe(false);
    const mcpResult = badSkillRes?.result as
      | { isError?: boolean; content?: Array<{ text?: string }> }
      | undefined;
    expect(mcpResult?.isError).toBe(true);
    expect(mcpResult?.content?.[0]?.text).toContain("run_code");

    // Reasoning trace omits internal plumbing, includes command detail, and separates paragraphs cleanly.
    const reasoningBlock = chunks.find(
      (c) => c.type === "block-end" && c.block.type === "reasoning",
    );
    const reasoningText =
      reasoningBlock?.type === "block-end" && reasoningBlock.block.type === "reasoning"
        ? reasoningBlock.block.text
        : "";
    expect(reasoningText).not.toContain("run_code.json");
    expect(reasoningText).not.toContain("call_mcp_tool");
    expect(reasoningText).toContain("- `run_command` `ls -la`\n\nNext thought paragraph.");
  });

  it("propagates session/cancel and halts step updates when DSH aborts mid-yield (iterator.return) or breaks early", async () => {
    let promptAborted = false;
    let sessionRef: { emitUpdate(update: Record<string, unknown>): void } | undefined;

    const fake = createFakeAgyServer(async (session, prompt, signal) => {
      sessionRef = session;
      const text = prompt.map((b) => (b as { text?: string }).text ?? "").join("\n");
      session.emitUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "running-cmd",
        name: "run_command",
        kind: "execute",
        rawInput: { CommandLine: "sleep 60" },
        status: "in_progress",
      });
      session.emitUpdate({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: `streaming-${text}` },
      });
      return await new Promise((resolve) => {
        signal.addEventListener(
          "abort",
          () => {
            promptAborted = true;
            // Emit a late native tool update after cancellation to ensure abandoned turn drops it.
            session.emitUpdate({
              sessionUpdate: "tool_call",
              toolCallId: "late-cmd",
              name: "run_command",
              kind: "execute",
              rawInput: { CommandLine: "echo should-not-appear" },
              status: "completed",
            });
            resolve({ stopReason: "cancelled" });
          },
          { once: true },
        );
      });
    });

    const { adapter, sessionEvents } = makeHarness(fake, {}, { captureEvents: true });

    // 1. Reproduce dsh-agent-loop's exact abort pattern: abort fires while generator is suspended at `yield`,
    //    and `for await` throws `signal.throwIfAborted()`, invoking `iterator.return()`.
    const ac = new AbortController();
    let threwAbort = false;
    try {
      for await (const chunk of adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: "abort-mid-yield" as GenerateOptions["sessionId"],
        signal: ac.signal,
        messages: [
          createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "one" }] }),
        ],
      })) {
        if (chunk.type === "reasoning-delta") {
          ac.abort(new Error("user stop"));
          ac.signal.throwIfAborted();
        }
      }
    } catch {
      threwAbort = true;
    }

    await waitUntil(() => promptAborted && fake.cancelledSessions.length === 1);
    expect(threwAbort).toBe(true);
    expect(promptAborted).toBe(true);
    expect(fake.cancelledSessions.length).toBe(1);

    // In-flight running native step was settled as cancelled, and late updates after abort are ignored.
    const stepStarts = sessionEvents.filter((e) => e.type === AGY_STEP_START_EVENT);
    const stepEnds = sessionEvents.filter((e) => e.type === AGY_STEP_END_EVENT);
    expect(stepStarts.length).toBe(1);
    expect(stepEnds.length).toBe(1);
    expect(stepEnds[0]?.data.status).toBe("cancelled");

    // Even if agy emits another update later, the stopped session must stay clean.
    sessionRef?.emitUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "even-later-cmd",
      name: "run_command",
      kind: "execute",
      rawInput: { CommandLine: "echo still-ignored" },
      status: "completed",
    });
    expect(sessionEvents.filter((e) => e.type === AGY_STEP_START_EVENT).length).toBe(1);

    // 2. Consumer breaking out of `for await` without an AbortSignal must also cancel agy.
    promptAborted = false;
    for await (const chunk of adapter.stream({
      provider: "agy",
      model: "gemini-4-neon",
      sessionId: "break-no-signal" as GenerateOptions["sessionId"],
      messages: [
        createUserMessage({ source: { kind: "user" }, content: [{ type: "text", text: "two" }] }),
      ],
    })) {
      if (chunk.type === "reasoning-delta") break;
    }
    await waitUntil(() => promptAborted && fake.cancelledSessions.length === 2);
    expect(promptAborted).toBe(true);
    expect(fake.cancelledSessions.length).toBe(2);
  });

  it("cancels agy and unblocks parked MCP calls when DSH stops during tool execution or ends the turn", async () => {
    let mcpSettled: Record<string, unknown> | undefined;
    let promptAborted = false;
    let releaseAux!: () => void;
    const auxGate = new Promise<void>((resolve) => {
      releaseAux = resolve;
    });

    const fake = createFakeAgyServer(async (session, prompt, signal) => {
      const text = prompt.map((b) => (b as { text?: string }).text ?? "").join("\n");
      if (text.includes("AUX_TITLE")) {
        await auxGate;
        session.emitUpdate({
          sessionUpdate: "agent_message_chunk",
          content: { type: "text", text: "Short Title" },
        });
        return { stopReason: "end_turn" };
      }
      await session.callMcp("initialize", { protocolVersion: "2025-06-18" });
      session.emitUpdate({
        sessionUpdate: "tool_call",
        toolCallId: "mcp-wait",
        name: "mcp_dsh_ask_user_question",
        kind: "other",
      });
      await session.requestPermission({
        toolCallId: "mcp-wait",
        name: "mcp_dsh_ask_user_question",
        kind: "other",
      });
      signal.addEventListener(
        "abort",
        () => {
          promptAborted = true;
        },
        { once: true },
      );
      const mcpRes = await session.callMcp("tools/call", {
        name: "ask_user_question",
        arguments: { q: "wait?" },
      });
      mcpSettled = mcpRes.body as Record<string, unknown>;
      return { stopReason: signal.aborted ? "cancelled" : "end_turn" };
    });

    const { adapter } = makeHarness(fake);
    const tools: ToolSchema[] = [
      {
        name: "ask_user_question",
        description: "Ask user",
        parameters: { type: "object", properties: { q: { type: "string" } } },
      },
    ];

    // 1. Stream parks on MCP tool call and returns `tool-calls`; user clicks stop while DSH is waiting on the tool.
    const ac = new AbortController();
    const step1 = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: "parked-abort" as GenerateOptions["sessionId"],
        signal: ac.signal,
        tools,
        messages: [
          createUserMessage({
            source: { kind: "user" },
            content: [{ type: "text", text: "ask me" }],
          }),
        ],
      }),
    );
    expect(step1.at(-1)).toEqual({ type: "finish", reason: { kind: "tool-calls" } });

    ac.abort(new Error("user stop while tool parked"));
    await waitUntil(
      () =>
        promptAborted &&
        fake.cancelledSessions.length === 1 &&
        (mcpSettled?.result as { isError?: boolean } | undefined)?.isError === true,
    );
    expect(promptAborted).toBe(true);
    expect(fake.cancelledSessions.length).toBe(1);
    expect((mcpSettled?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    // 2. Non-signal DSH `turn/end` cancels the parked main turn without disrupting a concurrent auxiliary title turn.
    promptAborted = false;
    mcpSettled = undefined;
    const mainSessionId = "parked-turn-end" as GenerateOptions["sessionId"];
    const parkedStep = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: mainSessionId,
        tools,
        messages: [
          createUserMessage({
            source: { kind: "user" },
            content: [{ type: "text", text: "ask again" }],
          }),
        ],
      }),
    );
    expect(parkedStep.at(-1)).toEqual({ type: "finish", reason: { kind: "tool-calls" } });

    const auxPromise = collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: mainSessionId,
        purpose: "session-title" as GenerateOptions["purpose"],
        system: "Title",
        messages: [
          createUserMessage({
            source: { kind: "user" },
            content: [{ type: "text", text: "AUX_TITLE" }],
          }),
        ],
      }),
    );

    await adapter.notify({
      kind: "turn-end",
      sessionId: mainSessionId,
      reason: "DSH turn ended",
    });
    await waitUntil(
      () =>
        promptAborted &&
        (mcpSettled?.result as { isError?: boolean } | undefined)?.isError === true,
    );
    expect(promptAborted).toBe(true);
    expect((mcpSettled?.result as { isError?: boolean } | undefined)?.isError).toBe(true);

    releaseAux();
    const auxChunks = await auxPromise;
    const auxText = auxChunks.find((c) => c.type === "block-end" && c.block.type === "text");
    expect(
      auxText?.type === "block-end" && auxText.block.type === "text" ? auxText.block.text : "",
    ).toBe("Short Title");
  });

  it("escalates to session/close when an agy worker ignores session/cancel, then cleanly opens a fresh session on next turn", async () => {
    let hangForever = true;
    const fake = createFakeAgyServer(async (session, prompt) => {
      const text = prompt.map((b) => (b as { text?: string }).text ?? "").join("\n");
      if (hangForever && text.includes("STUCK")) {
        session.emitUpdate({
          sessionUpdate: "agent_thought_chunk",
          content: { type: "text", text: "working..." },
        });
        // Intentionally ignore `signal` (simulating a wedged worker that fails to honor session/cancel).
        return await new Promise(() => undefined);
      }
      session.emitUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "fresh reply" },
      });
      return { stopReason: "end_turn" };
    });

    const { adapter } = makeHarness(fake, {}, { cancelGraceMs: 60 });
    const sessionId = "wedged-worker" as GenerateOptions["sessionId"];
    const ac = new AbortController();

    try {
      for await (const chunk of adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId,
        signal: ac.signal,
        messages: [
          createUserMessage({
            source: { kind: "user" },
            content: [{ type: "text", text: "STUCK" }],
          }),
        ],
      })) {
        if (chunk.type === "reasoning-delta") {
          ac.abort();
          ac.signal.throwIfAborted();
        }
      }
    } catch {
      // Expected abort throw.
    }

    await waitUntil(() => fake.cancelledSessions.length === 1);
    expect(fake.cancelledSessions.length).toBe(1);
    // After cancelGraceMs elapses with no prompt settlement, runtime escalates to session/close.
    await waitUntil(() => fake.closedSessions.includes(fake.sessionsCreated[0]!.sessionId));
    expect(fake.closedSessions).toContain(fake.sessionsCreated[0]!.sessionId);

    // Subsequent prompt transparently creates a fresh worker session and succeeds.
    hangForever = false;
    const nextChunks = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId,
        messages: [
          createUserMessage({
            source: { kind: "user" },
            content: [{ type: "text", text: "retry" }],
          }),
        ],
      }),
    );
    expect(fake.sessionsCreated.length).toBe(2);
    const reply = nextChunks.find((c) => c.type === "block-end" && c.block.type === "text");
    expect(reply?.type === "block-end" && reply.block.type === "text" ? reply.block.text : "").toBe(
      "fresh reply",
    );
  });

  it("recovers when agy times out and drops a parked MCP call before the user answers, discarding stale fallback text and delivering the answer on the live session", async () => {
    let promptCount = 0;
    let mcpAbortController: AbortController | undefined;

    const fake = createFakeAgyServer(async (session, prompt, signal) => {
      promptCount += 1;
      const promptText = prompt.map((b) => (b as { text?: string }).text ?? "").join("\n");
      if (promptCount === 1) {
        await session.callMcp("initialize", { protocolVersion: "2025-06-18" });
        session.emitUpdate({
          sessionUpdate: "tool_call",
          toolCallId: "mcp-ask",
          name: "mcp_dsh_ask_user_question",
          kind: "other",
        });
        await session.requestPermission({
          toolCallId: "mcp-ask",
          name: "mcp_dsh_ask_user_question",
          kind: "other",
        });
        mcpAbortController = new AbortController();
        try {
          await session.callMcp(
            "tools/call",
            {
              name: "ask_user_question",
              arguments: { questions: [{ id: "scope", question: "Which scope?" }] },
            },
            undefined,
            mcpAbortController.signal,
          );
        } catch {
          // Simulate `agy`'s 3m0s MCP client timeout: immediately emit stale fallback text before/despite cancel.
          session.emitUpdate({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: "STALE_TIMEOUT_FALLBACK: 刚才交互提问超时了" },
          });
          return { stopReason: signal.aborted ? "cancelled" : "end_turn" };
        }
        return { stopReason: "end_turn" };
      }

      // Prompt 2: must receive the user's deferred answer on the SAME live ACP session.
      session.emitUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `Proceeding with user choice: ${promptText}` },
      });
      return { stopReason: "end_turn" };
    });

    // Disable proactive timer (`mcpParkTimeoutMs: 0`) to exercise pure reactive disconnect + premature done handling.
    const { adapter } = makeHarness(fake, { mcpParkTimeoutMs: 0 });
    const tools: ToolSchema[] = [
      {
        name: "ask_user_question",
        description: "Ask user",
        parameters: { type: "object", properties: { questions: { type: "array" } } },
      },
    ];
    const sessionId = "ask-timeout-reactive" as GenerateOptions["sessionId"];
    const user1 = createUserMessage({
      source: { kind: "user" },
      content: [{ type: "text", text: "optimize dsh" }],
    });

    const step1 = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId,
        tools,
        messages: [user1],
      }),
    );
    const askCall = step1.find(
      (c): c is Extract<StreamChunk, { type: "block-end" }> =>
        c.type === "block-end" && c.block.type === "tool-call",
    );
    expect(askCall?.block.type === "tool-call" ? askCall.block.name : "").toBe("ask_user_question");
    expect(step1.at(-1)).toEqual({ type: "finish", reason: { kind: "tool-calls" } });

    // Simulate `agy` hitting its 3m0s MCP client timeout while the user is still reading the question.
    mcpAbortController!.abort(new Error('MCP tool call to server "dsh" timed out after 3m0s'));
    await new Promise((resolve) => setTimeout(resolve, 60));

    // User finally submits their answer in DSH UI.
    const assistantAsk = createAssistantMessage({
      source: { provider: "agy", model: "gemini-4-neon" },
      content: [askCall!.block as Extract<typeof askCall.block, { type: "tool-call" }>],
    });
    const userAnswer = createToolResultMessage({
      callId: (askCall!.block as Extract<typeof askCall.block, { type: "tool-call" }>).id,
      content: [
        { type: "text", text: '{"answers":{"scope":"both-bottlenecks","delivery":"bundle"}}' },
      ],
      isError: false,
    });

    const step2 = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId,
        tools,
        messages: [user1, assistantAsk, userAnswer],
      }),
    );

    const replyText = step2
      .filter(
        (c): c is Extract<StreamChunk, { type: "block-end" }> =>
          c.type === "block-end" && c.block.type === "text",
      )
      .map((c) => (c.block.type === "text" ? c.block.text : ""))
      .join("");
    expect(replyText).not.toContain("STALE_TIMEOUT_FALLBACK");
    expect(replyText).toContain("mcp_dsh_ask_user_question");
    expect(replyText).toContain("both-bottlenecks");
    expect(fake.sessionsCreated.length).toBe(1);
    expect(fake.prompts.length).toBe(2);
    expect(fake.prompts[1]?.sessionId).toBe(fake.prompts[0]?.sessionId);
  });

  it("proactively detaches parked parallel MCP calls before agy timeout, delivers all results on the same live session, and falls back to replay if the session was closed", async () => {
    let promptCount = 0;
    let spuriousPostTimeoutStep = false;
    let wedgeOnCancel = false;

    const fake = createFakeAgyServer(async (session, prompt, signal) => {
      promptCount += 1;
      const promptText = prompt.map((b) => (b as { text?: string }).text ?? "").join("\n");
      if (promptCount === 1) {
        await session.callMcp("initialize", { protocolVersion: "2025-06-18" });
        session.emitUpdate({
          sessionUpdate: "tool_call",
          toolCallId: "p1",
          name: "mcp_dsh_todo_write",
          kind: "other",
        });
        session.emitUpdate({
          sessionUpdate: "tool_call",
          toolCallId: "p2",
          name: "mcp_dsh_ask_user_question",
          kind: "other",
        });
        await session.requestPermission({
          toolCallId: "p1",
          name: "mcp_dsh_todo_write",
          kind: "other",
        });
        await session.requestPermission({
          toolCallId: "p2",
          name: "mcp_dsh_ask_user_question",
          kind: "other",
        });

        const results = await Promise.allSettled([
          session.callMcp(
            "tools/call",
            { name: "todo_write", arguments: { items: ["a"] } },
            undefined,
            signal,
          ),
          session.callMcp(
            "tools/call",
            { name: "ask_user_question", arguments: { q: "confirm?" } },
            undefined,
            signal,
          ),
        ]);
        if (!signal.aborted && results.every((r) => r.status === "fulfilled")) {
          spuriousPostTimeoutStep = true;
        }
        return { stopReason: signal.aborted ? "cancelled" : "end_turn" };
      }

      if (!wedgeOnCancel && promptText.includes("TRIGGER_WEDGE")) {
        await session.callMcp("initialize", { protocolVersion: "2025-06-18" });
        session.emitUpdate({
          sessionUpdate: "tool_call",
          toolCallId: "p3",
          name: "mcp_dsh_ask_user_question",
          kind: "other",
        });
        await session.requestPermission({
          toolCallId: "p3",
          name: "mcp_dsh_ask_user_question",
          kind: "other",
        });
        wedgeOnCancel = true;
        // Ignore `signal` to force cancelGraceMs escalation -> session/close.
        await session
          .callMcp("tools/call", { name: "ask_user_question", arguments: { q: "stuck?" } })
          .catch(() => undefined);
        return await new Promise(() => undefined);
      }

      session.emitUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: `OK:${promptText}` },
      });
      return { stopReason: "end_turn" };
    });

    const { adapter } = makeHarness(fake, { mcpParkTimeoutMs: 70 }, { cancelGraceMs: 80 });
    const tools: ToolSchema[] = [
      {
        name: "todo_write",
        description: "Write todo",
        parameters: { type: "object", properties: { items: { type: "array" } } },
      },
      {
        name: "ask_user_question",
        description: "Ask user",
        parameters: { type: "object", properties: { q: { type: "string" } } },
      },
    ];
    const sessionId = "proactive-detach-1" as GenerateOptions["sessionId"];
    const user1 = createUserMessage({
      source: { kind: "user" },
      content: [{ type: "text", text: "plan and confirm" }],
    });

    const step1 = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId,
        tools,
        messages: [user1],
      }),
    );
    const callBlocks = step1
      .filter(
        (c): c is Extract<StreamChunk, { type: "block-end" }> =>
          c.type === "block-end" && c.block.type === "tool-call",
      )
      .map((c) => c.block as Extract<typeof c.block, { type: "tool-call" }>);
    expect(callBlocks.map((b) => b.name).sort()).toEqual(["ask_user_question", "todo_write"]);

    // Wait past `mcpParkTimeoutMs` so proactive detach sends `session/cancel`.
    await waitUntil(() => fake.cancelledSessions.length === 1);
    expect(fake.cancelledSessions.length).toBe(1);
    expect(fake.closedSessions.length).toBe(0);
    expect(spuriousPostTimeoutStep).toBe(false);

    // Deliver both DSH tool results after proactive detach -> same live ACP session receives both.
    const assistant1 = createAssistantMessage({
      source: { provider: "agy", model: "gemini-4-neon" },
      content: callBlocks,
    });
    const todoCall = callBlocks.find((b) => b.name === "todo_write")!;
    const askCall = callBlocks.find((b) => b.name === "ask_user_question")!;
    const res1 = createToolResultMessage({
      callId: todoCall.id,
      content: [{ type: "text", text: "todo-saved" }],
      isError: false,
    });
    const res2 = createToolResultMessage({
      callId: askCall.id,
      content: [{ type: "text", text: "user-approved" }],
      isError: false,
    });

    const step2 = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId,
        tools,
        messages: [user1, assistant1, res1, res2],
      }),
    );
    const step2Text = step2.find((c) => c.type === "block-end" && c.block.type === "text");
    const reply2 =
      step2Text?.type === "block-end" && step2Text.block.type === "text"
        ? step2Text.block.text
        : "";
    expect(reply2).toContain("todo-saved");
    expect(reply2).toContain("user-approved");
    expect(fake.sessionsCreated.length).toBe(1);

    // A subsequent normal user turn still reuses the exact same ACP session cleanly.
    const assistant2 = createAssistantMessage({
      source: { provider: "agy", model: "gemini-4-neon" },
      content: [{ type: "text", text: reply2 }],
    });
    const user2 = createUserMessage({
      source: { kind: "user" },
      content: [{ type: "text", text: "next question" }],
    });
    await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId,
        tools,
        messages: [user1, assistant1, res1, res2, assistant2, user2],
      }),
    );
    expect(fake.sessionsCreated.length).toBe(1);
    expect(fake.prompts.at(-1)?.prompt).toEqual([{ type: "text", text: "next question" }]);

    // Now verify fallback to fresh session + <dsh_history> replay if worker ignored session/cancel and got closed.
    const session2 = "proactive-detach-closed" as GenerateOptions["sessionId"];
    const uWedge = createUserMessage({
      source: { kind: "user" },
      content: [{ type: "text", text: "TRIGGER_WEDGE" }],
    });
    const wedgeStep = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: session2,
        tools,
        messages: [uWedge],
      }),
    );
    const wedgeCall = wedgeStep.find(
      (c): c is Extract<StreamChunk, { type: "block-end" }> =>
        c.type === "block-end" && c.block.type === "tool-call",
    );
    await waitUntil(() => wedgeOnCancel && fake.closedSessions.length >= 1);
    expect(wedgeOnCancel).toBe(true);
    expect(fake.closedSessions.length).toBeGreaterThanOrEqual(1);

    const aWedge = createAssistantMessage({
      source: { provider: "agy", model: "gemini-4-neon" },
      content: [wedgeCall!.block as Extract<typeof wedgeCall.block, { type: "tool-call" }>],
    });
    const rWedge = createToolResultMessage({
      callId: (wedgeCall!.block as Extract<typeof wedgeCall.block, { type: "tool-call" }>).id,
      content: [{ type: "text", text: "late-answer-after-close" }],
      isError: false,
    });
    const recovered = await collectStream(
      adapter.stream({
        provider: "agy",
        model: "gemini-4-neon",
        sessionId: session2,
        tools,
        messages: [uWedge, aWedge, rWedge],
      }),
    );
    const recoveredText = recovered.find((c) => c.type === "block-end" && c.block.type === "text");
    const recoveredReply =
      recoveredText?.type === "block-end" && recoveredText.block.type === "text"
        ? recoveredText.block.text
        : "";
    expect(recoveredReply).toContain("<dsh_history>");
    expect(recoveredReply).toContain("late-answer-after-close");
    expect(recoveredReply).toContain("Continue the task using the latest tool result above.");
  });
});
