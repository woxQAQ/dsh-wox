/**
 * End-to-end behavioral tests for `dsh-code-browser`:
 * 1. Authenticated read-only Host HTTP endpoints (tree, file, raw, search-files, search-text)
 * 2. Real stdio JSON-RPC LSP server lifecycle (initialize, server->client config request,
 *    hover, definition, references, documentHighlight, documentSymbols, workspaceSymbols, restart)
 * 3. Structural outline fallback for languages without an LSP server
 * 4. DSH native `ctx.lsp` bridge (atomic per-server registration, conflict tolerance, queries, disposal)
 * 5. Client `CodeBrowserStore` IDE workflows wired to real Host HTTP handlers + `dsh-sidebar-enhance` L1/L2 navigation
 */

import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CODE_BROWSER_FILE_ROUTE,
  CODE_BROWSER_LSP_ROUTE,
  CODE_BROWSER_SEARCH_FILES_ROUTE,
  CODE_BROWSER_SEARCH_TEXT_ROUTE,
  CODE_BROWSER_TREE_ROUTE,
  Config,
  handleFileRequest,
  handleLspRequest,
  handleRawRequest,
  handleSearchFilesRequest,
  handleSearchTextRequest,
  handleTreeRequest,
  isTypeOnlyImportExportAtPosition,
  LspManager,
  registerServersWithDshLsp,
  sanitizeTypeOnlyImportHover,
  type BrowserFileDocument,
  type BrowserFileSearchResponse,
  type BrowserTextSearchResponse,
  type BrowserTreeListing,
  type CodeBrowserConfig,
  type DshLspProvider,
  type DshLspServiceLike,
  type LspActionResponse,
} from "../src/index.ts";
import { CodeBrowserStore } from "../src/client/state.ts";
import {
  HoverController,
  type HoverRect,
  type HoverStateSnapshot,
  type HoverTarget,
} from "../src/client/hover-controller.ts";
import {
  findHeadingIndexForLine,
  isMarkdownDocument,
  resolveMarkdownImageUrl,
  resolveMarkdownLocalPath,
  splitMarkdownFrontmatter,
} from "../src/client/markdown-utils.ts";
import {
  parseFileHref,
  parseHoverMarkdown,
  parseInlineTokens,
} from "../src/client/hover-markdown.ts";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function loadBuiltClientBundle() {
  const clientPath = join(PLUGIN_ROOT, "lib", "client.js");
  expect(existsSync(clientPath)).toBe(true);
  const source = readFileSync(clientPath, "utf8");

  let captured:
    | {
        id: string;
        factory: (req: (id: string) => unknown) => Record<string, unknown>;
        meta: () => { stylesheets: Record<string, { text: () => string }> };
      }
    | undefined;

  const runBundle = new Function("window", source);
  runBundle({
    __ModuleLoader__: {
      load(entry: NonNullable<typeof captured>) {
        captured = entry;
      },
    },
  });
  expect(captured?.id).toBe("dsh-code-browser");

  const fakeReact = {
    createElement: (type: unknown, props: unknown, ...children: unknown[]) => ({
      type,
      props,
      children,
    }),
    forwardRef: <T>(render: T) => render,
    memo: <T>(c: T) => c,
    useCallback: <T>(fn: T) => fn,
    useEffect: () => {},
    useImperativeHandle: () => {},
    useLayoutEffect: () => {},
    useMemo: <T>(fn: () => T) => fn(),
    useRef: <T>(v: T) => ({ current: v }),
    useState: <T>(v: T) => [v, () => {}],
    useSyncExternalStore: <T>(_sub: unknown, get: () => T) => get(),
    Fragment: Symbol.for("react.fragment"),
  };
  const fakeJsxRuntime = {
    jsx: (type: unknown, props: unknown) => ({ type, props }),
    jsxs: (type: unknown, props: unknown) => ({ type, props }),
    Fragment: fakeReact.Fragment,
  };
  const fakeReactDom = {
    createPortal: (node: unknown) => node,
  };
  const noopIcon = (props: unknown) => ({ icon: true, props });
  const primitivesMock = {
    FileTypeIcon: noopIcon,
    IconCheckOutlineRegular: noopIcon,
    IconChevronDownOutlineRegular: noopIcon,
    IconChevronLeftOutlineRegular: noopIcon,
    IconChevronRightOutlineRegular: noopIcon,
    IconChevronsUpDownOutlineRegular: noopIcon,
    IconCloseOutlineRegular: noopIcon,
    IconCodeOutlineRegular: noopIcon,
    IconCompareSplitOutlineRegular: noopIcon,
    IconEyeOutlineRegular: noopIcon,
    IconFlatListOutlineRegular: noopIcon,
    IconFolderCloseRegular: noopIcon,
    IconFolderOpenOutlineRegular: noopIcon,
    IconGoalOutlineRegular: noopIcon,
    IconInspectOutlineRegular: noopIcon,
    IconRefreshOutlineRegular: noopIcon,
    IconSearchOutlineRegular: noopIcon,
    IconWrapLinesOutlineRegular: noopIcon,
    MarkdownDelegateProvider: ({ children }: { children?: unknown }) => children,
    MarkdownText: (props: unknown) => ({ markdown: true, props }),
    PermissionIconReadOnlyRegular: noopIcon,
    languageForPath: () => "plaintext",
    useCodeHighlighter: () => null,
  };

  const requestedExternals: string[] = [];
  const modExports = captured!.factory((specifier) => {
    requestedExternals.push(specifier);
    if (specifier === "react") return fakeReact;
    if (specifier === "react/jsx-runtime") return fakeJsxRuntime;
    if (specifier === "react-dom") return fakeReactDom;
    if (specifier === "@deepseek-ai/dsh-client-ui-primitives/client") return primitivesMock;
    throw new Error(`Unexpected browser runtime external requested: ${specifier}`);
  });

  return {
    requestedExternals,
    stylesheets: captured!.meta().stylesheets,
    apply: modExports.apply as (ctx: unknown) => void,
  };
}

