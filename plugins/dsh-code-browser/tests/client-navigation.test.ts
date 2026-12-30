import { afterEach, expect, it } from "bun:test";
import { CODE_BROWSER_TREE_ROUTE } from "../src/shared.ts";
import { CodeBrowserStore } from "../src/client/state.ts";
import {
  panelShortcutKey,
  movePickerSelection,
  visiblePickerItems,
} from "../src/client/keyboard.ts";

const path = "/shared/file.ts";
const position = { line: 0, character: 0 };
const file = (name: string, kind = "binary") => ({
  path,
  name,
  kind,
  relativePath: name,
  external: true,
});
const symbols = (name: string) => ({
  action: "documentSymbols",
  symbols: [{ name }],
  source: "lsp",
});
const stores: CodeBrowserStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.dispose();
});

function setup() {
  const requests: Array<(body: unknown, status?: number) => void> = [];
  const store = new CodeBrowserStore({
    initialRoot: "/a",
    doFetch: async (input, init) => {
      const url = new URL(input, "http://localhost");
      if (url.pathname === `/${CODE_BROWSER_TREE_ROUTE}`) {
        return Response.json({ root: url.searchParams.get("root"), entries: [], truncated: false });
      }
      if (init?.body && JSON.parse(String(init.body)).action === "status") {
        return Response.json({ action: "status", servers: [] });
      }
      return new Promise<Response>((resolve) => {
        requests.push((body, status = 200) => resolve(Response.json(body, { status })));
      });
    },
  });
  stores.push(store);
  const references = (label: string) =>
    store.runLocationNavigation("references", path, position, label, "missing");
  return { store, requests, references };
}

it("discards both late file success and failure after reload or close/reopen", async () => {
  const { store, requests } = setup();
  const old = store.openFile(path);
  store.closeTab(path);
  const reopened = store.openFile(path);
  const latest = store.openFile(path, { forceReload: true });
  requests[2]!(file("latest"));
  await latest;
  requests[1]!({ message: "failed" }, 500);
  requests[0]!(file("old", "text"));
  await Promise.all([old, reopened]);
  expect(store.getSnapshot().tabs[0]?.doc?.name).toBe("latest");
  expect(store.getSnapshot().tabs[0]?.error).toBeUndefined();
  expect(requests).toHaveLength(3);
});

it("ignores prior workspace responses even after returning to the same root and path", async () => {
  const { store, requests, references } = setup();
  const open = store.openFile(path);
  requests[0]!(file("first"));
  await open;
  const outline = store.loadDocumentSymbols(path);
  const refs = references("old");
  const reload = store.openFile(path, { forceReload: true });
  await store.setRoot("/b");
  expect(store.getSnapshot().referencesLoading).toBe(false);
  await store.setRoot("/a");
  const fresh = store.openFile(path);
  requests[4]!(file("new"));
  await fresh;
  const before = store.getSnapshot();
  requests[1]!(symbols("old"));
  requests[2]!({ action: "references", locations: [{ path }] });
  requests[3]!(file("old", "text"));
  await Promise.all([outline, refs, reload]);
  expect(store.getSnapshot()).toBe(before);
  expect(requests).toHaveLength(5);
});

it("keeps the latest outline and ignores stale symbol failures during loading", async () => {
  const { store, requests } = setup();
  const open = store.openFile(path);
  requests[0]!(file("current", "text"));
  await open;
  const first = store.loadDocumentSymbols(path);
  const second = store.loadDocumentSymbols(path);
  const latest = store.loadDocumentSymbols(path);
  requests[2]!({}, 500);
  await first;
  expect(store.getSnapshot().tabs[0]?.symbolsLoading).toBe(true);
  requests[4]!(symbols("new"));
  await latest;
  requests[3]!(symbols("old"));
  await second;
  expect(store.getSnapshot().tabs[0]?.symbols[0]?.name).toBe("new");
});

it("keeps references, label and loading state owned by the last navigation", async () => {
  const { store, requests, references } = setup();
  const old = references("first");
  const failed = references("second");
  const latest = references("latest");
  requests[1]!({}, 500);
  await failed;
  expect(store.getSnapshot().referencesLoading).toBe(true);
  expect(store.getSnapshot().toast).toBeNull();
  requests[2]!({ action: "references", locations: [{ path }] });
  await latest;
  requests[0]!({ action: "references", locations: [] });
  await old;
  expect(store.getSnapshot()).toMatchObject({
    referencesQueryLabel: "latest",
    references: [{ path }],
    referencesLoading: false,
    toast: null,
  });
});

it("merges a late alias into the newer canonical tab without replacing its document", async () => {
  const { store, requests } = setup();
  const alias = store.openFile("/a/link.ts", { pinned: true });
  const canonical = store.openFile(path, { pinned: true });
  requests[1]!(file("new"));
  await canonical;
  requests[0]!(file("old", "text"));
  await alias;
  expect(store.getSnapshot().tabs).toHaveLength(1);
  expect(store.getSnapshot().tabs[0]?.doc?.name).toBe("new");
  expect(requests).toHaveLength(2);
});

it("leaves editable controls to handle Alt+Arrow and other editor shortcuts", () => {
  for (const target of [
    { tagName: "INPUT" },
    { tagName: "TEXTAREA" },
    { tagName: "SELECT" },
    { isContentEditable: true },
  ]) {
    for (const key of ["ArrowLeft", "ArrowRight"]) {
      const event = { target: target as HTMLElement, altKey: true, key } as KeyboardEvent;
      expect(panelShortcutKey(event)).toBeNull();
    }
  }
  const event = { altKey: true, key: "ArrowLeft" } as KeyboardEvent;
  expect(panelShortcutKey(event)).toBe("arrowleft");
  expect(panelShortcutKey({ ...event, defaultPrevented: true } as KeyboardEvent)).toBeNull();
  expect(panelShortcutKey({ ...event, isComposing: true } as KeyboardEvent)).toBeNull();
});

it("wraps both ways within the rendered picker results", () => {
  const items = Array.from({ length: 150 }, (_, i) => i);
  for (const [mode, limit] of [
    ["files", 80],
    ["doc-symbols", 120],
    ["ws-symbols", 100],
  ] as const) {
    const visible = visiblePickerItems(mode, items);
    expect(visible).toHaveLength(limit);
    expect(movePickerSelection(0, visible.length, -1)).toBe(limit - 1);
    expect(movePickerSelection(limit - 1, visible.length, 1)).toBe(0);
  }
  expect(movePickerSelection(0, 0, -1)).toBe(0);
  expect(movePickerSelection(0, 1, 1)).toBe(0);
});
