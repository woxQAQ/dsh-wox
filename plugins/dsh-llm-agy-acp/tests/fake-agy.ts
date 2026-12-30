/**
 * In-process fake `agy acp --process-per-session` peer for end-to-end
 * behavioral testing. Speaks real ACP v1 NDJSON over duplex streams and real
 * Streamable HTTP MCP against the plugin's live `McpBridge`.
 */

import { PassThrough } from "node:stream";
import type { AcpChild, AcpSpawner } from "../src/acp-client.ts";

export interface RecordedSessionNew {
  sessionId: string;
  cwd: string;
  mcpServers: Array<{
    type: string;
    name: string;
    url: string;
    headers?: Array<{ name: string; value: string }>;
  }>;
  systemAppend?: string;
}

export interface RecordedPrompt {
  sessionId: string;
  prompt: unknown[];
  model: string;
  thoughtLevel: string;
}

export interface FakeSessionHandle {
  readonly sessionId: string;
  readonly cwd: string;
  readonly mcpServer?: { url: string; authHeader?: string };
  model: string;
  thoughtLevel: string;
  emitUpdate(update: Record<string, unknown>): void;
  requestPermission(
    toolCall: Record<string, unknown>,
    options?: Array<{ optionId: string; name: string; kind: string }>,
  ): Promise<{ outcome: { outcome: string; optionId?: string } }>;
  callMcp(
    method: string,
    params?: unknown,
    overrideAuth?: string,
    signal?: AbortSignal,
  ): Promise<{ status: number; body: unknown }>;
}

export type PromptScenario = (
  session: FakeSessionHandle,
  prompt: unknown[],
  signal: AbortSignal,
) => Promise<{
  stopReason: string;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    cachedReadTokens?: number;
    cachedWriteTokens?: number;
    thoughtTokens?: number;
    totalTokens?: number;
  };
}>;

export interface FakeAgyServer {
  readonly spawn: AcpSpawner;
  readonly spawns: Array<{
    argv: readonly string[];
    cwd: string;
    env?: Readonly<NodeJS.ProcessEnv>;
  }>;
  readonly sessionsCreated: RecordedSessionNew[];
  readonly prompts: RecordedPrompt[];
  readonly cancelledSessions: string[];
  readonly closedSessions: string[];
  setPromptHandler(handler: PromptScenario): void;
}