const MOCK_LSP_SCRIPT = /* js */ `
import { fileURLToPath, pathToFileURL } from 'node:url';

let buffer = Buffer.alloc(0);
let expected = null;
const openDocs = new Map();
let nextServerReqId = 1000;

function send(msg) {
  const body = Buffer.from(JSON.stringify(msg), 'utf8');
  const header = Buffer.from('Content-Length: ' + body.byteLength + '\\r\\n\\r\\n', 'ascii');
  process.stdout.write(Buffer.concat([header, body]));
}

function handleMessage(msg) {
  if (msg.method === 'initialize') {
    // Exercise server -> client workspace/configuration request handling.
    send({ jsonrpc: '2.0', id: nextServerReqId++, method: 'workspace/configuration', params: { items: [{ section: 'mock' }] } });
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        capabilities: {
          hoverProvider: true,
          definitionProvider: true,
          typeDefinitionProvider: true,
          implementationProvider: true,
          declarationProvider: true,
          referencesProvider: true,
          documentHighlightProvider: true,
          documentSymbolProvider: true,
          workspaceSymbolProvider: true,
        },
      },
    });
    return;
  }
  if (msg.method === 'textDocument/didOpen') {
    openDocs.set(msg.params.textDocument.uri, msg.params.textDocument.text);
    return;
  }
  if (msg.method === 'textDocument/didClose') {
    openDocs.delete(msg.params.textDocument.uri);
    return;
  }
  if (msg.method === 'textDocument/hover') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        contents: { kind: 'markdown', value: '\`\`\`ts\\nfunction greet(name: string): string\\n\`\`\`\\n\\nReturns a greeting.' },
        range: { start: { line: 0, character: 9 }, end: { line: 0, character: 14 } },
      },
    });
    return;
  }
  if (msg.method === 'textDocument/definition' || msg.method === 'textDocument/implementation') {
    const uri = msg.params.textDocument.uri;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [
        {
          targetUri: uri,
          targetRange: { start: { line: 0, character: 0 }, end: { line: 2, character: 1 } },
          targetSelectionRange: { start: { line: 0, character: 16 }, end: { line: 0, character: 21 } },
        },
      ],
    });
    return;
  }
  if (msg.method === 'textDocument/references') {
    const uri = msg.params.textDocument.uri;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [
        { uri, range: { start: { line: 0, character: 16 }, end: { line: 0, character: 21 } } },
        { uri, range: { start: { line: 4, character: 20 }, end: { line: 4, character: 25 } } },
      ],
    });
    return;
  }
  if (msg.method === 'textDocument/documentHighlight') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [
        { range: { start: { line: 0, character: 16 }, end: { line: 0, character: 21 } }, kind: 3 },
        { range: { start: { line: 4, character: 20 }, end: { line: 4, character: 25 } }, kind: 2 },
      ],
    });
    return;
  }
  if (msg.method === 'textDocument/documentSymbol') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: [
        {
          name: 'Greeter',
          detail: 'class',
          kind: 5,
          range: { start: { line: 0, character: 0 }, end: { line: 6, character: 1 } },
          selectionRange: { start: { line: 0, character: 16 }, end: { line: 0, character: 21 } },
          children: [
            {
              name: 'greet',
              kind: 6,
              range: { start: { line: 0, character: 0 }, end: { line: 2, character: 1 } },
              selectionRange: { start: { line: 0, character: 16 }, end: { line: 0, character: 21 } },
            },
          ],
        },
      ],
    });
    return;
  }
  if (msg.method === 'workspace/symbol') {
    const firstUri = [...openDocs.keys()][0];
    const query = (msg.params?.query || '').toLowerCase();
    const all = firstUri ? [
      {
        name: 'greet',
        containerName: 'app.ts',
        kind: 12,
        location: { uri: firstUri, range: { start: { line: 0, character: 16 }, end: { line: 0, character: 21 } } },
      },
    ] : [];
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: all.filter(s => s.name.toLowerCase().includes(query)),
    });
    return;
  }
  if (msg.method === 'shutdown') {
    send({ jsonrpc: '2.0', id: msg.id, result: null });
    return;
  }
  if (msg.method === 'exit') {
    process.exit(0);
  }
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    if (expected === null) {
      const idx = buffer.indexOf('\\r\\n\\r\\n');
      if (idx < 0) return;
      const header = buffer.subarray(0, idx).toString('ascii');
      buffer = buffer.subarray(idx + 4);
      const m = /content-length:\\s*(\\d+)/i.exec(header);
      if (!m) process.exit(2);
      expected = Number(m[1]);
    }
    if (buffer.byteLength < expected) return;
    const body = buffer.subarray(0, expected).toString('utf8');
    buffer = buffer.subarray(expected);
    expected = null;
    handleMessage(JSON.parse(body));
  }
});
`;

let tempBase = "";
let workspaceDir = "";
let externalDir = "";
let mockServerPath = "";
let config: CodeBrowserConfig;

