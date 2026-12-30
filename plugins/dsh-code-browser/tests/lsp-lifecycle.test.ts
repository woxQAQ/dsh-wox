import { expect, it } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { StdioLspClient } from "../src/lsp/client.ts";
import { JsonRpcConnection } from "../src/lsp/jsonrpc.ts";
import { LspManager } from "../src/lsp/manager.ts";
import { BUILTIN_LSP_SPECS } from "../src/lsp/presets.ts";
import { DEFAULT_MAX_FILE_BYTES } from "../src/shared.ts";

const script = String.raw`
import { appendFileSync } from "node:fs";
import { JsonRpcConnection } from ${JSON.stringify(new URL("../src/lsp/jsonrpc.ts", import.meta.url).href)};
let finishHover;
const record = (method, params) => {
  if (method === "textDocument/didClose" && params.textDocument.uri.endsWith("/busy.ts")) {
    appendFileSync("events", "closed busy document\n");
  }
  appendFileSync("events", method + (params?.textDocument?.version ?? "") + "\n");
};
new JsonRpcConnection({
  input: process.stdin, output: process.stdout,
  onNotification: record,
  onServerRequest(method, params) {
    record(method, params);
    if (method === "initialize") return { capabilities: { workspaceSymbolProvider: true, hoverProvider: true } };
    if (method === "textDocument/hover") return new Promise(resolve => { finishHover = resolve; });
    if (method === "workspace/symbol") finishHover?.(null);
    return [];
  },
});
`;

const server = {
  spec: BUILTIN_LSP_SPECS[0]!,
  command: process.execPath,
  binaryPath: process.execPath,
  args: ["-e", script],
  available: true,
};

async function withClient(check: (client: StdioLspClient, root: string) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), "browser-lsp-"));
  const client = new StdioLspClient(server, root);
  try {
    await check(client, root);
  } finally {
    await client.dispose();
    rmSync(root, { recursive: true, force: true });
  }
}

it("cancels individual startup waiters without canceling initialize", async () => {
  await withClient(async (client, root) => {
    const first = new AbortController();
    const other = new AbortController();
    const started = client.ensureStarted(first.signal).catch((err) => err.message);
    const waiting = client.ensureStarted(other.signal).catch((err) => err.message);
    const survivor = client.ensureStarted();
    first.abort(new Error("first canceled"));
    other.abort(new Error("other canceled"));
    expect(await Promise.all([started, waiting, survivor])).toEqual([
      "first canceled",
      "other canceled",
      undefined,
    ]);
    await client.workspaceSymbols("", root);
    expect(readFileSync(join(root, "events"), "utf8").trim().split("\n")).toEqual([
      "initialize",
      "initialized",
      "workspace/symbol",
    ]);
  });
});

it("does not open oversized documents and can retry after they shrink", async () => {
  await withClient(async (client, root) => {
    const path = join(root, "large.ts");
    writeFileSync(path, Buffer.alloc(DEFAULT_MAX_FILE_BYTES + 1));
    await expect(client.syncDocument(path, "typescript")).rejects.toThrow("size cap");
    expect(client.openDocumentCount).toBe(0);
    writeFileSync(path, "const ok = true;");
    await client.syncDocument(path, "typescript");
    expect(client.openDocumentCount).toBe(1);
  });
});

it("serializes concurrent opens and reopens after a file change", async () => {
  await withClient(async (client, root) => {
    const path = join(root, "example.ts");
    const sync = () =>
      Promise.all(Array.from({ length: 12 }, () => client.syncDocument(path, "typescript")));
    writeFileSync(path, "let a;");
    await sync();
    writeFileSync(path, "let a = 1;");
    await sync();
    await client.workspaceSymbols("", root);
    expect(readFileSync(join(root, "events"), "utf8").trim().split("\n")).toEqual([
      "initialize",
      "initialized",
      "textDocument/didOpen1",
      "textDocument/didClose",
      "textDocument/didOpen2",
      "workspace/symbol",
    ]);
    expect(client.openDocumentCount).toBe(1);
  });
});

it("closes the least recently used document and reopens it on demand", async () => {
  await withClient(async (client, root) => {
    const open = (index: number) => client.syncDocument(join(root, `${index}.ts`), "typescript");
    for (let i = 0; i <= 32; i++) writeFileSync(join(root, `${i}.ts`), "let a;");
    for (let i = 0; i < 32; i++) await open(i);
    await open(0);
    await open(32);
    await open(0);
    await open(1);
    await client.workspaceSymbols("", root);
    expect(client.openDocumentCount).toBe(32);
    const log = readFileSync(join(root, "events"), "utf8");
    expect(log.match(/didOpen/g)).toHaveLength(34);
    expect(log.match(/didClose/g)).toHaveLength(2);
  });
});

it("does not evict a document during a pending hover", async () => {
  await withClient(async (client, root) => {
    const busy = join(root, "busy.ts");
    writeFileSync(busy, "let a;");
    await client.syncDocument(busy, "typescript");
    const pending = client.hover(busy, "typescript", { line: 0, character: 0 });
    for (let i = 0; i < 33; i++) {
      const path = join(root, `${i}.ts`);
      writeFileSync(path, "let a;");
      await client.syncDocument(path, "typescript");
    }
    await client.workspaceSymbols("", root);
    await pending;
    const log = readFileSync(join(root, "events"), "utf8");
    expect(log).toContain("textDocument/hover");
    expect(log).toContain("textDocument/didClose");
    expect(log).not.toContain("closed busy document");
  });
});

it("prevents a pending startup from spawning after disposal", async () => {
  await withClient(async (client) => {
    const startup = client.ensureStarted();
    const disposed = client.dispose();
    expect(client.dispose()).toBe(disposed);
    await expect(startup).rejects.toThrow("disposed");
    await disposed;
    await expect(client.ensureStarted()).rejects.toThrow("disposed");
  });
});

it("closes an in-flight initialize before disposal returns", async () => {
  await withClient(async (client) => {
    const startup = client.ensureStarted().catch((err) => err);
    await Promise.resolve();
    expect(client.currentState).toBe("starting");
    await client.dispose();
    expect(await startup).toBeInstanceOf(Error);
    expect(client.currentState).not.toBe("ready");
  });
});

it("prevents pooled client acquisition after disposal", async () => {
  const manager = new LspManager();
  await manager.dispose();
  expect(() => manager.acquireClient(server, process.cwd(), import.meta.path)).toThrow("disposed");
});

it("rejects every pending request on EPIPE and tolerates a late error event", async () => {
  const output = new PassThrough();
  const rpc = new JsonRpcConnection({ input: new PassThrough(), output });
  const pending = [rpc.sendRequest("a", {}, 5000), rpc.sendRequest("b", {}, 5000)];
  output.emit("error", new Error("EPIPE"));
  output.emit("error", new Error("late EPIPE"));
  expect(rpc.isClosed).toBe(true);
  await Promise.all(pending.map((request) => expect(request).rejects.toThrow("EPIPE")));
});

it("closes on asynchronous write callback failures", async () => {
  const output = new Writable({
    write(_chunk, _encoding, callback) {
      queueMicrotask(() => callback(new Error("write failed")));
    },
  });
  const rpc = new JsonRpcConnection({ input: new PassThrough(), output });
  await expect(rpc.sendRequest("initialize", {}, 5000)).rejects.toThrow("write failed");
  expect(rpc.isClosed).toBe(true);
});
