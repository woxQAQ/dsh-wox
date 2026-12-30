/**
 * DSH plugin contract tests for `dsh-mermaid`:
 * 1. Host config schema defaults and validation
 * 2. Built browser bundle (`lib/client.js`) execution via `window.__ModuleLoader__.load`:
 *    - registers `mermaid` & `mmd` on `conversation.chat.markdown.fence`
 *    - registers optional `.mmd`/`.mermaid` preview when `documentPreviews` is present
 *    - disposes all locale, slot, and document preview registrations cleanly
 *    - exposes `--dsw-alias-*` stylesheet metadata and imports only React and shared DSH ui-primitives from the host module table
 */

import { describe, expect, it } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Config as HostConfig, DEFAULT_MERMAID_CONFIG, name as hostName } from "../src/index.ts";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

interface LoadedClientModule {
  readonly id: string;
  readonly exports: {
    readonly inject?: readonly string[];
    readonly apply: (ctx: unknown, config?: unknown) => void;
    readonly MERMAID_FENCE_ID: string;
    readonly MERMAID_DOCUMENT_ID: string;
  };
  readonly stylesheets: Record<string, { text: () => string }>;
}

function loadBuiltClientModule(): LoadedClientModule {
  const clientPath = join(pluginRoot, "lib", "client.js");
  expect(existsSync(clientPath)).toBe(true);
  const source = readFileSync(clientPath, "utf8");

  let captured:
    | {
        id: string;
        factory: (req: (id: string) => unknown) => Record<string, unknown>;
        meta: () => { stylesheets: Record<string, { text: () => string }> };
      }
    | undefined;

  const fakeWindow = {
    __ModuleLoader__: {
      load(entry: NonNullable<typeof captured>) {
        captured = entry;
      },
    },
  };

  const fakeReact = {
    memo: <T>(c: T) => c,
    useCallback: <T>(fn: T) => fn,
    useEffect: () => {},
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

  const runner = new Function("window", source);
  runner(fakeWindow);
  expect(captured).toBeDefined();

  const noopIcon = () => null;
  const requiredSpecifiers: string[] = [];
  const modExports = captured!.factory((specifier) => {
    requiredSpecifiers.push(specifier);
    if (specifier === "react") return fakeReact;
    if (specifier === "react/jsx-runtime") return fakeJsxRuntime;
    if (specifier === "@deepseek-ai/dsh-client-ui-primitives/client") {
      return {
        IconCheckOutlineRegular: noopIcon,
        IconChevronDownOutlineRegular: noopIcon,
        IconChevronUpOutlineRegular: noopIcon,
        IconCloseOutlineRegular: noopIcon,
        IconCopyOutlineRegular: noopIcon,
        IconDownloadOutlineRegular: noopIcon,
        IconFullscreenOutlineRegular: noopIcon,
        IconHubOutlineRegular: noopIcon,
        IconInspectOutlineRegular: noopIcon,
      };
    }
    throw new Error(`Disallowed browser runtime require: ${specifier}`);
  });

  expect(requiredSpecifiers.length).toBeGreaterThan(0);
  return {
    id: captured!.id,
    exports: modExports as LoadedClientModule["exports"],
    stylesheets: captured!.meta().stylesheets,
  };
}

interface FakeSlotRecord {
  readonly name: string;
  readonly key?: string;
  readonly id?: string;
  readonly locale?: string;
  readonly component: unknown;
  disposed: boolean;
}

function createFakeClientContext(withDocumentPreviews: boolean) {
  const registeredLocales: Array<{ ns: string; disposed: boolean }> = [];
  const registeredSlots: FakeSlotRecord[] = [];
  const registeredDocPreviews: Array<{
    id: string;
    extensions: readonly string[];
    disposed: boolean;
  }> = [];
  const effectCleanups: Array<() => void> = [];

  const ctx = {
    effect(fn: () => void | (() => void)) {
      const cleanup = fn();
      if (typeof cleanup === "function") effectCleanups.push(cleanup);
      return () => {
        if (typeof cleanup === "function") cleanup();
      };
    },
    locale: {
      register(ns: string) {
        const entry = { ns, disposed: false };
        registeredLocales.push(entry);
        return () => {
          entry.disposed = true;
        };
      },
      bind() {
        return (key: string) => key;
      },
    },
    slots: {
      inject(_owner: string, cb: () => () => void) {
        const dispose = cb();
        return () => {
          dispose();
        };
      },
      register(
        options: { name: string; key?: string; id?: string; locale?: string },
        component: unknown,
      ) {
        const rec: FakeSlotRecord = { ...options, component, disposed: false };
        registeredSlots.push(rec);
        return () => {
          rec.disposed = true;
        };
      },
    },
    documentPreviews: withDocumentPreviews
      ? {
          register(def: { id: string; extensions: readonly string[] }) {
            const rec = { id: def.id, extensions: def.extensions, disposed: false };
            registeredDocPreviews.push(rec);
            return () => {
              rec.disposed = true;
            };
          },
        }
      : undefined,
    inject(deps: string[], cb: (subCtx: typeof ctx) => void) {
      if (deps.includes("documentPreviews") && !withDocumentPreviews) return;
      cb(ctx);
    },
  };

  return {
    ctx,
    registeredLocales,
    registeredSlots,
    registeredDocPreviews,
    disposeAll() {
      for (const cleanup of effectCleanups) cleanup();
    },
  };
}

describe("dsh-mermaid plugin contract", () => {
  it("declares valid Host config defaults and validates overrides", () => {
    expect(hostName).toBe("mermaid");
    const defaults = HostConfig({});
    expect(defaults.defaultView.get()).toBe(DEFAULT_MERMAID_CONFIG.defaultView);
    expect(defaults.maxInlineHeight.get()).toBe(DEFAULT_MERMAID_CONFIG.maxInlineHeight);

    const custom = HostConfig({ defaultView: "source", maxInlineHeight: 640 });
    expect(custom.defaultView.get()).toBe("source");
    expect(custom.maxInlineHeight.get()).toBe(640);
  });

  it("loads built lib/client.js, registers fence & document preview slots, and disposes cleanly", () => {
    const hostPath = join(pluginRoot, "lib", "index.js");
    expect(existsSync(hostPath)).toBe(true);

    const loaded = loadBuiltClientModule();
    expect(loaded.id).toBe("dsh-mermaid");
    expect(loaded.exports.inject).toEqual(["slots", "locale", "theme"]);

    const cssSheet = loaded.stylesheets["src/client/mermaid.css"];
    expect(cssSheet).toBeDefined();
    const cssText = cssSheet!.text();
    expect(cssText).toContain("--dsw-alias-bg-layer-1");
    expect(cssText).toContain("--dsw-alias-border-l1");

    const full = createFakeClientContext(true);
    loaded.exports.apply(full.ctx);

    expect(full.registeredLocales.map((l) => l.ns)).toEqual(["mermaid"]);

    const fences = full.registeredSlots.filter(
      (s) => s.name === "conversation.chat.markdown.fence",
    );
    expect(fences.map((f) => f.key)).toEqual(["mermaid", "mmd"]);
    expect(
      fences.every((f) => f.id === loaded.exports.MERMAID_FENCE_ID && f.locale === "mermaid"),
    ).toBe(true);

    expect(full.registeredDocPreviews).toHaveLength(1);
    expect(full.registeredDocPreviews[0]!.id).toBe(loaded.exports.MERMAID_DOCUMENT_ID);
    expect(full.registeredDocPreviews[0]!.extensions).toEqual(["mmd", "mermaid"]);

    const docBodies = full.registeredSlots.filter((s) => s.name === "sidebar.right.tab.document");
    expect(docBodies).toHaveLength(1);
    expect(docBodies[0]!.key).toBe(loaded.exports.MERMAID_DOCUMENT_ID);

    // Verify streaming fences pass through children verbatim without rendering a diagram.
    const fenceComponent = fences[0]!.component as (props: Record<string, unknown>) => unknown;
    const sentinelChildren = { kind: "streaming-code-block" };
    const streamingResult = fenceComponent({
      lang: "mermaid",
      code: "flowchart TD\n  A -->",
      streaming: true,
      children: sentinelChildren,
      useTheme: (sel: (s: { active: { colorScheme: "light" } }) => unknown) =>
        sel({ active: { colorScheme: "light" } }),
      useDocumentPortal:
        () =>
        ({ children }: { children: unknown }) =>
          children,
      t: (k: string) => k,
    });
    expect(streamingResult).toBe(sentinelChildren);

    full.disposeAll();
    expect(full.registeredLocales.every((l) => l.disposed)).toBe(true);
    expect(full.registeredSlots.every((s) => s.disposed)).toBe(true);
    expect(full.registeredDocPreviews.every((d) => d.disposed)).toBe(true);
  });

  it("stays active for Chat fences even when documentPreviews service is absent", () => {
    const loaded = loadBuiltClientModule();
    const minimal = createFakeClientContext(false);
    loaded.exports.apply(minimal.ctx);

    const fences = minimal.registeredSlots.filter(
      (s) => s.name === "conversation.chat.markdown.fence",
    );
    expect(fences.map((f) => f.key)).toEqual(["mermaid", "mmd"]);
    expect(minimal.registeredDocPreviews).toHaveLength(0);
    expect(
      minimal.registeredSlots.filter((s) => s.name === "sidebar.right.tab.document"),
    ).toHaveLength(0);
  });
});
