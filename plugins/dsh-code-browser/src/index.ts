/**
 * Host half of `dsh-code-browser`:
 * - Registers authenticated read-only HTTP routes on `ctx.connection.fetch`:
 *   - `GET  /api/code-browser.tree`         (directory children listing)
 *   - `GET  /api/code-browser.file`         (bounded UTF-8 / image / binary metadata read)
 *   - `GET  /api/code-browser.raw`          (raw image bytes for inline preview)
 *   - `GET  /api/code-browser.search-files` (fuzzy workspace file search)
 *   - `GET  /api/code-browser.search-text`  (ripgrep full-text search)
 *   - `POST /api/code-browser.lsp`          (read-only LSP queries + status + restart)
 * - Runs a pooled read-only stdio `LspManager` across workspaces.
 * - Optionally bridges detected language servers into DSH's native `ctx.lsp`
 *   service (`registerWithDshLsp: true` by default) so Agent sessions can use them too.
 */

import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import type {} from "@deepseek-ai/dsh-settings";
import Schema from "@deepseek-ai/schemastery";
import {
  CodeBrowserFsError,
  listBrowserDirectory,
  readBrowserFile,
  readBrowserRawFile,
  searchWorkspaceFiles,
  searchWorkspaceText,
} from "./fs.ts";
import { registerServersWithDshLsp, type DshLspServiceLike } from "./lsp/dsh-bridge.ts";
import { LspManager } from "./lsp/manager.ts";
import {
  CODE_BROWSER_FILE_PATH,
  CODE_BROWSER_LSP_PATH,
  CODE_BROWSER_PLUGIN_NAME,
  CODE_BROWSER_RAW_PATH,
  CODE_BROWSER_RAW_ROUTE,
  CODE_BROWSER_SEARCH_FILES_PATH,
  CODE_BROWSER_SEARCH_TEXT_PATH,
  CODE_BROWSER_TREE_PATH,
  DEFAULT_LSP_IDLE_TIMEOUT_MS,
  DEFAULT_LSP_REQUEST_TIMEOUT_MS,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_SEARCH_RESULTS,
  DEFAULT_MAX_TREE_ENTRIES,
  type CodeBrowserConfig,
  type CodeBrowserErrorBody,
  type LspActionRequest,
} from "./shared.ts";

export * from "./shared.ts";
export * from "./fs.ts";
export * from "./symbols-fallback.ts";
export * from "./lsp/jsonrpc.ts";
export * from "./lsp/presets.ts";
export * from "./lsp/client.ts";
export * from "./lsp/ts-hover.ts";
export * from "./lsp/manager.ts";
export * from "./lsp/dsh-bridge.ts";

export const name = CODE_BROWSER_PLUGIN_NAME;

export type Config = CodeBrowserConfig;

const ServerOverrideSchema = Schema.object({
  id: Schema.string().required(),
  label: Schema.string(),
  command: Schema.string().required(),
  args: Schema.array(Schema.string()),
  extensions: Schema.array(Schema.string()).required(),
  languageIds: Schema.dict(Schema.string()),
  rootMarkers: Schema.array(Schema.string()),
  initializationOptions: Schema.any(),
  enabled: Schema.boolean().default(true),
});

export const Config = Schema.object({
  maxTreeEntries: Schema.natural()
    .min(50)
    .default(DEFAULT_MAX_TREE_ENTRIES)
    .description("Maximum entries returned per directory level."),
  maxFileBytes: Schema.natural()
    .min(4096)
    .default(DEFAULT_MAX_FILE_BYTES)
    .description("Maximum file size in bytes opened as UTF-8 text."),
  maxSearchResults: Schema.natural()
    .min(10)
    .default(DEFAULT_MAX_SEARCH_RESULTS)
    .description("Maximum matches returned by file or text search."),
  lspIdleTimeoutMs: Schema.natural()
    .min(30_000)
    .default(DEFAULT_LSP_IDLE_TIMEOUT_MS)
    .description("Idle eviction timeout (ms) for pooled stdio language servers."),
  lspRequestTimeoutMs: Schema.natural()
    .min(1_000)
    .default(DEFAULT_LSP_REQUEST_TIMEOUT_MS)
    .description("Per-request timeout (ms) for LSP JSON-RPC calls."),
  registerWithDshLsp: Schema.boolean()
    .default(true)
    .description("Bridge detected stdio language servers into DSH native ctx.lsp for Agent use."),
  servers: Schema.array(ServerOverrideSchema)
    .default([])
    .description("Optional custom or overridden stdio language server entries."),
});

