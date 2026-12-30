import { expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { readBoundedFile } from "../../_shared/fs.ts";
import {
  Config,
  handleFileRequest,
  handleRawRequest,
  handleSearchFilesRequest,
  handleSearchTextRequest,
  handleTreeRequest,
  listBrowserDirectory,
  readBrowserFile,
  readBrowserRawFile,
  searchWorkspaceFiles,
  searchWorkspaceText,
} from "../src/index.ts";

const config = Config({});
const root = join(import.meta.dir, "..");
const path = join(root, "icon.svg");
const url = `http://localhost/?${new URLSearchParams({ root, path, query: "svg" })}`;

for (const handler of [
  handleTreeRequest,
  handleFileRequest,
  handleRawRequest,
  handleSearchFilesRequest,
  handleSearchTextRequest,
]) {
  it(`${handler.name} returns an empty 499 when cancelled during I/O`, async () => {
    const controller = new AbortController();
    const target = new URL(url);
    if (handler === handleTreeRequest) target.searchParams.delete("path");
    const request = new Request(target, { signal: controller.signal });
    const pending = handler(config, request);
    controller.abort();
    const response = await pending;
    expect(response.status).toBe(499);
    expect(await response.text()).toBe("");
  });
}

it("rejects cancelled filesystem operations with the original reason", async () => {
  const signal = AbortSignal.abort(new Error("cancelled"));
  const options = { root, signal };
  for (const run of [
    () => listBrowserDirectory(options),
    () => readBrowserFile({ ...options, path }),
    () => readBrowserRawFile(path, undefined, signal),
    () => searchWorkspaceFiles({ ...options, query: "svg" }),
    () => searchWorkspaceText({ ...options, query: "" }),
  ]) {
    await expect(run()).rejects.toBe(signal.reason);
  }
});

it("rejects overflow even when stat underestimated the file size", async () => {
  const expected = await readFile(path);
  expect(await readBoundedFile(path, 0, expected.length)).toEqual(expected);
  expect(await readBoundedFile(path, 0, expected.length - 1)).toBeUndefined();
});

it("reports oversized documents as metadata and raw files as HTTP 413", async () => {
  const target = new URL(url);
  target.searchParams.set("path", join(root, "src", "fs.ts"));
  const capped = { ...config, maxFileBytes: 1024 };
  const doc = await handleFileRequest(capped, new Request(target));
  expect(doc.status).toBe(200);
  expect(await doc.json()).toMatchObject({ kind: "too-large", relativePath: "src/fs.ts" });
  const raw = await handleRawRequest(capped, new Request(target));
  expect(raw.status).toBe(413);
  expect(await raw.json()).toMatchObject({ code: "too-large" });
});

it("sandboxes raw SVG documents and preserves their bytes", async () => {
  const response = await handleRawRequest(config, new Request(url));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/svg+xml");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  const directives = response.headers
    .get("content-security-policy")
    ?.split(";")
    .map((s) => s.trim());
  expect(directives).toContain("sandbox");
  expect(directives).toContain("default-src 'none'");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(await readFile(path));
});

it("leaves non-SVG raw responses unchanged", async () => {
  const target = new URL(url);
  target.searchParams.set("path", join(root, "package.json"));
  const response = await handleRawRequest(config, new Request(target));
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/octet-stream");
  expect(response.headers.get("content-security-policy")).toBeNull();
});