beforeAll(() => {
  tempBase = realpathSync(mkdtempSync(join(tmpdir(), "dsh-code-browser-test-")));
  workspaceDir = join(tempBase, "workspace");
  externalDir = join(tempBase, "external");
  mockServerPath = join(tempBase, "mock-lsp.mjs");

  mkdirSync(join(workspaceDir, "src", "utils"), { recursive: true });
  mkdirSync(join(workspaceDir, ".hidden-dir"), { recursive: true });
  mkdirSync(externalDir, { recursive: true });

  writeFileSync(mockServerPath, MOCK_LSP_SCRIPT, "utf8");
  writeFileSync(
    join(workspaceDir, "package.json"),
    JSON.stringify({ name: "fixture-workspace", version: "1.0.0" }, null, 2),
    "utf8",
  );
  writeFileSync(
    join(workspaceDir, "src", "app.mockts"),
    [
      "export function greet(name: string): string {",
      "  return `Hello, ${name}!`",
      "}",
      "",
      'export const msg = greet("DSH")',
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    join(workspaceDir, "src", "utils", "notes.md"),
    ["# Architecture", "", "## Overview", "", "### Details", ""].join("\n"),
    "utf8",
  );
  writeFileSync(join(workspaceDir, ".env"), "SECRET=1\n", "utf8");
  writeFileSync(
    join(workspaceDir, "src", "binary.bin"),
    Buffer.from([0x00, 0x01, 0x02, 0x03, 0x00]),
  );
  // Minimal 1x1 PNG signature bytes
  writeFileSync(
    join(workspaceDir, "src", "pixel.png"),
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  writeFileSync(
    join(externalDir, "stdlib.d.ts"),
    "declare function externalHelper(): void\n",
    "utf8",
  );

  config = Config({});
});

afterAll(() => {
  if (tempBase.length > 0) {
    rmSync(tempBase, { recursive: true, force: true });
  }
});

describe("Host read-only FS & search HTTP endpoints", () => {
  it("lists directories with natural sort, respects showHidden, and rejects traversal outside root", async () => {
    const res = await handleTreeRequest(
      config,
      new Request(
        `http://127.0.0.1/api/code-browser.tree?root=${encodeURIComponent(workspaceDir)}`,
      ),
    );
    expect(res.status).toBe(200);
    const listing = (await res.json()) as BrowserTreeListing;
    // Directories appear before files.
    expect(listing.entries[0]?.kind).toBe("directory");
    expect(listing.entries.some((e) => e.name === ".env" && e.hidden)).toBe(true);

    const noHiddenRes = await handleTreeRequest(
      config,
      new Request(
        `http://127.0.0.1/api/code-browser.tree?root=${encodeURIComponent(workspaceDir)}&showHidden=false`,
      ),
    );
    const noHidden = (await noHiddenRes.json()) as BrowserTreeListing;
    expect(noHidden.entries.some((e) => e.hidden)).toBe(false);

    // Traversal outside workspace root must be rejected for directory listing.
    const escapeRes = await handleTreeRequest(
      config,
      new Request(
        `http://127.0.0.1/api/code-browser.tree?root=${encodeURIComponent(workspaceDir)}&path=${encodeURIComponent(externalDir)}`,
      ),
    );
    expect(escapeRes.status).toBe(400);
  });

  it("reads UTF-8 text, binary metadata, raster images, and external LSP target files read-only", async () => {
    const textRes = await handleFileRequest(
      config,
      new Request(
        `http://127.0.0.1/api/code-browser.file?root=${encodeURIComponent(workspaceDir)}&path=${encodeURIComponent(join(workspaceDir, "src", "app.mockts"))}`,
      ),
    );
    expect(textRes.status).toBe(200);
    const textDoc = (await textRes.json()) as BrowserFileDocument;
    expect(textDoc.kind).toBe("text");
    expect(textDoc.external).toBe(false);
    expect(textDoc.text).toContain("export function greet");

    const binRes = await handleFileRequest(
      config,
      new Request(
        `http://127.0.0.1/api/code-browser.file?root=${encodeURIComponent(workspaceDir)}&path=${encodeURIComponent(join(workspaceDir, "src", "binary.bin"))}`,
      ),
    );
    const binDoc = (await binRes.json()) as BrowserFileDocument;
    expect(binDoc.kind).toBe("binary");
    expect(binDoc.text).toBeUndefined();

    const imgRes = await handleFileRequest(
      config,
      new Request(
        `http://127.0.0.1/api/code-browser.file?root=${encodeURIComponent(workspaceDir)}&path=${encodeURIComponent(join(workspaceDir, "src", "pixel.png"))}`,
      ),
    );
    const imgDoc = (await imgRes.json()) as BrowserFileDocument;
    expect(imgDoc.kind).toBe("image");
    expect(imgDoc.mediaType).toBe("image/png");

    const rawRes = await handleRawRequest(
      config,
      new Request(
        `http://127.0.0.1/api/code-browser.raw?path=${encodeURIComponent(join(workspaceDir, "src", "pixel.png"))}`,
      ),
    );
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get("content-type")).toBe("image/png");

    // External read-only file (e.g. Go-to-Definition into stdlib) is allowed and flagged external.
    const extRes = await handleFileRequest(
      config,
      new Request(
        `http://127.0.0.1/api/code-browser.file?root=${encodeURIComponent(workspaceDir)}&path=${encodeURIComponent(join(externalDir, "stdlib.d.ts"))}`,
      ),
    );
    expect(extRes.status).toBe(200);
    const extDoc = (await extRes.json()) as BrowserFileDocument;
    expect(extDoc.external).toBe(true);
    expect(extDoc.text).toContain("externalHelper");
  });

  it("supports fuzzy workspace file search and full-text search with exact coordinates", async () => {
    const fileRes = await handleSearchFilesRequest(
      config,
      new Request(
        `http://127.0.0.1/api/code-browser.search-files?root=${encodeURIComponent(workspaceDir)}&query=notes`,
      ),
    );
    expect(fileRes.status).toBe(200);
    const fileData = (await fileRes.json()) as BrowserFileSearchResponse;
    expect(fileData.matches.some((m) => m.relativePath === "src/utils/notes.md")).toBe(true);

    const textRes = await handleSearchTextRequest(
      config,
      new Request(
        `http://127.0.0.1/api/code-browser.search-text?root=${encodeURIComponent(workspaceDir)}&query=greet`,
      ),
    );
    expect(textRes.status).toBe(200);
    const textData = (await textRes.json()) as BrowserTextSearchResponse;
    expect(textData.hits.length).toBeGreaterThanOrEqual(2);
    expect(textData.hits[0]?.relativePath).toBe("src/app.mockts");
    expect(textData.hits[0]?.line).toBe(0);
  });
});

describe("Stdio LSP Manager & DSH ctx.lsp bridge end-to-end", () => {
  it("runs hover, definition, references, highlights, document/workspace symbols, fallback outline, and restart", async () => {
    const manager = new LspManager({
      servers: [
        {
          id: "mock-ts",
          label: "Mock TS Server",
          command: process.execPath,
          args: [mockServerPath],
          extensions: [".mockts"],
          languageIds: { ".mockts": "typescript" },
          rootMarkers: ["package.json"],
          enabled: true,
        },
      ],
      requestTimeoutMs: 5_000,
    });

    const targetFile = join(workspaceDir, "src", "app.mockts");
    const markdownFile = join(workspaceDir, "src", "utils", "notes.md");

    try {
      const invoke = async (payload: object): Promise<LspActionResponse> => {
        const res = await handleLspRequest(
          manager,
          new Request("http://127.0.0.1/api/code-browser.lsp", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(payload),
          }),
        );
        expect(res.status).toBe(200);
        return (await res.json()) as LspActionResponse;
      };

      const hoverRes = await invoke({
        action: "hover",
        root: workspaceDir,
        path: targetFile,
        line: 4,
        character: 21,
      });
      expect(hoverRes.action).toBe("hover");
      if (hoverRes.action === "hover") {
        expect(hoverRes.hover?.markdown).toContain("function greet(name: string): string");
      }

      const defRes = await invoke({
        action: "definition",
        root: workspaceDir,
        path: targetFile,
        line: 4,
        character: 21,
      });
      expect(defRes.action).toBe("definition");
      if (defRes.action === "definition") {
        expect(defRes.locations).toHaveLength(1);
        expect(defRes.locations[0]?.range.start.line).toBe(0);
        expect(defRes.locations[0]?.preview).toContain("export function greet");
      }

      const refRes = await invoke({
        action: "references",
        root: workspaceDir,
        path: targetFile,
        line: 0,
        character: 16,
      });
      if (refRes.action === "references") {
        expect(refRes.locations).toHaveLength(2);
      }

      const hlRes = await invoke({
        action: "documentHighlight",
        root: workspaceDir,
        path: targetFile,
        line: 0,
        character: 16,
      });
      if (hlRes.action === "documentHighlight") {
        expect(hlRes.highlights).toHaveLength(2);
        expect(hlRes.highlights[0]?.kind).toBe("write");
        expect(hlRes.highlights[1]?.kind).toBe("read");
      }

      const docSymRes = await invoke({
        action: "documentSymbols",
        root: workspaceDir,
        path: targetFile,
      });
      if (docSymRes.action === "documentSymbols") {
        expect(docSymRes.source).toBe("lsp");
        expect(docSymRes.symbols[0]?.name).toBe("Greeter");
        expect(docSymRes.symbols[0]?.children[0]?.name).toBe("greet");
      }

      const wsSymRes = await invoke({
        action: "workspaceSymbols",
        root: workspaceDir,
        query: "greet",
      });
      if (wsSymRes.action === "workspaceSymbols") {
        expect(wsSymRes.source).toBe("lsp");
        expect(wsSymRes.symbols[0]?.name).toBe("greet");
      }

      // Markdown has no LSP server -> falls back cleanly to structural heading outline.
      const mdSymRes = await invoke({
        action: "documentSymbols",
        root: workspaceDir,
        path: markdownFile,
      });
      if (mdSymRes.action === "documentSymbols") {
        expect(mdSymRes.source).toBe("fallback");
        expect(mdSymRes.symbols[0]?.name).toBe("Architecture");
        expect(mdSymRes.symbols[0]?.children[0]?.name).toBe("Overview");
        expect(mdSymRes.symbols[0]?.children[0]?.children[0]?.name).toBe("Details");
      }

      const statusRes = await invoke({ action: "status", root: workspaceDir });
      if (statusRes.action === "status") {
        const mockStatus = statusRes.servers.find((s) => s.id === "mock-ts");
        expect(mockStatus?.state).toBe("ready");
        expect(mockStatus?.openDocuments).toBe(1);
      }

      // Restart clears pooled server cleanly.
      const restartRes = await invoke({
        action: "restart",
        root: workspaceDir,
        serverId: "mock-ts",
      });
      expect(restartRes.action).toBe("restart");
      const statusAfter = await invoke({ action: "status", root: workspaceDir });
      if (statusAfter.action === "status") {
        const mockStatus = statusAfter.servers.find((s) => s.id === "mock-ts");
        expect(mockStatus?.state).toBe("available");
      }
    } finally {
      await manager.dispose();
    }
  });

  it("bridges available servers to DSH ctx.lsp, tolerates conflicts, and disposes cleanly", async () => {
    const manager = new LspManager({
      servers: [
        {
          id: "mock-ts",
          label: "Mock TS",
          command: process.execPath,
          args: [mockServerPath],
          extensions: [".mockts"],
          languageIds: { ".mockts": "typescript" },
          rootMarkers: ["package.json"],
          enabled: true,
        },
        {
          id: "conflicting-ext",
          label: "Conflicting",
          command: process.execPath,
          args: [mockServerPath],
          extensions: [".claimed"],
          languageIds: { ".claimed": "plaintext" },
          enabled: true,
        },
      ],
      envPath: "",
    });

    const registered = new Map<string, DshLspProvider>();
    const fakeDshLsp: DshLspServiceLike = {
      registerProvider(provider) {
        if (".claimed" in provider.extensionToLanguage) {
          throw new Error("LSP_CONFLICT: .claimed already owned");
        }
        registered.set(provider.id, provider);
        return () => {
          registered.delete(provider.id);
        };
      },
    };

    try {
      const bridge = registerServersWithDshLsp(fakeDshLsp, manager);
      expect(bridge.registeredIds).toContain("code-browser:mock-ts");
      expect(bridge.registeredIds).not.toContain("code-browser:conflicting-ext");

      const provider = registered.get("code-browser:mock-ts")!;
      const defResult = await provider.query({
        operation: "goToDefinition",
        filePath: "src/app.mockts",
        position: { line: 4, character: 21 },
        workspaceRoot: workspaceDir,
        languageId: "typescript",
      });
      expect(defResult.kind).toBe("locations");
      if (defResult.kind === "locations") {
        expect(defResult.locations).toHaveLength(1);
        expect(defResult.locations[0]?.uri.startsWith("file://")).toBe(true);
        expect(defResult.resolvedWorkspaceUri.startsWith("file://")).toBe(true);
      }

      const hoverResult = await provider.query({
        operation: "hover",
        filePath: "src/app.mockts",
        position: { line: 4, character: 21 },
        workspaceRoot: workspaceDir,
        languageId: "typescript",
      });
      expect(hoverResult.kind).toBe("hover");
      if (hoverResult.kind === "hover") {
        expect(hoverResult.hover?.contents).toContain("greet");
      }

      bridge.dispose();
      expect(registered.size).toBe(0);
    } finally {
      await manager.dispose();
    }
  });
});

