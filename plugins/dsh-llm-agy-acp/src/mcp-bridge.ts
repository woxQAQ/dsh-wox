/**
 * Loopback Streamable HTTP MCP server exposing supplemental DSH tools to `agy`.
 *
 * Each ACP session mounts an isolated `McpTenant` handle (`/mcp/<tenantKey>`)
 * guarded by a per-session bearer token. `tools/call` streams SSE immediately
 * and emits periodic keepalive/progress frames so long-running DSH tools
 * (subagents, approvals, builds) never hit HTTP header timeouts.
 */

import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface BridgeTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export type BridgeContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

export interface BridgeToolResult {
  content: BridgeContent[];
  isError?: boolean;
}

export interface McpToolCall {
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly signal: AbortSignal;
}

export interface McpTenantHandler {
  listTools(): readonly BridgeTool[];
  callTool(call: McpToolCall): Promise<BridgeToolResult>;
}

export interface McpServerEndpoint {
  readonly type: "http";
  readonly name: string;
  readonly url: string;
  readonly headers: readonly { readonly name: string; readonly value: string }[];
}

/**
 * Handle-scoped MCP tenant encapsulating routing credentials, handshake state,
 * and open SSE responses for one ACP session.
 */
export interface McpTenant {
  readonly endpoint: McpServerEndpoint;
  readonly hasHandshake: boolean;
  dispose(): void;
}

export interface McpBridgeOptions {
  keepAliveMs: number;
  log?: (message: string) => void;
}

interface TenantEntry {
  readonly key: string;
  readonly secret: string;
  readonly serverName: string;
  readonly handler: McpTenantHandler;
  readonly openResponses: Set<ServerResponse>;
  hasHandshake: boolean;
  disposed: boolean;
}

interface RpcRequest {
  jsonrpc?: string;
  id: string | number;
  method: string;
  params?: unknown;
}

const MCP_PROTOCOL_VERSION = "2025-06-18";

export class McpBridge {
  private server: Server | undefined;
  private starting: Promise<void> | undefined;
  private closed = false;
  private port = 0;
  private readonly tenants = new Map<string, TenantEntry>();

  constructor(private readonly options: McpBridgeOptions) {}

  get url(): string {
    return `http://127.0.0.1:${this.port}/mcp`;
  }

