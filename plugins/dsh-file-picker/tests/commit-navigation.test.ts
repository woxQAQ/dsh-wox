import { describe, expect, it } from "bun:test";
import type { ReferenceInsert, SessionInput } from "@deepseek-ai/dsh-client-ui-conversation/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import { FilePickerController } from "../src/client/controller.ts";
import { waitForParent } from "../src/client/navigation.ts";
import type { FilePickerEntry, FilePickerListing } from "../src/shared.ts";

const image: FilePickerEntry = {
  kind: "file",
  name: "a.png",
  path: "/a.png",
  hidden: false,
  mediaType: "image/png",
};
const text: FilePickerEntry = { kind: "file", name: "b.txt", path: "/b.txt", hidden: false };

function setup(deliver: () => boolean = () => true) {
  const read = Promise.withResolvers<File>();
  const refs: string[] = [];
  let deliveries = 0;
  const input = {
    focus() {},
    addReferences(batch: readonly ReferenceInsert[]) {
      refs.push(...batch.map(({ ref }) => ref));
      return true;
    },
  } as unknown as SessionInput;
  const controller = new FilePickerController({
    resolveWorkspacePath: () => undefined,
    resolveSessionInput: () => input,
    readImageFile: () => read.promise,
    deliverFiles: () => {
      deliveries++;
      return deliver();
    },
    t: (key) => key,
  });
  const open = () => {
    controller.open({
      sessionId: "test" as SessionId,
      fileInput: {} as HTMLInputElement,
      imagesOnly: false,
      workspacePath: undefined,
    });
    const request = controller.getSnapshot();
    if (request?.kind !== "composer") throw new Error("Expected composer");
    return request;
  };
  return {
    controller,
    open,
    refs,
    deliveries: () => deliveries,
    finish: () => read.resolve(new File([], image.name)),
  };
}

describe("composer commit lifetime", () => {
  it("keeps a replacement directory request usable after an old image read completes", async () => {
    const { controller, open, refs, deliveries, finish } = setup();
    const request = open();
    const pending = controller.commit(request, [image, text]);
    const directory = controller.pickDirectory();
    const next = controller.getSnapshot();
    if (next?.kind !== "directory") throw new Error("Expected directory");
    controller.close(request);
    finish();
    expect((await pending).ok).toBe(false);
    expect(refs).toEqual([]);
    expect(deliveries()).toBe(0);
    expect(controller.getSnapshot()).toBe(next);
    controller.commitDirectory(next, "/chosen");
    expect(await directory).toBe("/chosen");
  });

  it("leaves a new request opened by a synchronous change handler intact", async () => {
    const { controller, open, finish } = setup(() => {
      void controller.pickDirectory();
      return true;
    });
    finish();
    await controller.commit(open(), [image]);
    expect(controller.getSnapshot()?.kind).toBe("directory");
    controller.close();
  });

  it("skips completed references on retry and permits them again on reopening", async () => {
    let ready = false;
    const { controller, open, refs, deliveries, finish } = setup(() => ready);
    const request = open();
    finish();
    expect((await controller.commit(request, [image, text])).ok).toBe(false);
    ready = true;
    expect((await controller.commit(request, [image, text, { ...text, path: "/c.txt" }])).ok).toBe(
      true,
    );
    expect(deliveries()).toBe(2);
    expect(refs).toEqual(["@/b.txt", "@/c.txt"]);
    await controller.commit(open(), [text]);
    expect(refs).toEqual(["@/b.txt", "@/c.txt", "@/b.txt"]);
  });

  it("ignores completed reads after cancellation even if the transport ignores abort", async () => {
    const { controller, open, refs, deliveries, finish } = setup();
    const abort = new AbortController();
    const pending = controller.commit(open(), [image, text], abort.signal);
    abort.abort();
    finish();
    expect((await pending).ok).toBe(false);
    expect(refs).toEqual([]);
    expect(deliveries()).toBe(0);
  });
});

describe("parent directory lookup", () => {
  const parent: FilePickerListing = {
    path: "/",
    home: "/",
    separator: "/",
    entries: [],
    crumbs: [],
    truncated: false,
  };

  it("aborts on timeout and ignores a late parent", async () => {
    const scan = Promise.withResolvers<FilePickerListing>();
    const controller = new AbortController();
    const result = waitForParent(scan.promise, controller, 0);
    expect(await result).toBeNull();
    expect(controller.signal.aborted).toBe(true);
    scan.resolve(parent);
    expect(await result).toBeNull();
  });

  it("clears the timeout after success", async () => {
    const controller = new AbortController();
    expect(await waitForParent(Promise.resolve(parent), controller, 0)).toBe(parent);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(controller.signal.aborted).toBe(false);
  });

  it("settles immediately when navigation is superseded", async () => {
    const controller = new AbortController();
    const pending = waitForParent(new Promise(() => {}), controller, 60000);
    controller.abort();
    expect(await pending).toBeNull();
  });
});