describe("Client CodeBrowserStore + dsh-sidebar-enhance L1/L2 workflow", () => {
  it("drives tree expansion, preview/pinned tabs, LSP navigation, back/forward history, and L1 sidebar toggling", async () => {
    const manager = new LspManager({
      servers: [
        {
          id: "mock-ts",
          label: "Mock TS",
          command: process.execPath,
          args: [mockServerPath],
          extensions: [".mockts"],
          languageIds: { ".mockts": "typescript" },
          rootMarkers: ["package.json"],
          enabled: true,
        },
      ],
      envPath: "",
    });

    const inProcessFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const url = new URL(input, "http://127.0.0.1/");
      const req = new Request(url.toString(), init);
      if (url.pathname === `/${CODE_BROWSER_TREE_ROUTE}`) return handleTreeRequest(config, req);
      if (url.pathname === `/${CODE_BROWSER_FILE_ROUTE}`) return handleFileRequest(config, req);
      if (url.pathname === `/${CODE_BROWSER_SEARCH_FILES_ROUTE}`)
        return handleSearchFilesRequest(config, req);
      if (url.pathname === `/${CODE_BROWSER_SEARCH_TEXT_ROUTE}`)
        return handleSearchTextRequest(config, req);
      if (url.pathname === `/${CODE_BROWSER_LSP_ROUTE}`) return handleLspRequest(manager, req);
      return new Response("not found", { status: 404 });
    };

    const store = new CodeBrowserStore({ doFetch: inProcessFetch, initialRoot: null });

    try {
      await store.setRoot(workspaceDir);
      expect(store.getSnapshot().root).toBe(workspaceDir);
      expect(store.getSnapshot().dirCache.get(workspaceDir)?.entries.length).toBeGreaterThan(0);

      const appFile = join(workspaceDir, "src", "app.mockts");
      const mdFile = join(workspaceDir, "src", "utils", "notes.md");

      // Opening a preview tab followed by another preview tab replaces the preview slot.
      await store.openFile(appFile, { pinned: false });
      expect(store.getSnapshot().tabs).toHaveLength(1);
      expect(store.getSnapshot().tabs[0]?.pinned).toBe(false);

      await store.openFile(mdFile, { pinned: false });
      expect(store.getSnapshot().tabs).toHaveLength(1);
      expect(store.getSnapshot().activeTabPath).toBe(mdFile);

      // Pinning keeps the tab open when jumping to another file.
      store.pinTab(mdFile);
      await store.openFile(appFile, { pinned: true, line: 4, character: 21 });
      expect(store.getSnapshot().tabs).toHaveLength(2);
      expect(store.getSnapshot().activeTabPath).toBe(appFile);

      // Back / Forward navigation restores prior file.
      expect(store.canGoBack()).toBe(true);
      store.navigateBack();
      expect(store.getSnapshot().activeTabPath).toBe(mdFile);
      store.navigateForward();
      expect(store.getSnapshot().activeTabPath).toBe(appFile);

      // Definition jump records origin line so Back returns to the exact call site.
      await store.runLocationNavigation(
        "definition",
        appFile,
        { line: 4, character: 21 },
        "greet",
        "Not found",
      );
      expect(store.getSnapshot().tabs.find((t) => t.path === appFile)?.cursor.line).toBe(0);
      expect(store.takeSourceJump(mdFile)).toBeNull();
      expect(store.takeSourceJump(appFile)).toBe(0);
      store.updateTabScroll(appFile, 80);
      expect(store.takeSourceJump(appFile)).toBeNull();
      store.selectTab(mdFile);
      store.selectTab(appFile);
      expect(store.takeSourceJump(appFile)).toBeNull();
      expect(store.getSnapshot().tabs.find((t) => t.path === appFile)?.scrollTop).toBe(80);
      store.navigateBack();
      expect(store.takeSourceJump(appFile)).toBe(4);
      expect(store.getSnapshot().tabs.find((t) => t.path === appFile)?.cursor.line).toBe(4);
      store.navigateForward();
      expect(store.takeSourceJump(appFile)).toBe(0);
      store.jumpToRange(appFile, store.getSnapshot().jumpTarget!.range);
      expect(store.takeSourceJump(appFile)).toBe(0);
      expect(store.takeSourceJump(appFile)).toBeNull();
      expect(store.getSnapshot().tabs.find((t) => t.path === appFile)?.cursor.line).toBe(0);

      // Find references populates the bottom drawer cleanly.
      await store.runLocationNavigation(
        "references",
        appFile,
        { line: 0, character: 16 },
        "greet",
        "Not found",
      );
      expect(store.getSnapshot().drawerOpen).toBe(true);
      expect(store.getSnapshot().drawerTab).toBe("references");
      expect(store.getSnapshot().references).toHaveLength(2);

      // Reveal active file expands ancestor directories in Explorer.
      await store.revealFileInTree(mdFile);
      expect(store.getSnapshot().expandedDirs.has(join(workspaceDir, "src"))).toBe(true);
      expect(store.getSnapshot().expandedDirs.has(join(workspaceDir, "src", "utils"))).toBe(true);

      // Symlinked workspace roots (such as `/tmp` -> `/private/tmp` on macOS) canonicalize cleanly
      // across root, dirCache, activeTabPath, and navigation history.
      const symlinkWorkspace = join(tempBase, "workspace-link");
      symlinkSync(workspaceDir, symlinkWorkspace, "dir");
      const symlinkStore = new CodeBrowserStore({ doFetch: inProcessFetch, initialRoot: null });
      try {
        await symlinkStore.setRoot(symlinkWorkspace);
        expect(symlinkStore.getSnapshot().root).toBe(workspaceDir);
        expect(
          symlinkStore.getSnapshot().dirCache.get(workspaceDir)?.entries.length,
        ).toBeGreaterThan(0);
        expect(symlinkStore.getSnapshot().lspStatusLoading).toBe(false);

        await symlinkStore.openFile(join(symlinkWorkspace, "src", "utils", "notes.md"), {
          pinned: false,
        });
        expect(symlinkStore.getSnapshot().activeTabPath).toBe(mdFile);
        expect(symlinkStore.getSnapshot().navHistory.at(-1)?.path).toBe(mdFile);
      } finally {
        symlinkStore.dispose();
      }

      // Verify built `lib/client.js` declares shared DSH ui-primitives external cleanly,
      // registers L1 icon, L2 Explorer panel, Main IDE panel, and `ctx.leftSidebar`
      // section metadata, and disposes every registration.
      const pkg = JSON.parse(readFileSync(join(PLUGIN_ROOT, "package.json"), "utf8")) as {
        dsh?: { client?: { inject?: string[]; external?: string[] } };
      };
      expect(pkg.dsh?.client?.inject).toContain("@deepseek-ai/dsh-client-ui-primitives");
      expect(pkg.dsh?.client?.external).toContain("@deepseek-ai/dsh-client-ui-primitives/client");

      const builtClient = loadBuiltClientBundle();
      expect([...new Set(builtClient.requestedExternals)].sort()).toEqual([
        "@deepseek-ai/dsh-client-ui-primitives/client",
        "react",
        "react-dom",
        "react/jsx-runtime",
      ]);
      expect(Object.keys(builtClient.stylesheets).length).toBeGreaterThan(0);

      const registeredSlots: Array<{ name: string; id?: string; key?: string }> = [];
      const registeredSections: Array<{
        id: string;
        mainPanelId?: string | null;
        hasPanel?: boolean;
      }> = [];
      const effects: Array<() => void> = [];

      const fakeCtx = {
        locale: {
          register: () => () => {},
          bind: () => (key: string) => key,
        },
        slots: {
          inject: (_slot: string, factory: () => () => void) => factory(),
          register: (opts: { name: string; id?: string; key?: string }) => {
            registeredSlots.push(opts);
            return () => {
              const idx = registeredSlots.indexOf(opts);
              if (idx >= 0) registeredSlots.splice(idx, 1);
            };
          },
        },
        effect: (fn: () => (() => void) | void) => {
          const dispose = fn();
          if (typeof dispose === "function") effects.push(dispose);
          return () => {
            dispose?.();
          };
        },
        inject: (_deps: readonly string[], cb: (sub: unknown) => void) => {
          cb({
            get: (key: string) =>
              key === "leftSidebar"
                ? {
                    registerSection: (def: {
                      id: string;
                      mainPanelId?: string | null;
                      hasPanel?: boolean;
                    }) => {
                      registeredSections.push(def);
                      return () => {
                        const idx = registeredSections.indexOf(def);
                        if (idx >= 0) registeredSections.splice(idx, 1);
                      };
                    },
                  }
                : undefined,
            effect: (fn: () => (() => void) | void) => {
              const dispose = fn();
              if (typeof dispose === "function") effects.push(dispose);
              return () => {
                dispose?.();
              };
            },
          });
        },
        get: () => undefined,
      };

      builtClient.apply(fakeCtx);
      expect(
        registeredSlots.some((s) => s.name === "sidebar.sections" && s.id === "code-browser"),
      ).toBe(true);
      expect(
        registeredSlots.some((s) => s.name === "sidebar.section.panel" && s.key === "code-browser"),
      ).toBe(true);
      expect(registeredSlots.some((s) => s.name === "main" && s.key === "code-browser")).toBe(true);
      expect(registeredSections).toHaveLength(1);
      expect(registeredSections[0]?.id).toBe("code-browser");
      expect(registeredSections[0]?.mainPanelId).toBe("code-browser");
      expect(registeredSections[0]?.hasPanel).toBe(true);

      for (const dispose of effects) dispose();
      expect(registeredSlots).toHaveLength(0);
      expect(registeredSections).toHaveLength(0);
    } finally {
      store.dispose();
      await manager.dispose();
    }
  });
});

