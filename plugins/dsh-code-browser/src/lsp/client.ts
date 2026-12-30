/**
 * Single read-only stdio Language Server process instance.
 *
 * Responsibilities:
 * - Lazy spawn + LSP `initialize` / `initialized` handshake.
 * - Read-only document synchronization (`textDocument/didOpen` cached by URI +
 *   file `mtimeMs` + size; re-opens cleanly when modified on disk).
 * - Normalized read-only semantic queries: hover, definition, typeDefinition,
 *   implementation, declaration, references, documentHighlight, documentSymbol,
 *   and workspace/symbol.
 * - Graceful `shutdown` + `exit` teardown with SIGTERM -> SIGKILL fallback.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { stat } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readBoundedFile } from "../../../_shared/fs.ts";
import {
  basenameOfPath,
  DEFAULT_MAX_FILE_BYTES,
  toRelativePath,
  type BrowserDocumentHighlight,
  type BrowserDocumentSymbol,
  type BrowserHoverResult,
  type BrowserLocation,
  type BrowserWorkspaceSymbol,
  type DocumentHighlightKind,
  type LspPosition,
  type LspRange,
  type LspServerState,
  type SymbolKindNumber,
} from "../shared.ts";
import { JsonRpcConnection } from "./jsonrpc.ts";
import type { ResolvedLspServer } from "./presets.ts";
import { sanitizeTypeOnlyImportHover } from "./ts-hover.ts";

const MAX_IDLE_DOCUMENTS = 32;

interface SyncedDocument {
  readonly uri: string;
  readonly version: number;
  readonly mtimeMs: number;
  readonly size: number;
  readonly languageId: string;
  readonly text: string;
}

interface RawLspLocation {
  readonly uri?: string;
  readonly range?: LspRange;
  readonly targetUri?: string;
  readonly targetRange?: LspRange;
  readonly targetSelectionRange?: LspRange;
}

interface RawDocumentSymbol {
  readonly name: string;
  readonly detail?: string;
  readonly kind: number;
  readonly range: LspRange;
  readonly selectionRange?: LspRange;
  readonly children?: readonly RawDocumentSymbol[];
}

interface RawSymbolInformation {
  readonly name: string;
  readonly kind: number;
  readonly containerName?: string;
  readonly location?: {
    readonly uri: string;
    readonly range: LspRange;
  };
}

interface RawHover {
  readonly contents: unknown;
  readonly range?: LspRange;
}

interface RawDocumentHighlight {
  readonly range: LspRange;
  readonly kind?: number;
}

const MAX_STDERR_CHARS = 4096;

function clampSymbolKind(kind: number): SymbolKindNumber {
  if (Number.isInteger(kind) && kind >= 1 && kind <= 26) {
    return kind as SymbolKindNumber;
  }
  return 13;
}

function isValidPosition(pos: unknown): pos is LspPosition {
  return (
    typeof pos === "object" &&
    pos !== null &&
    typeof (pos as LspPosition).line === "number" &&
    typeof (pos as LspPosition).character === "number"
  );
}

function isValidRange(range: unknown): range is LspRange {
  return (
    typeof range === "object" &&
    range !== null &&
    isValidPosition((range as LspRange).start) &&
    isValidPosition((range as LspRange).end)
  );
}

export function uriToFilePath(uri: string): string | null {
  if (!uri.startsWith("file://")) return null;
  try {
    return fileURLToPath(uri);
  } catch {
    return null;
  }
}

export function filePathToUri(filePath: string): string {
  return pathToFileURL(filePath).href;
}

/** Normalize LSP `Hover.contents` (MarkupContent | MarkedString | MarkedString[]) into Markdown. */
export function normalizeHoverContents(contents: unknown): string {
  if (typeof contents === "string") return contents.trim();
  if (Array.isArray(contents)) {
    return contents
      .map((item) => normalizeHoverContents(item))
      .filter((part) => part.length > 0)
      .join("\n\n---\n\n");
  }
  if (typeof contents === "object" && contents !== null) {
    const obj = contents as { kind?: unknown; value?: unknown; language?: unknown };
    if (typeof obj.value === "string") {
      if (typeof obj.language === "string" && obj.language.length > 0) {
        return `\`\`\`${obj.language}\n${obj.value}\n\`\`\``;
      }
      return obj.value.trim();
    }
  }
  return "";
}

