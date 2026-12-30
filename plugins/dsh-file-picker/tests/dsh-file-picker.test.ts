/**
 * Behavioral tests for `dsh-file-picker`:
 * 1. Host HTTP endpoints (`/api/file-picker.list` and `/api/file-picker.read`)
 *    exercised against a real temporary filesystem tree (directories, files,
 *    hidden entries, symlinks, magic-byte MIME sniffing, truncation, size caps,
 *    path validation, and abort propagation).
 * 2. Composer `<input type="file">` interception and end-to-end mixed commit
 *    workflow (images delivered to the composer input; non-image files and
 *    directories inserted as `@path` reference chips; `imagesOnly` enforcement;
 *    clean teardown restoring native dialog behavior).
 * 3. Host Cordis `apply()` registration lifecycle and built client bundle audit.
 */

import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReferenceInsert, SessionInput } from "@deepseek-ai/dsh-client-ui-conversation/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import {
  apply as applyHost,
  DEFAULT_MAX_ENTRIES,
  DEFAULT_MAX_READ_BYTES,
  FILE_PICKER_LIST_PATH,
  FILE_PICKER_READ_PATH,
  handleListRequest,
  handleReadRequest,
  type Config,
  type FilePickerListing,
} from "../src/index.ts";
import { fetchHostDirectory, fetchHostImageFile } from "../src/client/api.ts";
import { FilePickerController } from "../src/client/controller.ts";
import { en, formatMessage, type FilePickerLocaleKey } from "../src/client/locales.ts";

const PLUGIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Minimal valid 1x1 PNG header bytes (8-byte PNG signature + IHDR stub).
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

const tempDirs: string[] = [];

function makeTempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-file-picker-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function defaultConfig(overrides: Partial<Config> = {}): Config {
  return {
    maxEntries: overrides.maxEntries ?? DEFAULT_MAX_ENTRIES,
    maxReadBytes: overrides.maxReadBytes ?? DEFAULT_MAX_READ_BYTES,
  };
}

function translate(key: FilePickerLocaleKey, params?: Record<string, string | number>): string {
  return formatMessage(en[key], params);
}

interface FakeEvent {
  readonly target: EventTarget | null;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopImmediatePropagation(): void;
}

function createFakeCard() {
  const captureListeners = new Set<(event: Event) => void>();
  const contained = new Set<unknown>();
  const card = {
    addEventListener(type: string, listener: (event: Event) => void, capture?: boolean) {
      if (type === "click" && capture === true) captureListeners.add(listener);
    },
    removeEventListener(type: string, listener: (event: Event) => void, capture?: boolean) {
      if (type === "click" && capture === true) captureListeners.delete(listener);
    },
    contains(node: unknown): boolean {
      return contained.has(node);
    },
  } as unknown as Element;

  function dispatchClick(target: EventTarget): FakeEvent {
    const event: FakeEvent = {
      target,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopImmediatePropagation() {
        this.propagationStopped = true;
      },
    };
    for (const listener of captureListeners) {
      listener(event as unknown as Event);
      if (event.propagationStopped) break;
    }
    return event;
  }

  return { card, contained, dispatchClick, listenerCount: () => captureListeners.size };
}

function createFakeFileInput(
  options: { accept?: string; disabled?: boolean } = {},
): HTMLInputElement {
  return {
    tagName: "INPUT",
    type: "file",
    accept: options.accept ?? "",
    disabled: options.disabled ?? false,
    isConnected: true,
  } as unknown as HTMLInputElement;
}