describe("Hover TypeScript type-only import sanitization & JSDoc Markdown rendering", () => {
  it("strips pure value declarations on type-only import/export sites without affecting value imports or value-only symbols", () => {
    const mergedHover = [
      "```typescript",
      "(alias) function SessionId(id: string): SessionId",
      "(alias) type SessionId = string & {",
      '    readonly [BRAND]: "SessionId";',
      "}",
      "import SessionId",
      "```",
      "Brand a string as a [SessionId](file:///repo/types.d.ts#L13%2C1).",
      "",
      "*@param* `id` — the raw session id string.  ",
      "",
      "*@returns* — the same string with the session-id brand.",
    ].join("\n");

    const source = [
      `import type { SessionId } from '@deepseek-ai/dsh-session/types'`,
      `import {`,
      `  type SessionId as Sid,`,
      `  SessionId as SessionIdVal,`,
      `} from '@deepseek-ai/dsh-session/types'`,
      `export type { SessionId } from '@deepseek-ai/dsh-session/types'`,
    ].join("\n");

    // 1. Statement-level `import type { SessionId }`
    expect(isTypeOnlyImportExportAtPosition(source, { line: 0, character: 14 })).toBe(true);
    const cleanedImportType = sanitizeTypeOnlyImportHover(mergedHover, source, {
      line: 0,
      character: 14,
    });
    expect(cleanedImportType).not.toContain("(alias) function SessionId");
    expect(cleanedImportType).toContain("(alias) type SessionId = string & {");
    expect(cleanedImportType).toContain("import SessionId");

    // 2. Specifier-level `import { type SessionId as Sid, ... }`
    expect(isTypeOnlyImportExportAtPosition(source, { line: 2, character: 9 })).toBe(true);
    const cleanedInlineType = sanitizeTypeOnlyImportHover(mergedHover, source, {
      line: 2,
      character: 9,
    });
    expect(cleanedInlineType).not.toContain("(alias) function SessionId");
    expect(cleanedInlineType).toContain("(alias) type SessionId");

    // 3. Regular value specifier in the same import statement keeps both function and type
    expect(isTypeOnlyImportExportAtPosition(source, { line: 3, character: 4 })).toBe(false);
    expect(sanitizeTypeOnlyImportHover(mergedHover, source, { line: 3, character: 4 })).toBe(
      mergedHover,
    );

    // 4. `export type { SessionId }`
    expect(isTypeOnlyImportExportAtPosition(source, { line: 5, character: 14 })).toBe(true);

    // 5. Value-only symbol in `import type { myFn }` (e.g. for `typeof myFn`) is preserved intact
    const fnOnlyHover = "```typescript\n(alias) function myFn(x: number): void\nimport myFn\n```";
    expect(
      sanitizeTypeOnlyImportHover(fnOnlyHover, `import type { myFn } from './mod'`, {
        line: 0,
        character: 14,
      }),
    ).toBe(fnOnlyHover);
  });

  it("parses JSDoc tags, inline Markdown formatting, and file:// jump links cleanly", () => {
    const raw = [
      "```typescript",
      '(alias) type SessionId = string & { readonly [BRAND]: "SessionId" }',
      "```",
      "Brand a string as a [SessionId](file:///home/user/types.d.ts#L13%2C1) with *emphasis*, **bold**, and `foo_bar_baz`.",
      "",
      "*@param* `id` — the raw session id string.  ",
      "",
      "*@returns* — the same string with the `{@link SessionId}` brand.",
      "",
      "*@deprecated* Use `createSessionId` instead.",
    ].join("\n");

    const blocks = parseHoverMarkdown(raw);
    expect(blocks.map((b) => b.kind)).toEqual(["code", "paragraph", "jsdoc", "jsdoc", "jsdoc"]);

    const paramBlock = blocks[2]!;
    expect(paramBlock).toEqual({
      kind: "jsdoc",
      tag: "@param",
      name: "id",
      body: "the raw session id string.",
    });

    const returnsBlock = blocks[3]!;
    expect(returnsBlock).toEqual({
      kind: "jsdoc",
      tag: "@returns",
      body: "the same string with the `{@link SessionId}` brand.",
    });

    const depBlock = blocks[4]!;
    expect(depBlock).toEqual({
      kind: "jsdoc",
      tag: "@deprecated",
      body: "Use `createSessionId` instead.",
    });

    const paraBlock = blocks[1]!;
    if (paraBlock.kind !== "paragraph") throw new Error("Expected paragraph");
    const tokens = parseInlineTokens(paraBlock.text);
    expect(
      tokens.some(
        (t) =>
          t.kind === "file-link" &&
          t.label === "SessionId" &&
          t.path === "/home/user/types.d.ts" &&
          t.line === 12 &&
          t.character === 0,
      ),
    ).toBe(true);
    expect(tokens.some((t) => t.kind === "em")).toBe(true);
    expect(tokens.some((t) => t.kind === "strong")).toBe(true);
    expect(tokens.some((t) => t.kind === "code" && t.text === "foo_bar_baz")).toBe(true);

    expect(parseFileHref("file:///tmp/a%20b.ts#L20%2C5")).toEqual({
      path: "/tmp/a b.ts",
      line: 19,
      character: 4,
    });
  });
});

