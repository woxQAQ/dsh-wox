/**
 * Minimal real stdio ACP agent used by integration tests.
 *
 * Behavior flags via env:
 * - `FAKE_ACP_REJECT_V2=1`: reject `protocolVersion: 2` with `-32602` to exercise v1 fallback
 * - `FAKE_ACP_NO_RESUME=1`: disable `sessionCapabilities.resume` and `loadSession`
 * - `FAKE_ACP_REQUIRE_PERMISSION=1`: emit `session/request_permission` before completing a tool call
 * - `FAKE_ACP_EMIT_AGY_QUIRKS=1`: emit `update_steps` tool call and optional quota notice on "trigger-quota"
 */

import { createInterface } from "node:readline";

const rejectV2 = process.env.FAKE_ACP_REJECT_V2 === "1";
const noResume = process.env.FAKE_ACP_NO_RESUME === "1";
const requirePermission = process.env.FAKE_ACP_REQUIRE_PERMISSION === "1";
const agyQuirks = process.env.FAKE_ACP_EMIT_AGY_QUIRKS === "1";

interface FakeSession {
  readonly id: string;
  readonly cwd: string;
  model: string;
  effort: string;
  mode: string;
  turns: string[];
}

const sessions = new Map<string, FakeSession>();
let nextSessionSeq = 1;
let nextReqId = 1000;
const pendingClientRequests = new Map<number, (result: unknown) => void>();

function send(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendUpdate(sessionId: string, update: Record<string, unknown>): void {
  send({ jsonrpc: "2.0", method: "session/update", params: { sessionId, update } });
}

function configOptionsFor(session: FakeSession) {
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      currentValue: session.model,
      options: [
        { value: "fake-fast", name: "Fake Fast" },
        { value: "fake-pro", name: "Fake Pro" },
      ],
    },
    {
      id: "thought_level",
      name: "Thought Level",
      category: "thought_level",
      currentValue: session.effort,
      options: [
        { value: "low", name: "low" },
        { value: "high", name: "high" },
      ],
    },
    {
      id: "mode",
      name: "Mode",
      category: "mode",
      currentValue: session.mode,
      options: [
        { value: "code", name: "Code" },
        { value: "plan", name: "Plan" },
      ],
    },
  ];
}

function requestClient(method: string, params: unknown): Promise<unknown> {
  const id = nextReqId++;
  return new Promise((resolve) => {
    pendingClientRequests.set(id, resolve);
    send({ jsonrpc: "2.0", id, method, params });
  });
}