const NO_STORE_HEADERS = { "cache-control": "no-store" } as const;

function jsonError(error: unknown): Response {
  if (error instanceof CodeBrowserFsError) {
    return Response.json(
      { code: error.code, message: error.message } satisfies CodeBrowserErrorBody,
      { status: error.status, headers: NO_STORE_HEADERS },
    );
  }
  const message = error instanceof Error ? error.message : String(error);
  return Response.json({ code: "internal", message } satisfies CodeBrowserErrorBody, {
    status: 500,
    headers: NO_STORE_HEADERS,
  });
}

function requireParam(url: URL, key: string): string {
  const value = url.searchParams.get(key);
  if (value === null || value.trim() === "") {
    throw new CodeBrowserFsError("invalid-path", 400, `Query parameter "${key}" is required`);
  }
  return value;
}

export async function handleTreeRequest(
  config: CodeBrowserConfig,
  request: Request,
): Promise<Response> {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    const root = requireParam(url, "root");
    const path = url.searchParams.get("path") ?? undefined;
    const showHidden = url.searchParams.get("showHidden") !== "false";
    const listing = await listBrowserDirectory({
      root,
      path: path === "" ? undefined : path,
      showHidden,
      maxEntries: config.maxTreeEntries,
      signal: request.signal,
    });
    request.signal.throwIfAborted();
    return Response.json(listing, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return jsonError(error);
  }
}

export async function handleFileRequest(
  config: CodeBrowserConfig,
  request: Request,
): Promise<Response> {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    const root = requireParam(url, "root");
    const path = requireParam(url, "path");
    const doc = await readBrowserFile({
      root,
      path,
      maxBytes: config.maxFileBytes,
      rawRoutePrefix: CODE_BROWSER_RAW_ROUTE,
      signal: request.signal,
    });
    request.signal.throwIfAborted();
    return Response.json(doc, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return jsonError(error);
  }
}

export async function handleRawRequest(
  config: CodeBrowserConfig,
  request: Request,
): Promise<Response> {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    const path = requireParam(url, "path");
    const raw = await readBrowserRawFile(path, config.maxFileBytes * 4, request.signal);
    request.signal.throwIfAborted();
    const body = new ArrayBuffer(raw.bytes.byteLength);
    new Uint8Array(body).set(raw.bytes);
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": raw.mediaType,
        "content-length": String(raw.size),
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        ...(raw.mediaType === "image/svg+xml"
          ? { "content-security-policy": "sandbox; default-src 'none'; style-src 'unsafe-inline'" }
          : {}),
      },
    });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return jsonError(error);
  }
}

export async function handleSearchFilesRequest(
  config: CodeBrowserConfig,
  request: Request,
): Promise<Response> {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    const root = requireParam(url, "root");
    const query = url.searchParams.get("query") ?? "";
    const includeHidden = url.searchParams.get("includeHidden") === "true";
    const result = await searchWorkspaceFiles({
      root,
      query,
      includeHidden,
      limit: config.maxSearchResults,
      signal: request.signal,
    });
    request.signal.throwIfAborted();
    return Response.json(result, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return jsonError(error);
  }
}

