/**
 * Multi-workspace pooled read-only LSP Manager.
 *
 * Manages stdio language server instances keyed by `(serverId, projectRoot)` with:
 * - Lazy startup on first query for a language/workspace.
 * - Automatic idle eviction to avoid lingering background language servers.
 * - Automatic preview-line enrichment for Definition / Reference locations.
 * - Graceful fallback to structural symbol extraction when no LSP server handles
 *   a file or language.
 */

import { readFile, stat } from "node:fs/promises";
import {
  DEFAULT_LSP_IDLE_TIMEOUT_MS,
  DEFAULT_LSP_REQUEST_TIMEOUT_MS,
  DEFAULT_MAX_FILE_BYTES,
  inferLanguageId,
  type BrowserDocumentHighlight,
  type BrowserDocumentSymbol,
  type BrowserHoverResult,
  type BrowserLocation,
  type BrowserWorkspaceSymbol,
  type LspActionRequest,
  type LspActionResponse,
  type LspPosition,
  type LspServerOverrideConfig,
  type LspServerStatusInfo,
} from "../shared.ts";
import { canonicalizeDirectory, resolveFilePath } from "../fs.ts";
import {
  extractFallbackDocumentSymbols,
  searchFallbackWorkspaceSymbols,
} from "../symbols-fallback.ts";
import { StdioLspClient } from "./client.ts";
import {
  buildServerCatalog,
  matchServerForFile,
  resolveProjectRoot,
  type ResolvedLspServer,
} from "./presets.ts";

export interface LspManagerOptions {
  readonly servers?: readonly LspServerOverrideConfig[] | undefined;
  readonly idleTimeoutMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly maxDocumentBytes?: number | undefined;
  readonly envPath?: string | undefined;
}

export class LspManager {
  readonly catalog: readonly ResolvedLspServer[];
  private readonly idleTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly maxDocumentBytes: number;
  private readonly pool = new Map<string, StdioLspClient>();
  private readonly sweepTimer: ReturnType<typeof setInterval>;
  private disposal: Promise<void> | null = null;
  private readonly draining = new Set<Promise<void>>();

  constructor(options: LspManagerOptions = {}) {
    this.catalog = buildServerCatalog(options.servers ?? [], options.envPath);
    this.idleTimeoutMs = Math.max(30_000, options.idleTimeoutMs ?? DEFAULT_LSP_IDLE_TIMEOUT_MS);
    this.requestTimeoutMs = Math.max(
      1_000,
      options.requestTimeoutMs ?? DEFAULT_LSP_REQUEST_TIMEOUT_MS,
    );
    this.maxDocumentBytes = Math.max(1024, options.maxDocumentBytes ?? DEFAULT_MAX_FILE_BYTES);

    this.sweepTimer = setInterval(
      () => {
        void this.evictIdleClients();
      },
      Math.min(60_000, Math.max(10_000, Math.floor(this.idleTimeoutMs / 3))),
    );
    this.sweepTimer.unref?.();
  }

  /** Execute one high-level browser IDE LSP action. */
  async handleAction(request: LspActionRequest, signal?: AbortSignal): Promise<LspActionResponse> {
    const root = await canonicalizeDirectory(request.root);

    switch (request.action) {
      case "status":
        return { action: "status", servers: this.getStatus(root) };

      case "restart":
        await this.restart(root, request.serverId);
        return { action: "restart", ok: true };

      case "hover": {
        const filePath = resolveFilePath(root, request.path);
        const result = await this.queryHover(
          root,
          filePath,
          { line: request.line, character: request.character },
          signal,
        );
        return {
          action: "hover",
          hover: result.hover,
          ...(result.serverId !== undefined ? { serverId: result.serverId } : {}),
        };
      }

      case "definition":
      case "typeDefinition":
      case "implementation":
      case "declaration":
      case "references": {
        const filePath = resolveFilePath(root, request.path);
        const result = await this.queryLocations(
          request.action,
          root,
          filePath,
          { line: request.line, character: request.character },
          signal,
        );
        return {
          action: request.action,
          locations: result.locations,
          ...(result.serverId !== undefined ? { serverId: result.serverId } : {}),
        };
      }

      case "documentHighlight": {
        const filePath = resolveFilePath(root, request.path);
        const result = await this.queryDocumentHighlight(
          root,
          filePath,
          { line: request.line, character: request.character },
          signal,
        );
        return {
          action: "documentHighlight",
          highlights: result.highlights,
          ...(result.serverId !== undefined ? { serverId: result.serverId } : {}),
        };
      }

      case "documentSymbols": {
        const filePath = resolveFilePath(root, request.path);
        const result = await this.queryDocumentSymbols(root, filePath, signal);
        return {
          action: "documentSymbols",
          symbols: result.symbols,
          source: result.source,
          ...(result.serverId !== undefined ? { serverId: result.serverId } : {}),
        };
      }

      case "workspaceSymbols": {
        const result = await this.queryWorkspaceSymbols(root, request.query, signal);
        return {
          action: "workspaceSymbols",
          symbols: result.symbols,
          source: result.source,
        };
      }
    }
  }