async function handleRequest(
  id: number | string,
  method: string,
  params: Record<string, unknown>,
): Promise<void> {
  if (method === "initialize") {
    const requestedVersion =
      typeof params.protocolVersion === "number" ? params.protocolVersion : 1;
    if (rejectV2 && requestedVersion >= 2) {
      send({
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Unsupported protocolVersion 2" },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: requestedVersion,
        agentInfo: { name: "fake-acp", version: "1.0.0" },
        agentCapabilities: {
          loadSession: !noResume,
          sessionCapabilities: noResume ? {} : { resume: {} },
          promptCapabilities: { image: true },
        },
      },
    });
    return;
  }

  if (method === "session/new") {
    const sid = `remote_sess_${nextSessionSeq++}`;
    const session: FakeSession = {
      id: sid,
      cwd: String(params.cwd ?? process.cwd()),
      model: "fake-fast",
      effort: "low",
      mode: "code",
      turns: [],
    };
    sessions.set(sid, session);
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: sid,
        configOptions: configOptionsFor(session),
      },
    });
    return;
  }

  if (method === "session/resume" || method === "session/load") {
    const sid = String(params.sessionId ?? "");
    const existing = sessions.get(sid);
    if (existing === undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32001, message: `Unknown session ${sid}` } });
      return;
    }
    send({
      jsonrpc: "2.0",
      id,
      result: {
        sessionId: existing.id,
        configOptions: configOptionsFor(existing),
      },
    });
    return;
  }

  if (method === "session/set_config_option") {
    const sid = String(params.sessionId ?? "");
    const session = sessions.get(sid);
    if (session === undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32001, message: `Unknown session ${sid}` } });
      return;
    }
    const configId = String(params.configId ?? "");
    const value = String(params.value ?? "");
    if (configId === "model") session.model = value;
    if (configId === "thought_level") session.effort = value;
    if (configId === "mode") session.mode = value;
    send({
      jsonrpc: "2.0",
      id,
      result: { configOptions: configOptionsFor(session) },
    });
    return;
  }

  if (method === "session/close") {
    send({ jsonrpc: "2.0", id, result: {} });
    return;
  }

  if (method === "session/prompt") {
    const sid = String(params.sessionId ?? "");
    const session = sessions.get(sid);
    if (session === undefined) {
      send({ jsonrpc: "2.0", id, error: { code: -32001, message: `Unknown session ${sid}` } });
      return;
    }
    const blocks = Array.isArray(params.prompt)
      ? (params.prompt as Array<{ type?: string; text?: string }>)
      : [];
    const promptText = blocks
      .filter((b) => b.type === "text" && typeof b.text === "string")
      .map((b) => b.text!)
      .join("\n");
    session.turns.push(promptText);

    if (agyQuirks && promptText.includes("trigger-quota")) {
      sendUpdate(sid, {
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "⚠ You have exhausted your capacity for this model." },
      });
      send({ jsonrpc: "2.0", id, result: { stopReason: "end_turn" } });
      return;
    }

    sendUpdate(sid, {
      sessionUpdate: "agent_thought_chunk",
      content: { type: "text", text: `Thinking on ${session.model}/${session.effort}` },
    });

    if (agyQuirks) {
      sendUpdate(sid, {
        sessionUpdate: "tool_call",
        toolCallId: "tc_steps_1",
        name: "update_steps",
        kind: "other",
        status: "completed",
        rawInput: {
          steps: [
            { title: "Inspect workspace", status: "done" },
            { title: "Implement change", status: "in_progress" },
          ],
        },
      });
    } else {
      sendUpdate(sid, {
        sessionUpdate: "plan",
        entries: [{ content: "Run check", status: "in_progress" }],
      });
    }

    let permDecision = "none";
    if (requirePermission) {
      sendUpdate(sid, {
        sessionUpdate: "tool_call",
        toolCallId: "tc_exec_1",
        name: "run_command",
        kind: "execute",
        status: "in_progress",
        title: "Run echo",
        rawInput: { command: "echo hi" },
      });
      const res = (await requestClient("session/request_permission", {
        sessionId: sid,
        toolCall: {
          toolCallId: "tc_exec_1",
          name: "run_command",
          kind: "execute",
          title: "Run echo",
          rawInput: { command: "echo hi" },
        },
        options: [
          { optionId: "allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "allow_always", name: "Always allow", kind: "allow_always" },
          { optionId: "reject_once", name: "Reject", kind: "reject_once" },
        ],
      })) as { outcome?: { outcome?: string; optionId?: string } };
      permDecision =
        res?.outcome?.outcome === "selected"
          ? `selected:${res.outcome.optionId}`
          : String(res?.outcome?.outcome ?? "cancelled");
      sendUpdate(sid, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc_exec_1",
        status: permDecision.startsWith("selected:allow") ? "completed" : "cancelled",
        rawOutput: { output: `perm=${permDecision}`, exitCode: 0 },
      });
    } else {
      sendUpdate(sid, {
        sessionUpdate: "tool_call",
        toolCallId: "tc_read_1",
        name: "read_file",
        kind: "read",
        status: "in_progress",
        locations: [{ path: `${session.cwd}/README.md`, line: 1 }],
      });
      sendUpdate(sid, {
        sessionUpdate: "tool_call_update",
        toolCallId: "tc_read_1",
        status: "completed",
        rawOutput: "file contents",
      });
    }

    const envFlag = process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE ?? "";
    sendUpdate(sid, {
      sessionUpdate: "agent_message_chunk",
      content: {
        type: "text",
        text: `acp-reply(model=${session.model},effort=${session.effort},mode=${session.mode},turns=${session.turns.length},perm=${permDecision},compact=${envFlag}): ${promptText}`,
      },
    });
    send({
      jsonrpc: "2.0",
      id,
      result: {
        stopReason: "end_turn",
        usage: { inputTokens: 120, outputTokens: 35 },
      },
    });
    return;
  }

  send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed) as {
    id?: number | string;
    method?: string;
    params?: Record<string, unknown>;
    result?: unknown;
  };
  if (typeof msg.method === "string" && msg.id !== undefined) {
    void handleRequest(msg.id, msg.method, msg.params ?? {});
  } else if (typeof msg.id === "number" && pendingClientRequests.has(msg.id)) {
    const resolve = pendingClientRequests.get(msg.id)!;
    pendingClientRequests.delete(msg.id);
    resolve(msg.result);
  }
});