describe("dsh-file-picker Host HTTP routes", () => {
  it("lists directories before files, flags hidden entries, follows valid symlinks, and skips broken links", async () => {
    const root = makeTempWorkspace();
    mkdirSync(join(root, "src"));
    mkdirSync(join(root, ".git"));
    mkdirSync(join(root, "target-dir"));
    writeFileSync(join(root, "README.md"), "# hello\n");
    writeFileSync(join(root, ".env"), "SECRET=1\n");
    writeFileSync(join(root, "Screenshot.PNG"), PNG_BYTES);
    symlinkSync(join(root, "target-dir"), join(root, "link-dir"));
    symlinkSync(join(root, "README.md"), join(root, "link-readme.md"));
    symlinkSync(join(root, "does-not-exist"), join(root, "broken-link"));

    const response = await handleListRequest(
      defaultConfig(),
      new Request(`http://127.0.0.1${FILE_PICKER_LIST_PATH}?path=${encodeURIComponent(root)}`),
    );
    expect(response.status).toBe(200);
    const listing = (await response.json()) as FilePickerListing;

    expect(listing.path).toBe(root);
    expect(listing.truncated).toBe(false);
    expect(listing.crumbs.at(-1)?.path).toBe(root);

    // Directories first (alphabetical), then regular files (alphabetical), broken symlink omitted.
    const names = listing.entries.map((e) => `${e.kind}:${e.name}`);
    expect(names).toEqual([
      "directory:.git",
      "directory:link-dir",
      "directory:src",
      "directory:target-dir",
      "file:.env",
      "file:link-readme.md",
      "file:README.md",
      "file:Screenshot.PNG",
    ]);

    const gitDir = listing.entries.find((e) => e.name === ".git");
    const envFile = listing.entries.find((e) => e.name === ".env");
    const pngFile = listing.entries.find((e) => e.name === "Screenshot.PNG");
    const readme = listing.entries.find((e) => e.name === "README.md");

    expect(gitDir?.hidden).toBe(true);
    expect(envFile?.hidden).toBe(true);
    expect(pngFile?.mediaType).toBe("image/png");
    expect(pngFile?.size).toBe(PNG_BYTES.byteLength);
    expect(readme?.mediaType).toBeUndefined();
    expect(readme?.size).toBe(8);
  });

  it("enforces maxEntries truncation and rejects non-fully-qualified paths", async () => {
    const root = makeTempWorkspace();
    for (let i = 0; i < 6; i += 1) {
      writeFileSync(join(root, `file-${i}.txt`), `body-${i}`);
    }

    const capped = await handleListRequest(
      defaultConfig({ maxEntries: 3 }),
      new Request(`http://127.0.0.1${FILE_PICKER_LIST_PATH}?path=${encodeURIComponent(root)}`),
    );
    expect(capped.status).toBe(200);
    const payload = (await capped.json()) as FilePickerListing;
    expect(payload.entries.length).toBe(3);
    expect(payload.truncated).toBe(true);

    const relative = await handleListRequest(
      defaultConfig(),
      new Request(`http://127.0.0.1${FILE_PICKER_LIST_PATH}?path=relative/dir`),
    );
    expect(relative.status).toBe(400);
  });

  it("rejects embedded NULs before listing or reading paths", async () => {
    const path = encodeURIComponent(join(makeTempWorkspace(), "bad\0path"));
    for (const [route, handle] of [
      [FILE_PICKER_LIST_PATH, handleListRequest],
      [FILE_PICKER_READ_PATH, handleReadRequest],
    ] as const) {
      const res = await handle(
        defaultConfig(),
        new Request(`http://localhost${route}?path=${path}`),
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: "invalid-path" });
    }
  });

  it("reads image bytes with magic-byte MIME sniffing and enforces file-type and size guards", async () => {
    const root = makeTempWorkspace();
    const subdir = join(root, "docs");
    mkdirSync(subdir);
    const jpgPath = join(root, "photo.jpg");
    const misnamedPng = join(root, "snapshot.bin");
    const oversized = join(root, "huge.png");

    writeFileSync(jpgPath, JPEG_BYTES);
    writeFileSync(misnamedPng, PNG_BYTES);
    writeFileSync(oversized, new Uint8Array(2048));

    const jpgRes = await handleReadRequest(
      defaultConfig(),
      new Request(`http://127.0.0.1${FILE_PICKER_READ_PATH}?path=${encodeURIComponent(jpgPath)}`),
    );
    expect(jpgRes.status).toBe(200);
    expect(jpgRes.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await jpgRes.arrayBuffer())).toEqual(JPEG_BYTES);

    // Magic bytes override unknown extension.
    const sniffedRes = await handleReadRequest(
      defaultConfig(),
      new Request(
        `http://127.0.0.1${FILE_PICKER_READ_PATH}?path=${encodeURIComponent(misnamedPng)}`,
      ),
    );
    expect(sniffedRes.status).toBe(200);
    expect(sniffedRes.headers.get("content-type")).toBe("image/png");

    // Reject directories, missing paths, and oversized files.
    const dirRes = await handleReadRequest(
      defaultConfig(),
      new Request(`http://127.0.0.1${FILE_PICKER_READ_PATH}?path=${encodeURIComponent(subdir)}`),
    );
    expect(dirRes.status).toBe(400);
    expect(await dirRes.json()).toMatchObject({ code: "not-a-file" });

    const missing = await handleReadRequest(
      defaultConfig(),
      new Request(
        `http://localhost${FILE_PICKER_READ_PATH}?path=${encodeURIComponent(join(root, "missing"))}`,
      ),
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "unreadable" });

    const missingParam = await handleReadRequest(
      defaultConfig(),
      new Request(`http://127.0.0.1${FILE_PICKER_READ_PATH}`),
    );
    expect(missingParam.status).toBe(400);

    const tooBig = await handleReadRequest(
      defaultConfig({ maxReadBytes: 1024 }),
      new Request(`http://127.0.0.1${FILE_PICKER_READ_PATH}?path=${encodeURIComponent(oversized)}`),
    );
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toMatchObject({ code: "too-large" });

    const exact = await handleReadRequest(
      defaultConfig({ maxReadBytes: 2048 }),
      new Request(`http://localhost${FILE_PICKER_READ_PATH}?path=${encodeURIComponent(oversized)}`),
    );
    expect(exact.status).toBe(200);
    expect((await exact.arrayBuffer()).byteLength).toBe(2048);
  });
});