  getStatus(workspaceRoot: string): LspServerStatusInfo[] {
    return this.catalog.map((entry) => {
      const client = this.findClientForWorkspace(entry.spec.id, workspaceRoot);
      const state =
        client !== undefined ? client.currentState : entry.available ? "available" : "unavailable";
      return {
        id: entry.spec.id,
        label: entry.spec.label,
        command: entry.command,
        extensions: entry.spec.extensions,
        available: entry.available,
        state,
        ...(client !== undefined ? { workspaceRoot: client.workspaceRoot } : {}),
        openDocuments: client?.openDocumentCount ?? 0,
        ...(client?.errorSummary !== undefined ? { lastError: client.errorSummary } : {}),
        ...(client?.stderrSummary !== undefined ? { stderrTail: client.stderrSummary } : {}),
      };
    });
  }

  async queryHover(
    workspaceRoot: string,
    filePath: string,
    position: LspPosition,
    signal?: AbortSignal,
  ): Promise<{ readonly hover: BrowserHoverResult | null; readonly serverId?: string }> {
    const matched = matchServerForFile(this.catalog, filePath);
    if (matched === undefined || !matched.server.available) {
      return { hover: null };
    }
    const client = this.acquireClient(matched.server, workspaceRoot, filePath);
    try {
      const hover = await client.hover(filePath, matched.languageId, position, signal);
      return { hover, serverId: matched.server.spec.id };
    } catch {
      return { hover: null, serverId: matched.server.spec.id };
    }
  }

  async queryLocations(
    kind: "definition" | "typeDefinition" | "implementation" | "declaration" | "references",
    workspaceRoot: string,
    filePath: string,
    position: LspPosition,
    signal?: AbortSignal,
  ): Promise<{ readonly locations: readonly BrowserLocation[]; readonly serverId?: string }> {
    const matched = matchServerForFile(this.catalog, filePath);
    if (matched === undefined || !matched.server.available) {
      return { locations: [] };
    }
    const client = this.acquireClient(matched.server, workspaceRoot, filePath);
    try {
      const raw = await client.locations(
        kind,
        filePath,
        matched.languageId,
        position,
        workspaceRoot,
        signal,
      );
      const enriched = await this.enrichLocationPreviews(raw);
      return { locations: enriched, serverId: matched.server.spec.id };
    } catch {
      return { locations: [], serverId: matched.server.spec.id };
    }
  }

  async queryDocumentHighlight(
    workspaceRoot: string,
    filePath: string,
    position: LspPosition,
    signal?: AbortSignal,
  ): Promise<{
    readonly highlights: readonly BrowserDocumentHighlight[];
    readonly serverId?: string;
  }> {
    const matched = matchServerForFile(this.catalog, filePath);
    if (matched === undefined || !matched.server.available) {
      return { highlights: [] };
    }
    const client = this.acquireClient(matched.server, workspaceRoot, filePath);
    try {
      const highlights = await client.documentHighlight(
        filePath,
        matched.languageId,
        position,
        signal,
      );
      return { highlights, serverId: matched.server.spec.id };
    } catch {
      return { highlights: [], serverId: matched.server.spec.id };
    }
  }

  async queryDocumentSymbols(
    workspaceRoot: string,
    filePath: string,
    signal?: AbortSignal,
  ): Promise<{
    readonly symbols: readonly BrowserDocumentSymbol[];
    readonly source: "lsp" | "fallback";
    readonly serverId?: string;
  }> {
    const matched = matchServerForFile(this.catalog, filePath);
    if (matched !== undefined && matched.server.available) {
      const client = this.acquireClient(matched.server, workspaceRoot, filePath);
      try {
        const lspSymbols = await client.documentSymbols(filePath, matched.languageId, signal);
        if (lspSymbols !== null) {
          return { symbols: lspSymbols, source: "lsp", serverId: matched.server.spec.id };
        }
      } catch {
        // Fall through to structural symbol extractor.
      }
    }

    try {
      const text = await readFile(filePath, "utf8");
      const languageId = matched?.languageId ?? inferLanguageId(filePath);
      return {
        symbols: extractFallbackDocumentSymbols(text, languageId),
        source: "fallback",
      };
    } catch {
      return { symbols: [], source: "fallback" };
    }
  }

