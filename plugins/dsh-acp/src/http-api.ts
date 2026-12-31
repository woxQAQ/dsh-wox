/**
 * Authenticated Host HTTP & SSE routes for `dsh-acp` over `ctx.connection.fetch`.
 *
 * Exposes:
 * - `GET  /api/acp.agents`               — registered ACP agents & cached capabilities
 * - `POST /api/acp.create`              — workspace-scoped ACP Session
 * - `POST /api/acp.probe`                — probe an agent's live capabilities/options
 * - `GET  /api/acp.session?sessionId=…`  — current ACP state snapshot for a session
 * - `GET  /api/acp.events?sessionId=…`   — SSE stream of live option & permission updates
 * - `POST /api/acp.set-option`           — update a configOption (`model`, `reasoning`, `mode`, …)
 * - `POST /api/acp.permission`           — resolve a pending `session/request_permission` prompt
 */

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import {
  ACP_AGENTS_PATH,
  ACP_CREATE_PATH,
  ACP_EVENTS_PATH,
  ACP_PERMISSION_PATH,
  ACP_PROBE_PATH,
  ACP_SESSION_PATH,
  ACP_SET_OPTION_PATH,
  type AcpPermissionOutcome,
} from "./shared.ts";
import type { AcpService } from "./types.ts";

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

function jsonOk(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: NO_STORE_HEADERS });
}

function jsonError(message: string, status = 400): Response {
  return Response.json({ error: message }, { status, headers: NO_STORE_HEADERS });
}

async function readJsonBody(req: Request): Promise<Record<string, unknown>> {
  const parsed: unknown = await req.json();
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Expected JSON object body");
  }
  return parsed as Record<string, unknown>;
}

export function registerAcpHttpRoutes(ctx: Context, acp: AcpService): () => Promise<void> {
  const route = (
    method: "GET" | "POST",
    path: string,
    handler: (req: Request, url: URL) => Response | Promise<Response>,
  ) =>
    ctx.connection.fetch.register({
      path,
      methods: [method],
      requestBody: "buffered",
      fetch: async (req) => handler(req, new URL(req.url)),
    });

  const encoder = new TextEncoder();
  const offs: Array<() => Promise<void>> = [];

  offs.push(
    route("GET", ACP_AGENTS_PATH, () => {
      return jsonOk({ agents: acp.listAgents() });
    }),
  );

  offs.push(
    route("POST", ACP_CREATE_PATH, async (req) => {
      try {
        const { agentId, workspaceId } = await readJsonBody(req);
        if (typeof agentId !== "string" || typeof workspaceId !== "string" || !workspaceId.trim()) {
          return jsonError("Missing agentId or workspaceId");
        }
        if (!acp.getAgent(agentId)) return jsonError("Unknown ACP agent", 404);
        return jsonOk({ sessionId: await acp.createSession(agentId, workspaceId) });
      } catch (error) {
        return jsonError(error instanceof Error ? error.message : String(error));
      }
    }),
  );

  offs.push(
    route("POST", ACP_PROBE_PATH, async (req) => {
      try {
        const body = await readJsonBody(req);
        const agentId = typeof body.agentId === "string" ? body.agentId.trim() : "";
        const cwd = typeof body.cwd === "string" && body.cwd.length > 0 ? body.cwd : undefined;
        if (agentId.length === 0) return jsonError("Missing agentId");
        const capabilities = await acp.probeAgent(agentId, cwd);
        return jsonOk({ agentId, capabilities });
      } catch (error) {
        return jsonError(error instanceof Error ? error.message : String(error), 500);
      }
    }),
  );

  offs.push(
    route("GET", ACP_SESSION_PATH, (_req, url) => {
      const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
      if (sessionId.length === 0) return jsonError("Missing sessionId");
      return jsonOk(acp.getSessionSnapshot(sessionId));
    }),
  );

  offs.push(
    route("POST", ACP_SET_OPTION_PATH, async (req) => {
      try {
        const body = await readJsonBody(req);
        const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
        const configId = typeof body.configId === "string" ? body.configId.trim() : "";
        const value = typeof body.value === "string" ? body.value : "";
        if (!sessionId || !configId) return jsonError("Missing sessionId or configId");
        const snapshot = await acp.setSessionConfigOption(sessionId, configId, value);
        return jsonOk(snapshot);
      } catch (error) {
        return jsonError(error instanceof Error ? error.message : String(error), 500);
      }
    }),
  );

  offs.push(
    route("POST", ACP_PERMISSION_PATH, async (req) => {
      try {
        const body = await readJsonBody(req);
        const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
        const requestId = typeof body.requestId === "string" ? body.requestId.trim() : "";
        const rawOutcome = body.outcome as Record<string, unknown> | undefined;
        if (
          !sessionId ||
          !requestId ||
          rawOutcome === undefined ||
          typeof rawOutcome !== "object"
        ) {
          return jsonError("Missing sessionId, requestId, or outcome");
        }
        const outcome: AcpPermissionOutcome =
          rawOutcome.outcome === "selected" && typeof rawOutcome.optionId === "string"
            ? { outcome: "selected", optionId: rawOutcome.optionId }
            : { outcome: "cancelled" };
        await acp.answerPermission(sessionId, requestId, outcome);
        return jsonOk({ ok: true });
      } catch (error) {
        return jsonError(error instanceof Error ? error.message : String(error), 500);
      }
    }),
  );

  offs.push(
    route("GET", ACP_EVENTS_PATH, (req, url) => {
      const sessionId = url.searchParams.get("sessionId")?.trim() ?? "";
      if (sessionId.length === 0) return jsonError("Missing sessionId");

      let unsubscribe: (() => void) | undefined;
      let keepAlive: ReturnType<typeof setInterval> | undefined;
      const cleanup = (): void => {
        if (keepAlive !== undefined) {
          clearInterval(keepAlive);
          keepAlive = undefined;
        }
        unsubscribe?.();
        unsubscribe = undefined;
      };

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const push = (payload: unknown): void => {
            try {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            } catch {
              cleanup();
            }
          };
          push(acp.getSessionSnapshot(sessionId));
          unsubscribe = acp.subscribeSession(sessionId, (snapshot) => push(snapshot));
          keepAlive = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(": ping\n\n"));
            } catch {
              cleanup();
            }
          }, 20_000);
          keepAlive.unref?.();
          req.signal.addEventListener("abort", cleanup, { once: true });
        },
        cancel() {
          cleanup();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache, no-transform",
          connection: "keep-alive",
        },
      });
    }),
  );

  return async () => {
    await Promise.allSettled(offs.map((off) => off()));
  };
}