function normalizeLocations(raw: unknown, workspaceRoot: string): BrowserLocation[] {
  if (raw === null || raw === undefined) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const out: BrowserLocation[] = [];
  const seen = new Set<string>();

  for (const item of list as RawLspLocation[]) {
    if (typeof item !== "object" || item === null) continue;
    const uri = typeof item.targetUri === "string" ? item.targetUri : item.uri;
    const range = isValidRange(item.targetSelectionRange)
      ? item.targetSelectionRange
      : isValidRange(item.targetRange)
        ? item.targetRange
        : isValidRange(item.range)
          ? item.range
          : undefined;
    if (typeof uri !== "string" || range === undefined) continue;
    const filePath = uriToFilePath(uri);
    if (filePath === null) continue;
    const key = `${filePath}:${range.start.line}:${range.start.character}:${range.end.line}:${range.end.character}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const rel = toRelativePath(workspaceRoot, filePath);
    out.push({
      path: filePath,
      relativePath: rel.relativePath,
      external: rel.external,
      range,
    });
  }

  return out;
}

function normalizeDocumentSymbols(raw: unknown): BrowserDocumentSymbol[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const first = raw[0] as Record<string, unknown>;

  // Hierarchical `DocumentSymbol[]`
  if (typeof first === "object" && first !== null && "range" in first) {
    const convert = (items: readonly RawDocumentSymbol[]): BrowserDocumentSymbol[] => {
      const out: BrowserDocumentSymbol[] = [];
      for (const item of items) {
        if (typeof item?.name !== "string" || !isValidRange(item.range)) continue;
        const selectionRange = isValidRange(item.selectionRange) ? item.selectionRange : item.range;
        out.push({
          name: item.name,
          ...(typeof item.detail === "string" && item.detail.length > 0
            ? { detail: item.detail }
            : {}),
          kind: clampSymbolKind(item.kind),
          range: item.range,
          selectionRange,
          children: Array.isArray(item.children) ? convert(item.children) : [],
        });
      }
      return out;
    };
    return convert(raw as RawDocumentSymbol[]);
  }

  // Flat `SymbolInformation[]`
  const out: BrowserDocumentSymbol[] = [];
  for (const item of raw as RawSymbolInformation[]) {
    if (typeof item?.name !== "string" || !isValidRange(item.location?.range)) continue;
    out.push({
      name: item.name,
      ...(typeof item.containerName === "string" && item.containerName.length > 0
        ? { detail: item.containerName }
        : {}),
      kind: clampSymbolKind(item.kind),
      range: item.location.range,
      selectionRange: item.location.range,
      children: [],
    });
  }
  return out;
}

function normalizeWorkspaceSymbols(raw: unknown, workspaceRoot: string): BrowserWorkspaceSymbol[] {
  if (!Array.isArray(raw)) return [];
  const out: BrowserWorkspaceSymbol[] = [];
  for (const item of raw as RawSymbolInformation[]) {
    if (typeof item?.name !== "string" || typeof item.location?.uri !== "string") continue;
    const filePath = uriToFilePath(item.location.uri);
    if (filePath === null) continue;
    const range: LspRange = isValidRange(item.location.range)
      ? item.location.range
      : { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
    const rel = toRelativePath(workspaceRoot, filePath);
    out.push({
      name: item.name,
      ...(typeof item.containerName === "string" && item.containerName.length > 0
        ? { containerName: item.containerName }
        : {}),
      kind: clampSymbolKind(item.kind),
      path: filePath,
      relativePath: rel.relativePath,
      external: rel.external,
      range,
    });
  }
  return out;
}

function mapHighlightKind(kind: number | undefined): DocumentHighlightKind {
  if (kind === 2) return "read";
  if (kind === 3) return "write";
  return "text";
}

export interface LspClientCapabilitiesSummary {
  readonly hover: boolean;
  readonly definition: boolean;
  readonly typeDefinition: boolean;
  readonly implementation: boolean;
  readonly declaration: boolean;
  readonly references: boolean;
  readonly documentHighlight: boolean;
  readonly documentSymbol: boolean;
  readonly workspaceSymbol: boolean;
}

export class StdioLspClient {
  readonly server: ResolvedLspServer;
  readonly workspaceRoot: string;
  private readonly requestTimeoutMs: number;
  private readonly maxDocumentBytes: number;
  private child: ChildProcess | null = null;
  private rpc: JsonRpcConnection | null = null;
  private initPromise: Promise<void> | null = null;
  private state: LspServerState = "available";
  private lastError: string | undefined;
  private stderrTail = "";
  private lastActivityMs = Date.now();
  private disposed = false;
  private disposal: Promise<void> | null = null;
  private readonly syncQueue = new Map<string, Promise<string>>();
  private readonly syncedDocs = new Map<string, SyncedDocument>();
  private readonly documentUsers = new Map<string, number>();
  private capabilities: LspClientCapabilitiesSummary = {
    hover: true,
    definition: true,
    typeDefinition: true,
    implementation: true,
    declaration: true,
    references: true,
    documentHighlight: true,
    documentSymbol: true,
    workspaceSymbol: true,
  };

  constructor(
    server: ResolvedLspServer,
    workspaceRoot: string,
    options?: { readonly requestTimeoutMs?: number; readonly maxDocumentBytes?: number },
  ) {
    this.server = server;
    this.workspaceRoot = workspaceRoot;
    this.requestTimeoutMs = options?.requestTimeoutMs ?? 15_000;
    this.maxDocumentBytes = options?.maxDocumentBytes ?? DEFAULT_MAX_FILE_BYTES;
  }

  get currentState(): LspServerState {
    return this.state;
  }

  get errorSummary(): string | undefined {
    return this.lastError;
  }

  get stderrSummary(): string | undefined {
    return this.stderrTail.length > 0 ? this.stderrTail : undefined;
  }

  get openDocumentCount(): number {
    return this.syncedDocs.size;
  }

  get lastUsedAt(): number {
    return this.lastActivityMs;
  }

  touch(): void {
    this.lastActivityMs = Date.now();
  }

  async ensureStarted(signal?: AbortSignal): Promise<void> {
    this.touch();
    signal?.throwIfAborted();
    this.checkActive();
    if (this.state === "ready" && this.rpc !== null && !this.rpc.isClosed) return;

    // The client owns initialization. Each caller can abandon only its own wait.
    const startup = (this.initPromise ??= this.startInternal().finally(() => {
      this.initPromise = null;
    }));
    if (!signal) return startup;
    return new Promise<void>((resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      startup.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }

  private checkActive(): void {
    if (this.disposed) throw new Error(`LSP client "${this.server.spec.id}" has been disposed`);
  }

  private requireConnection(expected = this.rpc): JsonRpcConnection {
    this.checkActive();
    if (!expected || expected !== this.rpc || expected.isClosed) {
      throw new Error("LSP connection closed or replaced");
    }
    return expected;
  }

  private async startInternal(): Promise<void> {
    if (!this.server.available || this.server.binaryPath === null) {
      this.state = "unavailable";
      throw new Error(`LSP binary "${this.server.command}" is not available on PATH`);
    }

    await this.cleanupProcess();
    this.checkActive();
    this.state = "starting";
    this.lastError = undefined;
    this.stderrTail = "";

    const rootUri = filePathToUri(this.workspaceRoot);
    const child = spawn(this.server.binaryPath, [...this.server.args], {
      cwd: this.workspaceRoot,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env },
    });

    if (child.stdin === null || child.stdout === null) {
      child.kill("SIGTERM");
      this.state = "error";
      this.lastError = "Failed to attach stdio pipes to language server";
      throw new Error(this.lastError);
    }

    this.child = child;
    child.stderr?.on("data", (chunk: Buffer) => {
      if (this.child !== child) return;
      this.stderrTail = (this.stderrTail + chunk.toString("utf8")).slice(-MAX_STDERR_CHARS);
    });

    const rpc = new JsonRpcConnection({
      input: child.stdout,
      output: child.stdin,
      onServerRequest: (method, params) => {
        if (method === "workspace/configuration") {
          const items = (params as { items?: unknown[] } | undefined)?.items;
          return Array.isArray(items) ? items.map(() => ({})) : [{}];
        }
        if (method === "workspace/workspaceFolders") {
          return [{ uri: rootUri, name: basenameOfPath(this.workspaceRoot) }];
        }
        return null;
      },
      onClose: (err) => {
        if (this.child !== child || this.disposed) return;
        this.syncedDocs.clear();
        this.lastError = err.message;
        this.state = "error";
      },
    });
    this.rpc = rpc;

    child.stderr?.on("error", (err) => rpc.close(err));
    child.on("error", (err) => rpc.close(err));
    child.on("exit", (code, sig) => {
      rpc.close(
        new Error(`LSP server "${this.server.spec.id}" exited (code=${code}, signal=${sig})`),
      );
    });

    try {
      const initResult = await rpc.sendRequest<{ readonly capabilities?: Record<string, unknown> }>(
        "initialize",
        {
          processId: process.pid,
          clientInfo: { name: "dsh-code-browser", version: "0.1.0" },
          rootPath: this.workspaceRoot,
          rootUri,
          workspaceFolders: [{ uri: rootUri, name: basenameOfPath(this.workspaceRoot) }],
          ...(this.server.spec.initializationOptions !== undefined
            ? { initializationOptions: this.server.spec.initializationOptions }
            : {}),
          capabilities: {
            general: {
              positionEncodings: ["utf-16"],
            },
            workspace: {
              workspaceFolders: true,
              configuration: true,
              symbol: {
                dynamicRegistration: false,
                symbolKind: { valueSet: Array.from({ length: 26 }, (_, i) => i + 1) },
              },
            },
            textDocument: {
              synchronization: {
                dynamicRegistration: false,
                willSave: false,
                didSave: false,
              },
              hover: {
                dynamicRegistration: false,
                contentFormat: ["markdown", "plaintext"],
              },
              definition: { dynamicRegistration: false, linkSupport: true },
              typeDefinition: { dynamicRegistration: false, linkSupport: true },
              implementation: { dynamicRegistration: false, linkSupport: true },
              declaration: { dynamicRegistration: false, linkSupport: true },
              references: { dynamicRegistration: false },
              documentHighlight: { dynamicRegistration: false },
              documentSymbol: {
                dynamicRegistration: false,
                hierarchicalDocumentSymbolSupport: true,
                symbolKind: { valueSet: Array.from({ length: 26 }, (_, i) => i + 1) },
              },
            },
            window: {
              workDoneProgress: false,
            },
          },
        },
        Math.max(this.requestTimeoutMs, 20_000),
      );

      const caps = initResult?.capabilities ?? {};
      this.capabilities = {
        hover: Boolean(caps.hoverProvider),
        definition: Boolean(caps.definitionProvider),
        typeDefinition: Boolean(caps.typeDefinitionProvider),
        implementation: Boolean(caps.implementationProvider),
        declaration: Boolean(caps.declarationProvider),
        references: Boolean(caps.referencesProvider),
        documentHighlight: Boolean(caps.documentHighlightProvider),
        documentSymbol: Boolean(caps.documentSymbolProvider),
        workspaceSymbol: Boolean(caps.workspaceSymbolProvider),
      };

      this.requireConnection(rpc).sendNotification("initialized", {});
      this.requireConnection(rpc);
      this.state = "ready";
      this.lastError = undefined;
    } catch (err) {
      if (this.child !== child) throw err;
      this.lastError = err instanceof Error ? err.message : String(err);
      this.state = "error";
      await this.cleanupProcess();
      throw err;
    }
  }

  /** Synchronize a read-only file snapshot into the language server via `didOpen`. */
  async syncDocument(filePath: string, languageId: string, signal?: AbortSignal): Promise<string> {
    return this.withDocument(filePath, languageId, signal, (uri) => uri);
  }

  private async withDocument<T>(
    filePath: string,
    languageId: string,
    signal: AbortSignal | undefined,
    use: (uri: string) => T | Promise<T>,
  ): Promise<T> {
    await this.ensureStarted(signal);
    const rpc = this.requireConnection();
    const uri = filePathToUri(filePath);
    this.documentUsers.set(uri, (this.documentUsers.get(uri) ?? 0) + 1);
    try {
      await this.queueSync(rpc, uri, filePath, languageId, signal);
      this.requireConnection(rpc);
      return await use(uri);
    } finally {
      const users = this.documentUsers.get(uri)! - 1;
      if (users) this.documentUsers.set(uri, users);
      else this.documentUsers.delete(uri);
      // Keep requests in flight alive even when a burst temporarily exceeds the limit.
      if (this.syncedDocs.size > MAX_IDLE_DOCUMENTS) {
        for (const oldest of this.syncedDocs.keys()) {
          if (this.documentUsers.has(oldest)) continue;
          this.syncedDocs.delete(oldest);
          this.rpc?.sendNotification("textDocument/didClose", { textDocument: { uri: oldest } });
          if (this.syncedDocs.size <= MAX_IDLE_DOCUMENTS) break;
        }
      }
    }
  }

  private async queueSync(
    rpc: JsonRpcConnection,
    uri: string,
    filePath: string,
    languageId: string,
    signal?: AbortSignal,
  ) {
    const previous = this.syncQueue.get(uri);
    const sync = async () => {
      this.requireConnection(rpc);
      signal?.throwIfAborted();
      return this.syncSnapshot(rpc, uri, filePath, languageId, signal);
    };
    const pending = previous ? previous.then(sync, sync) : sync();
    this.syncQueue.set(uri, pending);
    try {
      return await pending;
    } finally {
      if (this.syncQueue.get(uri) === pending) this.syncQueue.delete(uri);
    }
  }

  private async syncSnapshot(
    rpc: JsonRpcConnection,
    uri: string,
    filePath: string,
    languageId: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const info = await stat(filePath);
    this.requireConnection(rpc);
    signal?.throwIfAborted();
    if (!info.isFile()) {
      throw new Error(`Cannot open non-regular file in LSP: ${filePath}`);
    }

    const existing = this.syncedDocs.get(uri);
    if (
      existing !== undefined &&
      existing.languageId === languageId &&
      existing.mtimeMs === info.mtimeMs &&
      existing.size === info.size
    ) {
      this.syncedDocs.delete(uri);
      this.syncedDocs.set(uri, existing);
      return uri;
    }

    const bytes = await readBoundedFile(filePath, info.size, this.maxDocumentBytes, signal);
    this.requireConnection(rpc);
    signal?.throwIfAborted();
    if (bytes === undefined) {
      throw new Error(`File exceeds LSP document size cap (${this.maxDocumentBytes} bytes)`);
    }
    const text = bytes.toString("utf8");
    const nextVersion = (existing?.version ?? 0) + 1;
    if (existing !== undefined) {
      rpc.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }
    rpc.sendNotification("textDocument/didOpen", {
      textDocument: {
        uri,
        languageId,
        version: nextVersion,
        text,
      },
    });
    this.requireConnection(rpc);
    this.syncedDocs.delete(uri);
    this.syncedDocs.set(uri, {
      uri,
      version: nextVersion,
      mtimeMs: info.mtimeMs,
      size: info.size,
      languageId,
      text,
    });
    return uri;
  }

  async hover(
    filePath: string,
    languageId: string,
    position: LspPosition,
    signal?: AbortSignal,
  ): Promise<BrowserHoverResult | null> {
    return this.withDocument(filePath, languageId, signal, async (uri) => {
      if (!this.capabilities.hover) return null;
      const raw = await this.requireConnection().sendRequest<RawHover | null>(
        "textDocument/hover",
        { textDocument: { uri }, position },
        this.requestTimeoutMs,
        signal,
      );
      if (raw === null || raw === undefined) return null;
      let markdown = normalizeHoverContents(raw.contents);
      if (markdown.length === 0) return null;
      if (languageId === "typescript" || languageId === "typescriptreact") {
        const synced = this.syncedDocs.get(uri);
        if (synced !== undefined) {
          markdown = sanitizeTypeOnlyImportHover(markdown, synced.text, position);
        }
      }
      return {
        markdown,
        ...(isValidRange(raw.range) ? { range: raw.range } : {}),
        serverId: this.server.spec.id,
      };
    });
  }

  async locations(
    kind: "definition" | "typeDefinition" | "implementation" | "declaration" | "references",
    filePath: string,
    languageId: string,
    position: LspPosition,
    workspaceRootForRel: string,
    signal?: AbortSignal,
  ): Promise<BrowserLocation[]> {
    return this.withDocument(filePath, languageId, signal, async (uri) => {
      if (!this.capabilities[kind]) return [];
      const method = `textDocument/${kind}`;
      const params =
        kind === "references"
          ? { textDocument: { uri }, position, context: { includeDeclaration: true } }
          : { textDocument: { uri }, position };
      const raw = await this.requireConnection().sendRequest<unknown>(
        method,
        params,
        this.requestTimeoutMs,
        signal,
      );
      return normalizeLocations(raw, workspaceRootForRel);
    });
  }

  async documentHighlight(
    filePath: string,
    languageId: string,
    position: LspPosition,
    signal?: AbortSignal,
  ): Promise<BrowserDocumentHighlight[]> {
    return this.withDocument(filePath, languageId, signal, async (uri) => {
      if (!this.capabilities.documentHighlight) return [];
      const raw = await this.requireConnection().sendRequest<RawDocumentHighlight[] | null>(
        "textDocument/documentHighlight",
        { textDocument: { uri }, position },
        this.requestTimeoutMs,
        signal,
      );
      if (!Array.isArray(raw)) return [];
      return raw
        .filter((item) => isValidRange(item?.range))
        .map((item) => ({
          range: item.range,
          kind: mapHighlightKind(item.kind),
        }));
    });
  }

  async documentSymbols(
    filePath: string,
    languageId: string,
    signal?: AbortSignal,
  ): Promise<BrowserDocumentSymbol[] | null> {
    return this.withDocument(filePath, languageId, signal, async (uri) => {
      if (!this.capabilities.documentSymbol) return null;
      const raw = await this.requireConnection().sendRequest<unknown>(
        "textDocument/documentSymbol",
        { textDocument: { uri } },
        this.requestTimeoutMs,
        signal,
      );
      return normalizeDocumentSymbols(raw);
    });
  }

  async workspaceSymbols(
    query: string,
    workspaceRootForRel: string,
    signal?: AbortSignal,
  ): Promise<BrowserWorkspaceSymbol[]> {
    await this.ensureStarted(signal);
    if (!this.capabilities.workspaceSymbol) return [];
    const raw = await this.requireConnection().sendRequest<unknown>(
      "workspace/symbol",
      { query },
      this.requestTimeoutMs,
      signal,
    );
    return normalizeWorkspaceSymbols(raw, workspaceRootForRel);
  }

  dispose(): Promise<void> {
    this.disposed = true;
    this.disposal ??= Promise.all([this.cleanupProcess(), this.initPromise?.catch(() => {})]).then(
      () => undefined,
    );
    return this.disposal;
  }

  private async cleanupProcess(): Promise<void> {
    const child = this.child;
    const rpc = this.rpc;
    this.child = null;
    this.rpc = null;
    this.syncedDocs.clear();
    this.syncQueue.clear();

    if (rpc !== null && this.state !== "ready") rpc.close(new Error("LSP client disposed"));
    if (rpc !== null && !rpc.isClosed) {
      try {
        await rpc.sendRequest("shutdown", null, 1_500);
        rpc.sendNotification("exit");
      } catch {
        // Proceed straight to process termination.
      }
      rpc.close(new Error("LSP client disposed"));
    }

    if (child !== null && child.exitCode === null && child.signalCode === null && !child.killed) {
      await new Promise<void>((resolve) => {
        const killTimer = setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            /* ignore */
          }
          resolve();
        }, 1_500);
        child.once("exit", () => {
          clearTimeout(killTimer);
          resolve();
        });
        try {
          child.kill("SIGTERM");
        } catch {
          clearTimeout(killTimer);
          resolve();
        }
      });
    }
  }
}