  async queryWorkspaceSymbols(
    workspaceRoot: string,
    query: string,
    signal?: AbortSignal,
  ): Promise<{
    readonly symbols: readonly BrowserWorkspaceSymbol[];
    readonly source: "lsp" | "fallback";
  }> {
    // Query all currently active clients scoped to this workspace.
    const activeClients = this.clientsForWorkspace(workspaceRoot).filter(
      (c) => c.currentState === "ready",
    );
    if (activeClients.length > 0) {
      const batches = await Promise.all(
        activeClients.map(async (client) => {
          try {
            return await client.workspaceSymbols(query, workspaceRoot, signal);
          } catch {
            return [] as BrowserWorkspaceSymbol[];
          }
        }),
      );
      const merged = batches.flat();
      if (merged.length > 0) {
        return { symbols: merged.slice(0, 200), source: "lsp" };
      }
    }

    const fallback = await searchFallbackWorkspaceSymbols(workspaceRoot, query, 150, signal);
    return { symbols: fallback, source: "fallback" };
  }

  async restart(workspaceRoot: string, serverId?: string): Promise<void> {
    const targets: Array<[string, StdioLspClient]> = [];
    for (const [key, client] of this.pool) {
      const matchesRoot =
        client.workspaceRoot === workspaceRoot ||
        client.workspaceRoot.startsWith(`${workspaceRoot}/`);
      if (!matchesRoot) continue;
      if (serverId !== undefined && client.server.spec.id !== serverId) continue;
      targets.push([key, client]);
    }
    await this.retire(targets);
  }

  dispose(): Promise<void> {
    if (this.disposal) return this.disposal;
    clearInterval(this.sweepTimer);
    this.disposal = Promise.all([...this.draining, this.retire([...this.pool])]).then(
      () => undefined,
    );
    return this.disposal;
  }

  private async retire(targets: Array<[string, StdioLspClient]>): Promise<void> {
    // Remove every target before yielding so a later restart cannot evict a replacement.
    for (const [key] of targets) this.pool.delete(key);
    const pending = Promise.all(targets.map(([, client]) => client.dispose())).then(
      () => undefined,
    );
    this.draining.add(pending);
    try {
      await pending;
    } finally {
      this.draining.delete(pending);
    }
  }

  /** Acquire or lazily create a pooled stdio client for `(serverId, resolvedProjectRoot)`. */
  acquireClient(
    server: ResolvedLspServer,
    workspaceRoot: string,
    filePath: string,
  ): StdioLspClient {
    if (this.disposal) throw new Error("LSP manager has been disposed");
    const projectRoot = resolveProjectRoot(workspaceRoot, filePath, server.spec.rootMarkers);
    const key = `${server.spec.id}::${projectRoot}`;
    let client = this.pool.get(key);
    if (client === undefined) {
      client = new StdioLspClient(server, projectRoot, {
        requestTimeoutMs: this.requestTimeoutMs,
        maxDocumentBytes: this.maxDocumentBytes,
      });
      this.pool.set(key, client);
    }
    client.touch();
    return client;
  }

  private findClientForWorkspace(
    serverId: string,
    workspaceRoot: string,
  ): StdioLspClient | undefined {
    const exact = this.pool.get(`${serverId}::${workspaceRoot}`);
    if (exact !== undefined) return exact;
    for (const client of this.pool.values()) {
      if (client.server.spec.id !== serverId) continue;
      if (client.workspaceRoot.startsWith(`${workspaceRoot}/`)) return client;
    }
    return undefined;
  }

  private clientsForWorkspace(workspaceRoot: string): StdioLspClient[] {
    const out: StdioLspClient[] = [];
    for (const client of this.pool.values()) {
      if (
        client.workspaceRoot === workspaceRoot ||
        client.workspaceRoot.startsWith(`${workspaceRoot}/`)
      ) {
        out.push(client);
      }
    }
    return out;
  }

  private async enrichLocationPreviews(
    locations: readonly BrowserLocation[],
  ): Promise<BrowserLocation[]> {
    const capped = locations.slice(0, 200);
    const fileLinesCache = new Map<string, Promise<readonly string[] | null>>();

    const loadLines = (filePath: string): Promise<readonly string[] | null> => {
      let cached = fileLinesCache.get(filePath);
      if (cached !== undefined) return cached;
      cached = (async () => {
        try {
          const info = await stat(filePath);
          if (!info.isFile() || info.size > this.maxDocumentBytes) return null;
          const content = await readFile(filePath, "utf8");
          return content.split(/\r?\n/);
        } catch {
          return null;
        }
      })();
      fileLinesCache.set(filePath, cached);
      return cached;
    };

    return Promise.all(
      capped.map(async (loc) => {
        const line = loc.range.start.line;
        if (line < 0) return loc;
        const lines = await loadLines(loc.path);
        const raw = lines?.[line];
        const preview = raw === undefined ? undefined : raw.trim().slice(0, 220);
        return preview === undefined ? loc : { ...loc, preview };
      }),
    );
  }

  private async evictIdleClients(): Promise<void> {
    const now = Date.now();
    const stale: Array<[string, StdioLspClient]> = [];
    for (const [key, client] of this.pool) {
      if (now - client.lastUsedAt >= this.idleTimeoutMs) {
        stale.push([key, client]);
      }
    }
    if (stale.length) await this.retire(stale);
  }
}