describe("dsh-file-picker composer interception and commit flow", () => {
  it("intercepts composer file input clicks, commits images to input and non-images as @path references, and restores native clicks on detach", async () => {
    const root = makeTempWorkspace();
    const folderPath = join(root, "my docs");
    const codePath = join(root, "hello world.ts");
    const imgPath = join(root, "diagram.png");
    mkdirSync(folderPath);
    writeFileSync(codePath, "export const ok = true\n");
    writeFileSync(imgPath, PNG_BYTES);

    const sessionId = "session-1" as SessionId;
    const insertedReferences: ReferenceInsert[][] = [];
    let focusCount = 0;
    const deliveredBatches: File[][] = [];

    const fakeSessionInput = {
      focus() {
        focusCount += 1;
      },
      addReferences(refs: readonly ReferenceInsert[]) {
        insertedReferences.push([...refs]);
        return true;
      },
    } as unknown as SessionInput;

    const hostFetch = async (input: string, init?: RequestInit): Promise<Response> => {
      const req = new Request(`http://127.0.0.1/${input}`, init);
      if (input.startsWith("api/file-picker.list")) return handleListRequest(defaultConfig(), req);
      if (input.startsWith("api/file-picker.read")) return handleReadRequest(defaultConfig(), req);
      return new Response("not found", { status: 404 });
    };

    const controller = new FilePickerController({
      resolveWorkspacePath: () => root,
      resolveSessionInput: (id) => (id === sessionId ? fakeSessionInput : undefined),
      listDirectory: (path, signal) => fetchHostDirectory(path, signal, hostFetch),
      readImageFile: (entry, signal) => fetchHostImageFile(entry, signal, hostFetch),
      deliverFiles: (_input, files) => {
        deliveredBatches.push([...files]);
        return true;
      },
      t: translate,
    });

    const { card, contained, dispatchClick } = createFakeCard();
    const fileInput = createFakeFileInput();
    const plainButton = { tagName: "BUTTON", type: "button" } as unknown as EventTarget;
    contained.add(fileInput);

    const detach = controller.attachComposerCard(card, sessionId);

    // Non-file controls in the composer card remain untouched.
    const buttonClick = dispatchClick(plainButton);
    expect(buttonClick.defaultPrevented).toBe(false);
    expect(controller.getSnapshot()).toBeNull();

    // Clicking the hidden `<input type="file">` cancels the OS picker and opens the built-in modal.
    const fileClick = dispatchClick(fileInput as unknown as EventTarget);
    expect(fileClick.defaultPrevented).toBe(true);
    expect(fileClick.propagationStopped).toBe(true);

    const active = controller.getSnapshot();
    expect(active).not.toBeNull();
    expect(active!.kind).toBe("composer");
    if (active!.kind !== "composer") throw new Error("Expected composer request");
    expect(active!.sessionId).toBe(sessionId);
    expect(active!.imagesOnly).toBe(false);
    expect(active!.workspacePath).toBe(root);

    // Browse the workspace via the real Host endpoint and select a mixed set (image + file + directory).
    const listing = await controller.listDirectory(active!.workspacePath);
    const selected = listing.entries.filter(
      (e) => e.name === "diagram.png" || e.name === "hello world.ts" || e.name === "my docs",
    );
    expect(selected.length).toBe(3);

    const result = await controller.commit(active, selected);
    expect(result).toEqual({ ok: true });
    expect(controller.getSnapshot()).toBeNull();

    // Image went through the native `<input type="file">` delivery path with exact bytes & MIME.
    expect(deliveredBatches.length).toBe(1);
    expect(deliveredBatches[0]!.length).toBe(1);
    expect(deliveredBatches[0]![0]!.name).toBe("diagram.png");
    expect(deliveredBatches[0]![0]!.type).toBe("image/png");
    expect(new Uint8Array(await deliveredBatches[0]![0]!.arrayBuffer())).toEqual(PNG_BYTES);

    // Non-image file and directory inserted as properly quoted completed `@path` reference chips.
    expect(insertedReferences.length).toBe(1);
    expect(insertedReferences[0]).toEqual([
      {
        source: "reference",
        ref: `@"${folderPath}/"`,
        label: "my docs/",
        appearance: "folder",
        clipboardText: `@"${folderPath}/"`,
      },
      {
        source: "reference",
        ref: `@"${codePath}"`,
        label: "hello world.ts",
        appearance: "file",
        clipboardText: `@"${codePath}"`,
      },
    ]);
    expect(focusCount).toBeGreaterThanOrEqual(2);

    // Detaching restores native `<input type="file">` click behavior.
    detach();
    const afterDetach = dispatchClick(fileInput as unknown as EventTarget);
    expect(afterDetach.defaultPrevented).toBe(false);
    expect(controller.getSnapshot()).toBeNull();
  });

  it("enforces imagesOnly mode for continuable subagent composers", async () => {
    const root = makeTempWorkspace();
    const sessionId = "subagent-1" as SessionId;
    const controller = new FilePickerController({
      resolveWorkspacePath: () => root,
      resolveSessionInput: () => undefined,
      deliverFiles: () => true,
      t: translate,
    });

    const { card, contained, dispatchClick } = createFakeCard();
    const imageOnlyInput = createFakeFileInput({
      accept: "image/png,image/jpeg,image/webp,image/gif",
    });
    contained.add(imageOnlyInput);

    const detach = controller.attachComposerCard(card, sessionId);
    dispatchClick(imageOnlyInput as unknown as EventTarget);

    const req = controller.getSnapshot();
    expect(req?.kind).toBe("composer");
    if (req?.kind !== "composer") throw new Error("Expected composer request");
    expect(req.imagesOnly).toBe(true);

    const rejected = await controller.commit(req, [
      { name: "notes.md", path: join(root, "notes.md"), kind: "file", hidden: false, size: 12 },
    ]);
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toBe(en.imagesOnlyHint);
    expect(controller.getSnapshot()).toBe(req);

    detach();
  });

  it("supports directory-selection mode via pickDirectory() and resolves path or null cleanly", async () => {
    const root = makeTempWorkspace();
    const targetDir = join(root, "packages");
    mkdirSync(targetDir);

    const controller = new FilePickerController({
      resolveWorkspacePath: () => root,
      resolveSessionInput: () => undefined,
      t: translate,
    });

    const pickedPromise = controller.pickDirectory({ initialPath: root, title: "Open Workspace" });
    const active = controller.getSnapshot();
    expect(active?.kind).toBe("directory");
    if (active?.kind !== "directory") throw new Error("Expected directory request");
    expect(active.initialPath).toBe(root);
    expect(active.title).toBe("Open Workspace");

    const commitRes = controller.commitDirectory(active, targetDir);
    expect(commitRes).toEqual({ ok: true });
    expect(await pickedPromise).toBe(targetDir);
    expect(controller.getSnapshot()).toBeNull();

    // Cancelling resolves cleanly to null.
    const cancelledPromise = controller.pickDirectory({ initialPath: root });
    controller.close();
    expect(await cancelledPromise).toBeNull();
  });
});