export async function handleSearchTextRequest(
  config: CodeBrowserConfig,
  request: Request,
): Promise<Response> {
  try {
    const url = new URL(request.url, "http://127.0.0.1");
    const root = requireParam(url, "root");
    const query = url.searchParams.get("query") ?? "";
    const caseSensitive = url.searchParams.get("caseSensitive") === "true";
    const regex = url.searchParams.get("regex") === "true";
    const result = await searchWorkspaceText({
      root,
      query,
      caseSensitive,
      regex,
      limit: config.maxSearchResults,
      signal: request.signal,
    });
    request.signal.throwIfAborted();
    return Response.json(result, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return jsonError(error);
  }
}

export async function handleLspRequest(manager: LspManager, request: Request): Promise<Response> {
  try {
    const payload = (await request.json()) as LspActionRequest;
    if (
      typeof payload !== "object" ||
      payload === null ||
      typeof payload.action !== "string" ||
      typeof payload.root !== "string"
    ) {
      throw new CodeBrowserFsError("invalid-path", 400, "Invalid LSP action payload");
    }
    const result = await manager.handleAction(payload, request.signal);
    return Response.json(result, { headers: NO_STORE_HEADERS });
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    return jsonError(error);
  }
}

export function apply(ctx: Context, config: Config): void {
  const manager = new LspManager({
    servers: config.servers,
    idleTimeoutMs: config.lspIdleTimeoutMs,
    requestTimeoutMs: config.lspRequestTimeoutMs,
    maxDocumentBytes: config.maxFileBytes,
  });

  ctx.effect(
    () => () => {
      void manager.dispose();
    },
    "dsh-code-browser: lsp manager lifetime",
  );

  ctx.inject(["settings"], (child) => {
    child.effect(
      () => child.settings.configure({ auto: false }, ctx.fiber),
      "dsh-code-browser: settings auto=false",
    );
  });

  if (config.registerWithDshLsp) {
    ctx.inject(["lsp" as never], (child) => {
      const lspService = child.get("lsp" as never) as DshLspServiceLike | undefined;
      if (lspService === undefined || typeof lspService.registerProvider !== "function") return;
      child.effect(() => {
        const handle = registerServersWithDshLsp(lspService, manager);
        return handle.dispose;
      }, "dsh-code-browser: bridge detected LSP servers to ctx.lsp");
    });
  }

  ctx.inject(["connection"], (child) => {
    child.effect(
      () =>
        child.connection.fetch.register({
          path: CODE_BROWSER_TREE_PATH,
          methods: ["GET"],
          requestBody: "buffered",
          fetch: (request) => handleTreeRequest(config, request),
        }),
      "dsh-code-browser: /api/code-browser.tree",
    );
    child.effect(
      () =>
        child.connection.fetch.register({
          path: CODE_BROWSER_FILE_PATH,
          methods: ["GET"],
          requestBody: "buffered",
          fetch: (request) => handleFileRequest(config, request),
        }),
      "dsh-code-browser: /api/code-browser.file",
    );
    child.effect(
      () =>
        child.connection.fetch.register({
          path: CODE_BROWSER_RAW_PATH,
          methods: ["GET"],
          requestBody: "buffered",
          fetch: (request) => handleRawRequest(config, request),
        }),
      "dsh-code-browser: /api/code-browser.raw",
    );
    child.effect(
      () =>
        child.connection.fetch.register({
          path: CODE_BROWSER_SEARCH_FILES_PATH,
          methods: ["GET"],
          requestBody: "buffered",
          fetch: (request) => handleSearchFilesRequest(config, request),
        }),
      "dsh-code-browser: /api/code-browser.search-files",
    );
    child.effect(
      () =>
        child.connection.fetch.register({
          path: CODE_BROWSER_SEARCH_TEXT_PATH,
          methods: ["GET"],
          requestBody: "buffered",
          fetch: (request) => handleSearchTextRequest(config, request),
        }),
      "dsh-code-browser: /api/code-browser.search-text",
    );
    child.effect(
      () =>
        child.connection.fetch.register({
          path: CODE_BROWSER_LSP_PATH,
          methods: ["POST"],
          requestBody: "buffered",
          fetch: (request) => handleLspRequest(manager, request),
        }),
      "dsh-code-browser: /api/code-browser.lsp",
    );
  });
}
