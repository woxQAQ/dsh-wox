import { test, expect } from "bun:test";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildLayout } from "./build-layout.ts";

const require = createRequire(import.meta.url);
test("distribution layout ships the DSH entry with a center outlet and native fallback", async () => {
  const root = dirname(require.resolve("@deepseek-ai/dsh-client-ui-layout/package.json"));
  const js = await buildLayout(root);
  const externals = new Set<string>();
  let loaded = false;
  let rootEntry:
    | { options: { children?: Record<string, unknown> }; component: unknown }
    | undefined;
  const document = {
    documentElement: {
      dataset: {},
      style: { colorScheme: "", setProperty() {}, removeProperty() {} },
      hasAttribute: () => false,
      setAttribute() {},
      removeAttribute() {},
    },
    body: {
      style: { setProperty() {}, removeProperty() {} },
      setAttribute() {},
      removeAttribute() {},
    },
    head: { append() {} },
    createElement: () => ({ name: "", content: "", isConnected: false, remove() {} }),
  };
  runInNewContext(js, {
    AbortController,
    document,
    getComputedStyle: () => ({ backgroundColor: "#ffffff" }),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    window: {
      innerWidth: 1280,
      __ModuleLoader__: {
        load(entry: {
          id: string;
          factory: (resolve: (name: string) => unknown) => {
            apply: (ctx: unknown) => void;
            inject: string[];
          };
          meta: () => { stylesheets: Record<string, { text(): string }> };
        }) {
          expect(entry.id).toBe("@deepseek-ai/dsh-client-ui-layout");
          const layout = entry.factory((name) => {
            externals.add(name);
            if (name === "@deepseek-ai/dsh-client-store") {
              return {
                createSnapshotStore: (initial: unknown) => ({
                  getSnapshot: () => initial,
                  set() {},
                }),
                defineStore: (spec: { init: () => unknown; actions: Record<string, unknown> }) => ({
                  create: () => ({
                    getSnapshot: () => spec.init(),
                    subscribe: () => () => {},
                    actions: Object.fromEntries(
                      Object.keys(spec.actions).map((k) => [k, () => {}]),
                    ),
                  }),
                }),
              };
            }
            return require(name);
          });
          expect(typeof layout.apply).toBe("function");
          expect(layout.inject).toContain("slots");
          layout.apply({
            effect: (fn: () => void) => {
              fn();
            },
            on: () => () => {},
            locale: { register: () => () => {}, bind: () => (key: string) => key },
            theme: {
              getTheme: () => ({
                preference: "light",
                active: { colorScheme: "light", tokens: {} },
                fontSizes: { text: 14, code: 13, terminal: 13 },
                fontFamilies: { text: "", code: "", terminal: "" },
              }),
            },
            shortcuts: { register: () => () => {} },
            reflect: { provide: () => () => {} },
            slots: {
              entries: () => [],
              subscribe: () => () => {},
              provideRoot: () => () => {},
              register: (options: { children?: Record<string, unknown> }, component: unknown) => {
                rootEntry = { options, component };
                return () => {};
              },
            },
          });
          const styles = entry.meta().stylesheets["AppFrame.module.css"]!.text();
          expect(styles).toContain("data-sidebar-collapsed");
          expect(styles).not.toContain(":global(");
          loaded = true;
        },
      },
    },
  });
  expect(loaded).toBe(true);
  expect(externals).toEqual(
    new Set(["@deepseek-ai/dsh-client-store", "react", "react/jsx-runtime"]),
  );
  expect(js).not.toMatch(/\bprocess\.\w+/);
  expect(js.match(/layout\.center/g)).toHaveLength(2);
  expect(js).toMatch(/layout\.center.{0,50}fallback:/);
  expect(rootEntry?.options.children?.["layout.center"]).toEqual({ kind: "single", scope: "root" });

  // Render the compiled AppFrame without a `process` global to catch browser ReferenceErrors.
  const renderedSlots: Array<{ name: string; props: unknown; options: unknown }> = [];
  const AppFrame = rootEntry!.component as (props: Record<string, unknown>) => unknown;
  const html = renderToStaticMarkup(
    createElement(AppFrame as never, {
      useStore: (sel: (s: unknown) => unknown) =>
        sel({
          layoutInfo: {
            sidebar: 280,
            viewportWidth: 1280,
            narrowExpanded: false,
            rightbar: null,
            rightbarShown: false,
            rightbarTrack: false,
            rightbarFullscreen: false,
            rightbarInstant: false,
          },
        }),
      useSessions: (sel: (s: unknown) => unknown) => sel({ byId: {} }),
      usePanelInfo: (sel: (s: unknown) => unknown) => sel({ activePanelId: null }),
      useFoldedLandscape: (sel: (v: boolean) => unknown) => sel(false),
      useSidebarOccupied: (sel: (v: boolean) => unknown) => sel(true),
      actions: {
        setViewportWidth() {},
        setSidebar() {},
        setRightbar() {},
        toggleSidebar() {},
      },
      renderSlot: (name: string, props: unknown, options?: { fallback?: unknown }) => {
        renderedSlots.push({ name, props, options });
        return options?.fallback ?? null;
      },
      t: (key: string) => key,
    }),
  );
  expect(html).toContain("data-rightbar-col");
  const centerCall = renderedSlots.find((call) => call.name === "layout.center");
  expect(centerCall).toBeDefined();
  expect((centerCall?.options as { fallback?: unknown })?.fallback).toBeDefined();
});