describe("Gitignore integration across root and nested directories", () => {
  it("marks gitignored entries (root, nested rules, nested .gitignore, negation, .git) without dimming tracked dotfiles", async () => {
    const repo = mkdtempSync(join(tmpdir(), "dsh-code-browser-gitignore-"));
    try {
      const init = spawnSync("git", ["init", "-q"], { cwd: repo });
      expect(init.status).toBe(0);

      writeFileSync(
        join(repo, ".gitignore"),
        ["node_modules/", ".dev-dsh-home/", "plugins/*/lib/"].join("\n"),
      );
      mkdirSync(join(repo, ".github", "workflows"), { recursive: true });
      writeFileSync(join(repo, ".github", "workflows", "ci.yml"), "name: ci\n");
      mkdirSync(join(repo, ".dev-dsh-home", "profiles"), { recursive: true });
      writeFileSync(join(repo, ".dev-dsh-home", "profiles", "cfg.yml"), "ok: true\n");
      mkdirSync(join(repo, "node_modules", "dep"), { recursive: true });

      const pkgDir = join(repo, "plugins", "pkg-a");
      mkdirSync(join(pkgDir, "lib"), { recursive: true });
      mkdirSync(join(pkgDir, "src"), { recursive: true });
      mkdirSync(join(pkgDir, "generated"), { recursive: true });
      writeFileSync(join(pkgDir, ".gitignore"), "generated/\n*.local.ts\n!keep.local.ts\n");
      writeFileSync(join(pkgDir, "lib", "index.js"), "export {}\n");
      writeFileSync(join(pkgDir, "src", "index.ts"), "export {}\n");
      writeFileSync(join(pkgDir, "secret.local.ts"), "export const s = 1\n");
      writeFileSync(join(pkgDir, "keep.local.ts"), "export const k = 1\n");

      const listOf = async (dirPath?: string) => {
        const params = new URLSearchParams({ root: repo });
        if (dirPath !== undefined) params.set("path", dirPath);
        const res = await handleTreeRequest(
          config,
          new Request(`http://127.0.0.1/api/code-browser.tree?${params.toString()}`),
        );
        expect(res.status).toBe(200);
        return (await res.json()) as BrowserTreeListing;
      };

      const rootListing = await listOf();
      const rootByName = new Map(rootListing.entries.map((e) => [e.name, e]));
      expect(rootByName.get(".gitignore")?.ignored).toBe(false);
      expect(rootByName.get(".github")?.ignored).toBe(false);
      expect(rootByName.get("plugins")?.ignored).toBe(false);
      expect(rootByName.get(".git")?.ignored).toBe(true);
      expect(rootByName.get(".dev-dsh-home")?.ignored).toBe(true);
      expect(rootByName.get("node_modules")?.ignored).toBe(true);

      // Nested tracked dot-directory stays non-ignored.
      const githubListing = await listOf(join(repo, ".github"));
      expect(githubListing.entries.find((e) => e.name === "workflows")?.ignored).toBe(false);

      // Nested `.git` internals stay ignored.
      const gitListing = await listOf(join(repo, ".git"));
      expect(gitListing.entries.length).toBeGreaterThan(0);
      expect(gitListing.entries.every((e) => e.ignored)).toBe(true);

      // Nested directory honors BOTH root `plugins/*/lib/` and local `plugins/pkg-a/.gitignore` + negation.
      const pkgListing = await listOf(pkgDir);
      const pkgByName = new Map(pkgListing.entries.map((e) => [e.name, e]));
      expect(pkgByName.get("lib")?.ignored).toBe(true);
      expect(pkgByName.get("generated")?.ignored).toBe(true);
      expect(pkgByName.get("secret.local.ts")?.ignored).toBe(true);
      expect(pkgByName.get("keep.local.ts")?.ignored).toBe(false);
      expect(pkgByName.get("src")?.ignored).toBe(false);
      expect(pkgByName.get(".gitignore")?.ignored).toBe(false);

      // Inside an ignored nested directory, child files are also marked ignored.
      const libListing = await listOf(join(pkgDir, "lib"));
      expect(libListing.entries.find((e) => e.name === "index.js")?.ignored).toBe(true);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("HoverController interactive show/hide lifecycle", () => {
  function createFakeClock() {
    let now = 0;
    let nextId = 1;
    const timers = new Map<number, { due: number; fn: () => void }>();
    return {
      setTimer: (fn: () => void, ms: number) => {
        const id = nextId++;
        timers.set(id, { due: now + ms, fn });
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: (id: ReturnType<typeof setTimeout>) => {
        timers.delete(id as unknown as number);
      },
      advance: async (ms: number) => {
        const target = now + ms;
        while (true) {
          let earliestId: number | null = null;
          let earliestDue = Infinity;
          for (const [id, entry] of timers) {
            if (entry.due <= target && entry.due < earliestDue) {
              earliestDue = entry.due;
              earliestId = id;
            }
          }
          if (earliestId === null) break;
          const entry = timers.get(earliestId)!;
          timers.delete(earliestId);
          now = entry.due;
          entry.fn();
          await Promise.resolve();
          await Promise.resolve();
        }
        now = target;
      },
    };
  }

  function makeTarget(
    word: string,
    line: number,
    anchorRect: HoverRect,
    pointerX?: number,
  ): HoverTarget {
    return {
      key: `${line}:0:${word.length}:${word}`,
      line,
      character: 0,
      word,
      pointerX: pointerX ?? (anchorRect.left + anchorRect.right) / 2,
      anchorRect,
    };
  }

  it("keeps hover stable across the safe corridor into the card, dismisses promptly when moving away, and handles suppression/abort/cache", async () => {
    const clock = createFakeClock();
    let current: HoverStateSnapshot | null = null;
    let cardRect: HoverRect | null = null;
    const fetchedWords: string[] = [];
    let abortedCount = 0;

    // Anchor on line 10 (narrow 2-char token `id`), hover card sits 4px above it covering wide x-range.
    const idAnchor: HoverRect = { left: 200, right: 218, top: 300, bottom: 321 };
    const aboveCard: HoverRect = { left: 190, right: 560, top: 180, bottom: 296 };
    // Intermediate token on line 9 directly inside the 4px gap & diagonal path.
    const line9Anchor: HoverRect = { left: 200, right: 320, top: 279, bottom: 300 };
    // Adjacent token to the right on line 10.
    const siblingAnchor: HoverRect = { left: 260, right: 310, top: 300, bottom: 321 };

    const controller = new HoverController({
      showDelayMs: 200,
      corridorGraceMs: 160,
      cardLeaveGraceMs: 120,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
      getCardRect: () => cardRect,
      onChange: (snap) => {
        current = snap;
        cardRect = snap !== null ? aboveCard : null;
      },
      fetchHover: (target, signal) => {
        fetchedWords.push(target.word);
        return new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            abortedCount += 1;
            resolve(null);
          });
          clock.setTimer(() => {
            if (signal.aborted) return;
            resolve({ markdown: `\`\`\`ts\nconst ${target.word}: string\n\`\`\`` });
          }, 20);
        });
      },
    });

    // 1. Enter `id` and jitter slightly within `id` — timer should NOT reset.
    controller.handleEditorMove(205, 310, 0, makeTarget("id", 10, idAnchor, 205));
    await clock.advance(120);
    controller.handleEditorMove(212, 311, 0, makeTarget("id", 10, idAnchor, 212));
    await clock.advance(100); // total 220ms = 200ms debounce + 20ms LSP
    expect(current?.target.word).toBe("id");
    expect(current?.target.pointerX).toBe(212);
    expect(fetchedWords).toEqual(["id"]);

    // 2. Travel diagonally up-right from `id` across line 9 toward the card —
    //    must stay on `id`, must NOT switch to line 9's token.
    controller.handleEditorMove(236, 302, 0, makeTarget("line9Sym", 9, line9Anchor, 236));
    await clock.advance(60);
    controller.handleEditorMove(260, 298, 0, makeTarget("line9Sym", 9, line9Anchor, 260));
    await clock.advance(40);
    // Enter the HoverCard itself.
    controller.handleOutsideEditorMove(300, 260, 0);
    await clock.advance(400);
    expect(current?.target.word).toBe("id");
    expect(fetchedWords).toEqual(["id"]);

    // 3. Selecting text inside the card keeps it open even when dragging slightly past card edge.
    controller.handlePointerDown(true);
    controller.handleOutsideEditorMove(580, 260, 1);
    await clock.advance(300);
    expect(current?.target.word).toBe("id");
    controller.handlePointerUp();

    // 4. Leaving the card far away (tabbar/sidebar) hides immediately without lingering.
    controller.handleOutsideEditorMove(300, 120, 0);
    expect(current).toBeNull();

    // 5. Re-hovering `id` hits the document cache (zero extra LSP calls).
    controller.handleEditorMove(208, 310, 0, makeTarget("id", 10, idAnchor, 208));
    await clock.advance(200);
    expect(current?.target.word).toBe("id");
    expect(fetchedWords).toEqual(["id"]);

    // 6. Moving horizontally right on line 10 onto `sibling` immediately hides `id` and opens `sibling`.
    controller.handleEditorMove(280, 310, 0, makeTarget("sibling", 10, siblingAnchor, 280));
    expect(current).toBeNull();
    await clock.advance(220);
    expect(current?.target.word).toBe("sibling");
    expect(fetchedWords).toEqual(["id", "sibling"]);

    // 7. Leaving card by a few pixels (within edge margin) and resting on `id`
    //    uses a non-resetting grace timer, then opens `id` automatically without needing another mousemove.
    controller.handleOutsideEditorMove(300, 260, 0); // inside card
    controller.handleEditorMove(208, 304, 0, makeTarget("id", 10, idAnchor, 208)); // back in id anchor (not sibling's anchor)
    // `id` is 8px below card bottom (`296`) -> within leave margin (16px) -> grace countdown starts
    expect(current?.target.word).toBe("sibling");
    // Extra tiny moves within the margin must NOT reset the grace timer!
    await clock.advance(60);
    controller.handleEditorMove(209, 304, 0, makeTarget("id", 10, idAnchor, 209));
    await clock.advance(60); // total 120ms = cardLeaveGraceMs -> hides `sibling`
    expect(current).toBeNull();
    // Deferred hover on `id` opens automatically after remaining delay (cached -> instant after delay)
    await clock.advance(100);
    expect(current?.target.word).toBe("id");

    // 8. Escape dismisses and suppresses re-trigger on the same token until pointer leaves it.
    controller.dismiss(true);
    expect(current).toBeNull();
    controller.handleEditorMove(209, 310, 0, makeTarget("id", 10, idAnchor, 209));
    await clock.advance(400);
    expect(current).toBeNull();
    // Moving to whitespace clears suppression, then returning to `id` shows hover again.
    controller.handleEditorMove(400, 310, 0, null);
    controller.handleEditorMove(209, 310, 0, makeTarget("id", 10, idAnchor, 209));
    await clock.advance(200);
    expect(current?.target.word).toBe("id");

    // 9. Leaving editor while an LSP hover fetch is in flight aborts it cleanly.
    controller.resetDocument();
    expect(current).toBeNull();
    controller.handleEditorMove(280, 310, 0, makeTarget("slowSym", 10, siblingAnchor, 280));
    await clock.advance(205); // debounce fired, fetch started (takes 20ms)
    controller.handleOutsideEditorMove(10, 10, 0);
    await clock.advance(100);
    expect(abortedCount).toBe(1);
    expect(current).toBeNull();

    // 10. Dragging in editor (buttons !== 0) never triggers hover.
    controller.handleEditorMove(280, 310, 1, makeTarget("dragSym", 10, siblingAnchor, 280));
    await clock.advance(400);
    expect(current).toBeNull();

    controller.dispose();
  });
});

describe("Markdown preview workflow (frontmatter, links/images, headings, view mode)", () => {
  it("parses frontmatter safely, resolves relative/repo-root links & images, maps outline headings, and switches store modes", () => {
    expect(isMarkdownDocument("markdown", "/ws/README.md")).toBe(true);
    expect(isMarkdownDocument(undefined, "/ws/docs/notes.markdown")).toBe(true);
    expect(isMarkdownDocument("typescript", "/ws/src/index.ts")).toBe(false);

    // Frontmatter extraction with nested YAML list values
    const mdWithFm = [
      "---",
      'title: "Architecture Guide"',
      "tags:",
      "  - lsp",
      "  - preview",
      "---",
      "# Intro",
      "See [API](../src/api.ts) and ![Diagram](./img/flow.png).",
      "## Details",
    ].join("\n");
    const split = splitMarkdownFrontmatter(mdWithFm);
    expect(split.frontmatter).toEqual([
      { key: "title", value: "Architecture Guide" },
      { key: "tags", value: "lsp, preview" },
    ]);
    expect(split.bodyStartLine).toBe(6);
    expect(split.body.startsWith("# Intro")).toBe(true);

    // Regular document starting with thematic break `---` must not be stripped as frontmatter
    const thematicBreak = "---\n\nJust a regular paragraph\n\n---\n";
    const noFm = splitMarkdownFrontmatter(thematicBreak);
    expect(noFm.frontmatter).toEqual([]);
    expect(noFm.bodyStartLine).toBe(0);
    expect(noFm.body).toBe(thematicBreak);

    // Relative, parent, repo-root, and system-absolute path resolution
    const curFile = "/ws/repo/docs/guide.md";
    const wsRoot = "/ws/repo";
    expect(resolveMarkdownLocalPath(curFile, "./sibling.md", wsRoot)).toBe(
      "/ws/repo/docs/sibling.md",
    );
    expect(resolveMarkdownLocalPath(curFile, "../src/index.ts#L42", wsRoot)).toBe(
      "/ws/repo/src/index.ts",
    );
    expect(resolveMarkdownLocalPath(curFile, "/README.md", wsRoot)).toBe("/ws/repo/README.md");
    expect(resolveMarkdownLocalPath(curFile, "/home/user/notes.md", wsRoot)).toBe(
      "/home/user/notes.md",
    );
    expect(resolveMarkdownLocalPath(curFile, "https://example.com/a.png", wsRoot)).toBeNull();
    expect(resolveMarkdownLocalPath(curFile, "#section", wsRoot)).toBeNull();

    // Image URL resolution accepts image extensions and rejects non-image files
    const imgUrl = resolveMarkdownImageUrl(
      curFile,
      "./img/flow.png",
      wsRoot,
      "http://127.0.0.1:4321",
    );
    expect(imgUrl).toBe(
      "http://127.0.0.1:4321/api/code-browser.raw?path=%2Fws%2Frepo%2Fdocs%2Fimg%2Fflow.png",
    );
    expect(
      resolveMarkdownImageUrl(curFile, "../src/index.ts", wsRoot, "http://127.0.0.1:4321"),
    ).toBeUndefined();

    // Outline heading index lookup accounts for frontmatter offset
    const symbols = [
      {
        name: "comment-in-fm",
        kind: 15 as const,
        range: { start: { line: 2, character: 0 }, end: { line: 2, character: 10 } },
        selectionRange: { start: { line: 2, character: 0 }, end: { line: 2, character: 10 } },
        children: [],
      },
      {
        name: "Intro",
        kind: 15 as const,
        range: { start: { line: 6, character: 2 }, end: { line: 6, character: 7 } },
        selectionRange: { start: { line: 6, character: 2 }, end: { line: 6, character: 7 } },
        children: [
          {
            name: "Details",
            kind: 15 as const,
            range: { start: { line: 8, character: 3 }, end: { line: 8, character: 10 } },
            selectionRange: { start: { line: 8, character: 3 }, end: { line: 8, character: 10 } },
            children: [],
          },
        ],
      },
    ];
    expect(findHeadingIndexForLine(symbols, 6, split.bodyStartLine)).toBe(0);
    expect(findHeadingIndexForLine(symbols, 7, split.bodyStartLine)).toBe(0);
    expect(findHeadingIndexForLine(symbols, 8, split.bodyStartLine)).toBe(1);

    // Store defaults to preview and toggles cleanly between preview / split / source
    const store = new CodeBrowserStore({ initialRoot: "/ws/repo" });
    expect(store.getSnapshot().markdownViewMode).toBe("preview");
    store.toggleMarkdownPreview();
    expect(store.getSnapshot().markdownViewMode).toBe("source");
    store.setMarkdownViewMode("split");
    expect(store.getSnapshot().markdownViewMode).toBe("split");
    store.toggleMarkdownPreview();
    expect(store.getSnapshot().markdownViewMode).toBe("preview");
    store.dispose();
  });
});