  /** Lazily start the loopback server and mount an authenticated tenant handle. */
  async mountTenant(serverName: string, handler: McpTenantHandler): Promise<McpTenant> {
    await this.start();
    const key = randomBytes(16).toString("hex");
    const secret = randomBytes(24).toString("hex");
    const entry: TenantEntry = {
      key,
      secret,
      serverName,
      handler,
      openResponses: new Set(),
      hasHandshake: false,
      disposed: false,
    };
    this.tenants.set(key, entry);

    const endpoint: McpServerEndpoint = {
      type: "http",
      name: serverName,
      url: `${this.url}/${key}`,
      headers: [{ name: "Authorization", value: `Bearer ${secret}` }],
    };

    return {
      endpoint,
      get hasHandshake(): boolean {
        return !entry.disposed && entry.hasHandshake;
      },
      dispose: (): void => {
        if (entry.disposed) return;
        entry.disposed = true;
        this.tenants.delete(key);
        for (const res of entry.openResponses) res.destroy();
        entry.openResponses.clear();
      },
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.starting !== undefined) {
      await this.starting.catch(() => undefined);
    }
    const server = this.server;
    this.server = undefined;
    for (const entry of this.tenants.values()) {
      entry.disposed = true;
      for (const res of entry.openResponses) res.destroy();
      entry.openResponses.clear();
    }
    this.tenants.clear();
    if (server !== undefined) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  private async start(): Promise<void> {
    if (this.closed) throw new Error("MCP bridge was closed");
    if (this.server !== undefined) return;
    this.starting ??= this.listenOnce().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  private async listenOnce(): Promise<void> {
    const server = createServer((req, res) => {
      void this.handle(req, res).catch((error: unknown) => {
        this.options.log?.(
          `mcp: request failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        if (res.writableEnded || res.destroyed) return;
        if (res.headersSent) {
          res.destroy();
          return;
        }
        res.writeHead(500).end();
      });
    });
    server.keepAliveTimeout = 0;
    server.requestTimeout = 0;
    server.headersTimeout = 0;
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        server.off("error", reject);
        server.on("error", (error: Error) => {
          this.options.log?.(`mcp: server error: ${error.message}`);
        });
        resolve();
      });
    });
    if (this.closed) {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      throw new Error("MCP bridge closed during startup");
    }
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://127.0.0.1");
    } catch {
      res.writeHead(400).end("bad request target");
      return;
    }

    const segments = url.pathname.split("/").filter(Boolean);
    if (segments[0] !== "mcp" || segments.length !== 2) {
      res.writeHead(segments[0] === "mcp" ? 401 : 404).end();
      return;
    }
    const tenantKey = segments[1]!;
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith("Bearer ")
      ? authHeader.slice("Bearer ".length)
      : undefined;
    const tenant = this.tenants.get(tenantKey);
    if (tenant === undefined || tenant.disposed || bearer !== tenant.secret) {
      res.writeHead(401).end();
      return;
    }

    if (req.method === "DELETE") {
      res.writeHead(200).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST, DELETE" }).end();
      return;
    }

    let body: unknown;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      writeJson(res, 400, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      });
      return;
    }

    const messages = Array.isArray(body) ? body : [body];
    const requests = messages.filter(
      (m): m is RpcRequest =>
        isRecord(m) && typeof m.method === "string" && m.id !== undefined && m.id !== null,
    );
    if (requests.length === 0) {
      res.writeHead(202).end();
      return;
    }

    const call = requests.find((r) => r.method === "tools/call");
    if (call !== undefined && requests.length === 1) {
      await this.handleCall(res, call, tenant);
      return;
    }

    const replies = await Promise.all(requests.map((r) => this.answer(r, tenant)));
    writeJson(res, 200, Array.isArray(body) ? replies : replies[0]);
  }

  private async answer(request: RpcRequest, tenant: TenantEntry): Promise<unknown> {
    const reply = (result: unknown): unknown => ({ jsonrpc: "2.0", id: request.id, result });
    switch (request.method) {
      case "initialize": {
        const params = isRecord(request.params) ? request.params : {};
        const version =
          typeof params.protocolVersion === "string"
            ? params.protocolVersion
            : MCP_PROTOCOL_VERSION;
        tenant.hasHandshake = true;
        return reply({
          protocolVersion: version,
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: tenant.serverName, version: "0.1.0" },
          instructions: "Supplemental tools owned by DeepSeek Harness.",
        });
      }
      case "ping":
        return reply({});
      case "tools/list":
        return reply({ tools: [...tenant.handler.listTools()] });
      case "resources/list":
        return reply({ resources: [] });
      case "resources/templates/list":
        return reply({ resourceTemplates: [] });
      case "prompts/list":
        return reply({ prompts: [] });
      case "tools/call":
        return {
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32600, message: "tools/call must be sent alone" },
        };
      default:
        return {
          jsonrpc: "2.0",
          id: request.id,
          error: { code: -32601, message: `Method not found: ${request.method}` },
        };
    }
  }

  private async handleCall(
    res: ServerResponse,
    request: RpcRequest,
    tenant: TenantEntry,
  ): Promise<void> {
    const params = isRecord(request.params) ? request.params : {};
    const meta = isRecord(params._meta) ? params._meta : {};
    const name = typeof params.name === "string" ? params.name : "";
    const args = isRecord(params.arguments) ? params.arguments : {};
    const progressToken = meta.progressToken;

    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
    });
    res.flushHeaders();
    tenant.openResponses.add(res);

    const controller = new AbortController();
    let settled = false;
    const onClose = (): void => {
      tenant.openResponses.delete(res);
      if (!settled) controller.abort(new Error("MCP client disconnected"));
    };
    res.on("close", onClose);

    let ticks = 0;
    const keepAlive = setInterval(() => {
      if (res.writableEnded) return;
      ticks += 1;
      res.write(": keepalive\n\n");
      if (typeof progressToken === "string" || typeof progressToken === "number") {
        writeEvent(res, {
          jsonrpc: "2.0",
          method: "notifications/progress",
          params: {
            progressToken,
            progress: ticks,
            message: "DeepSeek Harness is running the tool",
          },
        });
      }
    }, this.options.keepAliveMs);
    keepAlive.unref?.();

    let result: BridgeToolResult;
    try {
      result = await tenant.handler.callTool({
        name,
        arguments: args,
        signal: controller.signal,
      });
    } catch (error) {
      result = {
        content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
        isError: true,
      };
    } finally {
      settled = true;
      clearInterval(keepAlive);
    }

    if (!res.writableEnded && !res.destroyed) {
      writeEvent(res, { jsonrpc: "2.0", id: request.id, result });
      res.end();
    }
    tenant.openResponses.delete(res);
    res.off("close", onClose);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

function writeJson(res: ServerResponse, status: number, value: unknown): void {
  if (res.writableEnded || res.destroyed) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function writeEvent(res: ServerResponse, value: unknown): void {
  res.write(`event: message\ndata: ${JSON.stringify(value)}\n\n`);
}