const DEFAULT_AVAILABLE_MODELS = [
  { modelId: "gemini-4-neon-low", name: "Gemini Neon (Low)" },
  { modelId: "gemini-4-neon-medium", name: "Gemini Neon (Medium)" },
  { modelId: "gemini-4-neon-high", name: "Gemini Neon (High)" },
  { modelId: "gemini-4-neon-xhigh", name: "Gemini Neon (XHigh)" },
  { modelId: "claude-opus-5-5-low", name: "Claude Opus 5.5 (Low)" },
  { modelId: "claude-opus-5-5-medium", name: "Claude Opus 5.5 (Medium)" },
  { modelId: "claude-opus-5-5-high", name: "Claude Opus 5.5 (High)" },
  { modelId: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
];

function buildConfigOptions(currentModel: string, currentLevel: string): unknown[] {
  const levelOptions =
    currentModel === "claude-opus-5-5"
      ? [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ]
      : [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
          { value: "xhigh", name: "Extra" },
        ];
  return [
    {
      id: "model",
      name: "Model",
      category: "model",
      type: "select",
      currentValue: currentModel,
      options: [
        { value: "gemini-4-neon", name: "Gemini Neon" },
        { value: "claude-opus-5-5", name: "Claude Opus 5.5" },
        { value: "gemini-pro-orchestrator", name: "Orchestrator (Carbon)" },
      ],
    },
    {
      id: "thought_level",
      name: "Thinking Level",
      category: "thought_level",
      type: "select",
      currentValue: currentLevel,
      options: levelOptions,
    },
  ];
}

export function createFakeAgyServer(initialHandler?: PromptScenario): FakeAgyServer {
  let promptHandler: PromptScenario =
    initialHandler ??
    (async (session) => {
      session.emitUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "ok" },
      });
      return { stopReason: "end_turn" };
    });

  const spawns: FakeAgyServer["spawns"] = [];
  const sessionsCreated: RecordedSessionNew[] = [];
  const prompts: RecordedPrompt[] = [];
  const cancelledSessions: string[] = [];
  const closedSessions: string[] = [];
  let sessionSeq = 0;

  const spawn: AcpSpawner = (argv, cwd, env): AcpChild => {
    spawns.push({ argv, cwd, ...(env !== undefined ? { env } : {}) });
    const stdin = new PassThrough();
    const stdout = new PassThrough();
    let exitedResolve!: (val: { code: number | null; signal: string | null }) => void;
    const exited = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      exitedResolve = resolve;
    });
    let terminated = false;
    let clientReqId = 10_000;
    const pendingClientReqs = new Map<
      number,
      { resolve: (v: unknown) => void; reject: (e: Error) => void }
    >();
    const sessions = new Map<string, FakeSessionHandle & { abort?: AbortController }>();

    const send = (payload: unknown): void => {
      if (!terminated) stdout.write(`${JSON.stringify(payload)}\n`);
    };

    const sendClientRequest = <T>(method: string, params: unknown): Promise<T> => {
      const id = ++clientReqId;
      return new Promise<T>((resolve, reject) => {
        pendingClientReqs.set(id, { resolve: resolve as (v: unknown) => void, reject });
        send({ jsonrpc: "2.0", id, method, params });
      });
    };

    let buf = "";
    stdin.setEncoding("utf8");
    stdin.on("data", (chunk: string) => {
      buf += chunk;
      let idx = buf.indexOf("\n");
      while (idx >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line.length > 0) void handleMessage(JSON.parse(line) as Record<string, unknown>);
        idx = buf.indexOf("\n");
      }
    });

    async function handleMessage(msg: Record<string, unknown>): Promise<void> {
      if (msg.method === undefined && typeof msg.id === "number") {
        const pending = pendingClientReqs.get(msg.id);
        if (pending === undefined) return;
        pendingClientReqs.delete(msg.id);
        if (msg.error !== undefined) pending.reject(new Error(JSON.stringify(msg.error)));
        else pending.resolve(msg.result);
        return;
      }

      const method = msg.method as string;
      const id = msg.id;
      const params = (msg.params ?? {}) as Record<string, unknown>;

      if (method === "session/cancel") {
        const sid = String(params.sessionId ?? "");
        cancelledSessions.push(sid);
        sessions.get(sid)?.abort?.abort(new Error("cancelled"));
        return;
      }

      try {
        if (method === "initialize") {
          send({
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: 1,
              agentInfo: { name: "Fake Antigravity ACP", version: "1.6.1" },
              agentCapabilities: {
                loadSession: true,
                promptCapabilities: { image: true },
                mcpCapabilities: { http: true },
                _meta: {
                  antigravity: {
                    systemPrompt: { append: true },
                    turnUsage: true,
                  },
                },
              },
            },
          });
          return;
        }

        if (method === "session/new") {
          const sid = `fake-session-${++sessionSeq}`;
          const sessionCwd = String(params.cwd ?? cwd);
          const mcpServers = (
            Array.isArray(params.mcpServers) ? params.mcpServers : []
          ) as RecordedSessionNew["mcpServers"];
          const meta = params._meta as
            | { antigravity?: { systemPrompt?: { append?: string } } }
            | undefined;
          const systemAppend = meta?.antigravity?.systemPrompt?.append;
          sessionsCreated.push({
            sessionId: sid,
            cwd: sessionCwd,
            mcpServers,
            ...(systemAppend !== undefined ? { systemAppend } : {}),
          });

          const primaryMcp = mcpServers[0];
          const authHeader = primaryMcp?.headers?.find(
            (h) => h.name.toLowerCase() === "authorization",
          )?.value;
          const handle: FakeSessionHandle & { abort?: AbortController } = {
            sessionId: sid,
            cwd: sessionCwd,
            ...(primaryMcp !== undefined
              ? {
                  mcpServer: {
                    url: primaryMcp.url,
                    ...(authHeader !== undefined ? { authHeader } : {}),
                  },
                }
              : {}),
            model: "gemini-4-neon",
            thoughtLevel: "high",
            emitUpdate: (update) => {
              send({
                jsonrpc: "2.0",
                method: "session/update",
                params: { sessionId: sid, update },
              });
            },
            requestPermission: (toolCall, options) =>
              sendClientRequest("session/request_permission", {
                sessionId: sid,
                toolCall,
                options: options ?? [
                  { optionId: "allow", name: "Allow once", kind: "allow_once" },
                  { optionId: "reject", name: "Reject once", kind: "reject_once" },
                ],
              }),
            callMcp: async (mcpMethod, mcpParams, overrideAuth, mcpSignal) => {
              if (handle.mcpServer === undefined)
                throw new Error("no MCP server attached to session");
              const headers: Record<string, string> = { "content-type": "application/json" };
              const auth = overrideAuth !== undefined ? overrideAuth : handle.mcpServer.authHeader;
              if (auth !== undefined && auth.length > 0) headers.authorization = auth;
              const res = await fetch(handle.mcpServer.url, {
                method: "POST",
                headers,
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  id: ++clientReqId,
                  method: mcpMethod,
                  params: mcpParams ?? {},
                }),
                ...(mcpSignal !== undefined ? { signal: mcpSignal } : {}),
              });
              const contentType = res.headers.get("content-type") ?? "";
              const text = await res.text();
              if (contentType.includes("text/event-stream")) {
                const dataLines = text
                  .split("\n")
                  .filter((l) => l.startsWith("data: "))
                  .map((l) => JSON.parse(l.slice("data: ".length)) as Record<string, unknown>);
                const reply = dataLines.find((d) => d.id !== undefined) ?? dataLines.at(-1);
                return { status: res.status, body: reply };
              }
              return { status: res.status, body: text.length > 0 ? JSON.parse(text) : undefined };
            },
          };
          sessions.set(sid, handle);

          send({
            jsonrpc: "2.0",
            id,
            result: {
              sessionId: sid,
              models: {
                availableModels: DEFAULT_AVAILABLE_MODELS,
                currentModelId: "gemini-4-neon-high",
              },
              configOptions: buildConfigOptions(handle.model, handle.thoughtLevel),
            },
          });
          return;
        }

        if (method === "session/set_config_option") {
          const sid = String(params.sessionId ?? "");
          const handle = sessions.get(sid);
          if (handle === undefined) throw new Error(`unknown session ${sid}`);
          if (params.configId === "model") handle.model = String(params.value);
          if (params.configId === "thought_level") handle.thoughtLevel = String(params.value);
          send({
            jsonrpc: "2.0",
            id,
            result: { configOptions: buildConfigOptions(handle.model, handle.thoughtLevel) },
          });
          return;
        }

        if (method === "session/close") {
          const sid = String(params.sessionId ?? "");
          closedSessions.push(sid);
          sessions.delete(sid);
          send({ jsonrpc: "2.0", id, result: {} });
          return;
        }

        if (method === "session/prompt") {
          const sid = String(params.sessionId ?? "");
          const handle = sessions.get(sid);
          if (handle === undefined) throw new Error(`unknown session ${sid}`);
          const prompt = Array.isArray(params.prompt) ? params.prompt : [];
          prompts.push({
            sessionId: sid,
            prompt,
            model: handle.model,
            thoughtLevel: handle.thoughtLevel,
          });
          const ac = new AbortController();
          handle.abort = ac;
          try {
            const result = await promptHandler(handle, prompt, ac.signal);
            send({ jsonrpc: "2.0", id, result });
          } finally {
            handle.abort = undefined;
          }
          return;
        }

        send({ jsonrpc: "2.0", id, error: { code: -32601, message: `unknown method ${method}` } });
      } catch (error) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32603, message: error instanceof Error ? error.message : String(error) },
        });
      }
    }

    return {
      stdin,
      stdout,
      exited,
      terminate: () => {
        if (terminated) return;
        terminated = true;
        stdin.end();
        stdout.end();
        exitedResolve({ code: 0, signal: "SIGTERM" });
      },
      stderrTail: () => "",
    };
  };

  return {
    spawn,
    spawns,
    sessionsCreated,
    prompts,
    cancelledSessions,
    closedSessions,
    setPromptHandler: (handler) => {
      promptHandler = handler;
    },
  };
}