describe("dsh-file-picker Host plugin lifecycle and client bundle", () => {
  it("registers authenticated Host routes on apply and tears them down cleanly on dispose", () => {
    const registeredPaths: string[] = [];
    const disposedPaths: string[] = [];
    let settingsConfigured = false;
    const cleanups: Array<() => void> = [];

    const fakeCtx = {
      fiber: {},
      inject(services: string[], callback: (child: unknown) => void) {
        if (services.includes("settings")) {
          callback({
            settings: {
              configure(opts: { auto?: boolean }) {
                if (opts.auto === false) settingsConfigured = true;
                return () => {};
              },
            },
            effect(fn: () => () => void) {
              cleanups.push(fn());
            },
          });
        }
        if (services.includes("connection")) {
          callback({
            connection: {
              fetch: {
                register(route: { path: string }) {
                  registeredPaths.push(route.path);
                  return () => {
                    disposedPaths.push(route.path);
                  };
                },
              },
            },
            effect(fn: () => () => void) {
              cleanups.push(fn());
            },
          });
        }
      },
    };

    applyHost(fakeCtx as never, defaultConfig());
    expect(settingsConfigured).toBe(true);
    expect(registeredPaths).toEqual([FILE_PICKER_LIST_PATH, FILE_PICKER_READ_PATH]);

    for (const cleanup of cleanups) cleanup();
    expect(disposedPaths).toEqual([FILE_PICKER_LIST_PATH, FILE_PICKER_READ_PATH]);
  });

  it("ships a self-contained client.js bundle with stylesheets and no unbundled internal requires", () => {
    const clientJs = readFileSync(join(PLUGIN_ROOT, "lib", "client.js"), "utf8");
    expect(clientJs).toContain('id: "dsh-file-picker"');
    expect(clientJs).toContain(".dsh-fp-dialog");

    const requires = [...clientJs.matchAll(/require\("([^"]+)"\)/gu)].map((match) => match[1]);
    for (const specifier of requires) {
      expect([
        "react",
        "react/jsx-runtime",
        "@deepseek-ai/dsh-client-ui-primitives/client",
      ]).toContain(specifier!);
    }
  });
});
