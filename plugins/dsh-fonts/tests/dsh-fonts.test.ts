/**
 * End-to-end behavioral & contract tests for `dsh-fonts`:
 * 1. Bundle manifest, patch, locale metadata, icon, and Host plugin lifecycle
 *    (settings `auto: false`, pre-paint `webserver/index-inject`, `GET /api/fonts.system` caching & refresh)
 * 2. Cross-platform system font enumeration & monospace classification
 *    (Linux fontconfig + SFNT probe, macOS AppKit JXA, fallback handling, and live host smoke test)
 * 3. Compiled `lib/client.js` execution inside a DSH `window.__ModuleLoader__` harness:
 *    - Clean external dependency boundary (React + shared DSH ui-primitives)
 *    - Independent UI font CSS separation & DOM lifecycle (bootstrap, live writes, echo guard, unload retraction)
 *    - Reversible `settings.general.item` (`id: 'font-size'`, `order: 11`, `priority: -10`) shadowing
 *    - Role-scoped font filtering (all fonts for `ui`/`text`, monospace-only for `code`/`terminal`) and alias search
 */

import { describe, expect, it } from "bun:test";
import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { renderToStaticMarkup } from "react-dom/server";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  enumerateSystemFonts,
  filterFontsForRole,
  FONTS_ACTIVE_ATTRIBUTE,
  FONTS_SETTINGS_NAMESPACE,
  FONTS_SLOT_PRIORITY,
  handleSystemFontsRequest,
  matchesFontQuery,
  normalizeFontFamily,
  parseFontFamilyList,
  SYSTEM_FONTS_PATH,
  SystemFontService,
  UI_FONT_FAMILY_VARIABLE,
  type SystemFontInfo,
} from "../src/index.ts";
import { SystemFontsStore, UiFontController } from "../src/client/state.ts";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function createFakeStyleDeclaration() {
  const props = new Map<string, string>();
  return {
    getPropertyValue(name: string): string {
      return props.get(name) ?? "";
    },
    setProperty(name: string, value: string): void {
      props.set(name, value);
    },
    removeProperty(name: string): string {
      const prev = props.get(name) ?? "";
      props.delete(name);
      return prev;
    },
    entries(): Record<string, string> {
      return Object.fromEntries(props.entries());
    },
  };
}

function createFakeDocument() {
  const attrs = new Map<string, string>();
  const headNodes: Array<{
    tagName: string;
    attrs: Map<string, string>;
    textContent: string;
    remove: () => void;
  }> = [];
  const body = {
    style: createFakeStyleDeclaration(),
    setAttribute(name: string, value: string) {
      attrs.set(name, value);
    },
    removeAttribute(name: string) {
      attrs.delete(name);
    },
    hasAttribute(name: string) {
      return attrs.has(name);
    },
    getAttribute(name: string) {
      return attrs.get(name) ?? null;
    },
  };
  const head = {
    nodes: headNodes,
    append(node: (typeof headNodes)[number]) {
      headNodes.push(node);
    },
  };
  return {
    body,
    head,
    createElement(tagName: string) {
      const nodeAttrs = new Map<string, string>();
      const node = {
        tagName: tagName.toUpperCase(),
        attrs: nodeAttrs,
        textContent: "",
        setAttribute(name: string, value: string) {
          nodeAttrs.set(name, value);
        },
        getAttribute(name: string) {
          return nodeAttrs.get(name) ?? null;
        },
        remove() {
          const idx = headNodes.indexOf(node);
          if (idx >= 0) headNodes.splice(idx, 1);
        },
      };
      return node;
    },
  };
}

function createFakeConfigForm<T>(initialValue: T | undefined) {
  let snapshot = {
    status: (initialValue === undefined ? "loading" : "ready") as
      | "loading"
      | "ready"
      | "unavailable",
    value: initialValue,
    base: undefined,
    user: undefined,
    revision: 1,
    writable: true,
  };
  const listeners = new Set<() => void>();
  const writes: Array<{ field: string; value: unknown }> = [];
  const deferreds: Array<() => void> = [];

  return {
    writes,
    pushRemote(next: T) {
      snapshot = { ...snapshot, status: "ready", value: next, revision: snapshot.revision + 1 };
      for (const listener of listeners) listener();
    },
    flushPendingWrites() {
      while (deferreds.length > 0) deferreds.shift()!();
    },
    form: {
      getSnapshot: () => snapshot,
      subscribe(listener: () => void) {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
      mutate: async () => true,
      set(field: string, value: unknown): Promise<boolean> {
        writes.push({ field, value });
        return new Promise<boolean>((resolvePromise) => {
          deferreds.push(() => {
            snapshot = {
              ...snapshot,
              status: "ready",
              value: { ...(snapshot.value as Record<string, unknown>), [field]: value } as T,
              revision: snapshot.revision + 1,
            };
            for (const listener of listeners) listener();
            resolvePromise(true);
          });
        });
      },
      unset: async () => true,
    },
  };
}

describe("dsh-fonts bundle & Host contract", () => {
  it("declares a valid DSH plugin manifest, locale metadata, icon, and Host entry", async () => {
    const pkg = JSON.parse(readFileSync(join(pluginRoot, "package.json"), "utf8")) as {
      name: string;
      main: string;
      exports: Record<string, string>;
      dsh: {
        bundle: { patch: string };
        client: { platform: string; immediately: boolean; inject: string[] };
      };
    };
    expect(pkg.name).toBe("dsh-fonts");
    expect(pkg.main).toBe("lib/index.js");
    expect(pkg.exports["./client"]).toBe("./lib/client.js");
    expect(pkg.dsh.bundle.patch).toBe("./cordis.patch.yml");
    expect(pkg.dsh.client.platform).toBe("web");
    expect(pkg.dsh.client.immediately).toBe(true);
    expect(pkg.dsh.client.inject).toContain("@deepseek-ai/dsh-client-ui-primitives");
    expect(pkg.dsh.client.inject).toContain("@deepseek-ai/dsh-client-ui-theme");
    expect(pkg.dsh.client.inject).not.toContain("@deepseek-ai/dsh-api-remotes");
    expect(pkg.dsh.client.inject).toContain("@deepseek-ai/dsh-client-ui-settings");

    expect(existsSync(join(pluginRoot, "lib", "index.js"))).toBe(true);
    expect(existsSync(join(pluginRoot, "lib", "client.js"))).toBe(true);
    expect(existsSync(join(pluginRoot, "icon.svg"))).toBe(true);

    const zhLocale = JSON.parse(readFileSync(join(pluginRoot, "locale", "zh.json"), "utf8")) as {
      meta: { title: string };
    };
    const enLocale = JSON.parse(readFileSync(join(pluginRoot, "locale", "en.json"), "utf8")) as {
      meta: { title: string };
    };
    expect(zhLocale.meta.title.length).toBeGreaterThan(0);
    expect(enLocale.meta.title.length).toBeGreaterThan(0);

    const hostMod = await import(join(pluginRoot, "lib", "index.js"));
    expect(hostMod.name).toBe(FONTS_SETTINGS_NAMESPACE);
    expect(typeof hostMod.apply).toBe("function");
  });

  it("registers settings auto=false, pre-paint UI font injection, and authenticated /api/fonts.system route", async () => {
    const hostMod = await import(join(pluginRoot, "lib", "index.js"));

    const configuredSettings: Array<{ presentation: { auto?: boolean }; owner: unknown }> = [];
    const indexInjectListeners: Array<
      (table: Array<{ kind: string; placement?: string; text: string }>) => void
    > = [];
    const registeredRoutes: Array<{
      path: string;
      methods: readonly string[];
      requestBody: string;
      fetch: (request: Request) => Promise<Response>;
    }> = [];
    const provided = new Map<string, unknown>();
    const disposers: Array<() => void> = [];
    const fakeFiber = { id: "fonts-fiber" };

    const fakeCtx = {
      fiber: fakeFiber,
      inject(services: readonly string[], callback: (child: unknown) => void) {
        if (services.includes("settings")) {
          callback({
            effect(fn: () => () => void) {
              disposers.push(fn());
            },
            settings: {
              configure(presentation: { auto?: boolean }, owner: unknown) {
                configuredSettings.push({ presentation, owner });
                return () => {};
              },
            },
          });
        }
        if (services.includes("connection")) {
          callback({
            effect(fn: () => () => Promise<void>) {
              fn();
            },
            connection: {
              fetch: {
                register(route: (typeof registeredRoutes)[number]) {
                  registeredRoutes.push(route);
                  return async () => {};
                },
              },
            },
          });
        }
      },
      on(event: string, listener: (typeof indexInjectListeners)[number]) {
        if (event === "webserver/index-inject") indexInjectListeners.push(listener);
        return () => {};
      },
      provide(key: string, value: unknown) {
        provided.set(key, value);
      },
    };

    hostMod.apply(fakeCtx, {
      uiFontFamily: { get: () => "Inter Noto Sans SC, sans-serif" },
    });

    expect(configuredSettings).toEqual([{ presentation: { auto: false }, owner: fakeFiber }]);
    expect(provided.has("systemFonts")).toBe(true);

    // Pre-paint boot injection installs separation CSS + active marker + normalized UI font variable.
    const table: Array<{ kind: string; placement?: string; text: string }> = [];
    for (const listener of indexInjectListeners) listener(table);
    expect(
      table.some((row) => row.kind === "style" && row.text.includes(FONTS_ACTIVE_ATTRIBUTE)),
    ).toBe(true);
    const bodyScript = table.find((row) => row.kind === "script" && row.placement === "body");
    expect(bodyScript).toBeDefined();
    const bootDoc = createFakeDocument();
    new Function("document", bodyScript!.text)(bootDoc);
    expect(bootDoc.body.hasAttribute(FONTS_ACTIVE_ATTRIBUTE)).toBe(true);
    expect(bootDoc.body.style.getPropertyValue(UI_FONT_FAMILY_VARIABLE)).toBe(
      '"Inter Noto Sans SC", sans-serif',
    );

    // Route registration contract.
    expect(registeredRoutes).toHaveLength(1);
    expect(registeredRoutes[0]!.path).toBe(SYSTEM_FONTS_PATH);
    expect(registeredRoutes[0]!.methods).toEqual(["GET"]);
    expect(registeredRoutes[0]!.requestBody).toBe("buffered");

    // Caching & ?refresh=1 behavior on SystemFontService + HTTP handler.
    let calls = 0;
    const service = new SystemFontService(async () => {
      calls += 1;
      return {
        fonts: [{ family: `Font-${calls}`, aliases: [], monospace: true }],
        platform: "linux",
        source: "fontconfig",
        cachedAt: calls * 1000,
      };
    });
    const r1 = await handleSystemFontsRequest(
      service,
      new Request("http://127.0.0.1/api/fonts.system"),
    );
    const r2 = await handleSystemFontsRequest(
      service,
      new Request("http://127.0.0.1/api/fonts.system"),
    );
    const r3 = await handleSystemFontsRequest(
      service,
      new Request("http://127.0.0.1/api/fonts.system?refresh=1"),
    );
    expect(r1.headers.get("cache-control")).toBe("no-store");
    expect(((await r1.json()) as { fonts: SystemFontInfo[] }).fonts[0]!.family).toBe("Font-1");
    expect(((await r2.json()) as { fonts: SystemFontInfo[] }).fonts[0]!.family).toBe("Font-1");
    expect(((await r3.json()) as { fonts: SystemFontInfo[] }).fonts[0]!.family).toBe("Font-2");
    expect(calls).toBe(2);
  });
});

describe("system font enumeration & monospace classification", () => {
  it("classifies Linux fontconfig + SFNT monospace fonts accurately while filtering icon/emoji/Propo fonts", async () => {
    const fcOutput = [
      "Hack\t100\tFalse\tFalse\ten|de\t/fonts/Hack-Regular.ttf\t0",
      "Hack Nerd Font Propo\t\tFalse\tFalse\ten\t/fonts/HackNerdFontPropo-Regular.ttf\t0",
      "Maple Mono NF CN,Maple Mono NF CN Light\t90\tFalse\tFalse\ten|zh-cn\t/fonts/MapleMono-Light.ttf\t0",
      "B612 Mono\t\tFalse\tFalse\ten\t/fonts/B612Mono-Regular.ttf\t0",
      "Noto Sans Mono CJK SC\t\tFalse\tFalse\ten|zh-cn\t/fonts/NotoSansMonoCJK-VF.otf.ttc\t196610",
      "LXGW WenKai Screen,霞鹜文楷 屏幕阅读版,_____\t\tFalse\tFalse\ten|zh-cn\t/fonts/LXGWWenKaiScreen.ttf\t0",
      "Inter Noto Sans SC,Inter Noto Sans SC Bold\t\tFalse\tFalse\ten|zh-cn\t/fonts/InterNoto.ttf\t0",
      "Material Icons\t100\tFalse\tFalse\t\t/fonts/MaterialIcons.ttf\t0",
      "Noto Color Emoji\t100\tTrue\tFalse\t\t/fonts/NotoColorEmoji.ttf\t0",
      "Symbols Nerd Font Mono\t100\tFalse\tFalse\t\t/fonts/SymbolsNerdFontMono.ttf\t0",
    ].join("\n");

    const probedFiles: Array<{ path: string; index: number }> = [];
    const result = await enumerateSystemFonts({
      platform: "linux",
      runCommand: async (cmd) => {
        expect(cmd).toBe("fc-list");
        return fcOutput;
      },
      probeSfnt: async (filePath, index) => {
        probedFiles.push({ path: filePath, index });
        return filePath.includes("B612Mono") || filePath.includes("NotoSansMonoCJK");
      },
      now: () => 42_000,
    });

    expect(result.source).toBe("fontconfig");
    expect(result.cachedAt).toBe(42_000);

    const allFamilies = result.fonts.map((f) => f.family);
    expect(allFamilies).toContain("LXGW WenKai Screen");
    expect(allFamilies).toContain("Inter Noto Sans SC");
    expect(allFamilies).toContain("Hack Nerd Font Propo");

    // Code and terminal roles must receive ONLY real monospace fonts.
    const monoFamilies = filterFontsForRole(result.fonts, "code").map((f) => f.family);
    expect(monoFamilies).toEqual([
      "B612 Mono",
      "Hack",
      "Maple Mono NF CN",
      "Noto Sans Mono CJK SC",
    ]);
    expect(filterFontsForRole(result.fonts, "terminal").map((f) => f.family)).toEqual(monoFamilies);

    // UI and text roles receive the full system font catalog.
    expect(filterFontsForRole(result.fonts, "ui").length).toBe(result.fonts.length);
    expect(filterFontsForRole(result.fonts, "text").length).toBe(result.fonts.length);

    // Localized aliases survive and support CJK search while garbage/weight aliases are dropped.
    const wenkai = result.fonts.find((f) => f.family === "LXGW WenKai Screen")!;
    expect(wenkai.localizedName).toBe("霞鹜文楷 屏幕阅读版");
    expect(wenkai.aliases).toEqual(["霞鹜文楷 屏幕阅读版"]);
    expect(matchesFontQuery(wenkai, "霞鹜")).toBe(true);
    expect(matchesFontQuery(wenkai, "wenkai")).toBe(true);

    const inter = result.fonts.find((f) => f.family === "Inter Noto Sans SC")!;
    expect(inter.aliases).toEqual([]);

    // SFNT probe skipped fonts already confirmed by spacing>=90 or disqualified by Propo/color/no-en.
    expect(probedFiles.some((p) => p.path.includes("Hack-Regular"))).toBe(false);
    expect(probedFiles.some((p) => p.path.includes("HackNerdFontPropo"))).toBe(false);
    expect(probedFiles.some((p) => p.path.includes("MaterialIcons"))).toBe(false);
  });

  it("enumerates macOS AppKit fonts and falls back gracefully when platform tools are absent", async () => {
    const macResult = await enumerateSystemFonts({
      platform: "darwin",
      runCommand: async (cmd) => {
        expect(cmd).toBe("osascript");
        return JSON.stringify([
          { family: "SF Pro", monospace: false },
          { family: "PingFang SC", localizedName: "苹方-简", monospace: false },
          { family: "SF Mono", monospace: true },
          { family: "Menlo", monospace: true },
          { family: "JetBrainsMono Nerd Font Propo", monospace: true },
        ]);
      },
    });
    expect(macResult.source).toBe("appkit");
    expect(filterFontsForRole(macResult.fonts, "code").map((f) => f.family)).toEqual([
      "Menlo",
      "SF Mono",
    ]);
    expect(macResult.fonts.find((f) => f.family === "PingFang SC")?.localizedName).toBe("苹方-简");

    const emptyResult = await enumerateSystemFonts({
      platform: "linux",
      runCommand: async () => {
        throw new Error("ENOENT");
      },
    });
    expect(emptyResult.source).toBe("none");
    expect(emptyResult.fonts).toEqual([]);
  });

  it("enumerates real installed fonts on Linux hosts where fc-list is available", async () => {
    const probe = spawnSync("fc-list", ["--version"], { stdio: "ignore" });
    if (probe.error || probe.status !== 0) return;

    const live = await enumerateSystemFonts({ platform: "linux" });
    expect(live.source).toBe("fontconfig");
    expect(live.fonts.length).toBeGreaterThan(0);
    const monos = filterFontsForRole(live.fonts, "code");
    // Every monospace font must also be present in the full system list and never be a Propo variant.
    const allSet = new Set(live.fonts.map((f) => f.family));
    for (const font of monos) {
      expect(allSet.has(font.family)).toBe(true);
      expect(/\bpropo\b/iu.test(font.family)).toBe(false);
    }
  });
});

describe("compiled Client bundle, UI font presenter, and slot shadowing", () => {
  it("loads built lib/client.js cleanly, separates UI/prose CSS, shadows font-size slot, and retracts cleanly on dispose", () => {
    const clientSource = readFileSync(join(pluginRoot, "lib", "client.js"), "utf8");
    let loaded:
      | {
          id: string;
          factory: (req: (id: string) => unknown) => {
            inject?: readonly string[];
            apply: (ctx: unknown, config?: unknown) => void;
          };
        }
      | undefined;

    const runBundle = new Function("window", clientSource);
    runBundle({
      __ModuleLoader__: {
        load(entry: NonNullable<typeof loaded>) {
          loaded = entry;
        },
      },
    });

    expect(loaded?.id).toBe("dsh-fonts");
    const requestedExternals: string[] = [];
    const noopIcon = () => null;
    const clientExports = loaded!.factory((id: string) => {
      requestedExternals.push(id);
      if (id === "react") return React;
      if (id === "react/jsx-runtime") return jsxRuntime;
      if (id === "@deepseek-ai/dsh-client-ui-primitives/client") {
        return {
          IconCheckOutlineRegular: noopIcon,
          IconChevronDownOutlineRegular: noopIcon,
          IconChevronUpOutlineRegular: noopIcon,
          IconCloseOutlineRegular: noopIcon,
          IconRefreshOutlineRegular: noopIcon,
          IconSearchOutlineRegular: noopIcon,
        };
      }
      throw new Error(`Unexpected external require: ${id}`);
    });
    expect([...new Set(requestedExternals)].sort()).toEqual([
      "@deepseek-ai/dsh-client-ui-primitives/client",
      "react",
      "react/jsx-runtime",
    ]);
    expect(clientExports.inject).toEqual(["slots", "locale", "configForms", "theme"]);

    // Install fake global document to test DOM/CSS lifecycle end-to-end.
    const fakeDoc = createFakeDocument();
    const prevDoc = globalThis.document;
    (globalThis as unknown as { document: unknown }).document = fakeDoc;

    const effects: Array<() => void> = [];
    const slotRegistrations: Array<{ options: Record<string, unknown>; component: unknown }> = [];
    const registeredLocales: string[] = [];
    const dictionaries: Record<string, Record<string, string>> = {};
    const formHarness = createFakeConfigForm<{ uiFontFamily: string }>({
      uiFontFamily: '"Inter Noto Sans SC"',
    });

    const fakeThemeSnapshot = {
      preference: "system" as const,
      fontSizes: { text: 14, code: 11, terminal: 13 },
      fontFamilies: { text: "", code: "", terminal: "" },
      active: { id: "light", colorScheme: "light" as const, tokens: {} },
      themes: [],
      revision: 0,
    };

    try {
      clientExports.apply({
        effect(fn: () => (() => void) | void) {
          const cleanup = fn();
          if (typeof cleanup === "function") effects.push(cleanup);
        },
        on() {
          return () => {};
        },
        locale: {
          register(ns: string, translations: typeof dictionaries) {
            Object.assign(dictionaries, translations);
            registeredLocales.push(ns);
            return () => {};
          },
        },
        configForms: {
          get: () => formHarness.form,
        },
        theme: {
          getTheme: () => fakeThemeSnapshot,
          setFontFamily: () => {},
          setFontSize: () => {},
        },
        slots: {
          inject(_slotName: string, fn: () => () => void) {
            return fn();
          },
          register(options: Record<string, unknown>, component: unknown) {
            slotRegistrations.push({ options, component });
            return () => {};
          },
        },
      });

      // 1. Stylesheet & DOM markers applied immediately.
      expect(fakeDoc.head.nodes).toHaveLength(1);
      expect(fakeDoc.head.nodes[0]!.textContent).toContain("--dsh-font-family-ui-resolved");
      expect(fakeDoc.head.nodes[0]!.textContent).toContain("--dsh-font-family-prose-resolved");
      expect(fakeDoc.head.nodes[0]!.textContent).toContain(".dsh-fonts-row");
      expect(fakeDoc.head.nodes[0]!.textContent).not.toMatch(/\.df-[a-z]/u);
      expect(fakeDoc.body.hasAttribute(FONTS_ACTIVE_ATTRIBUTE)).toBe(true);
      expect(fakeDoc.body.style.getPropertyValue(UI_FONT_FAMILY_VARIABLE)).toBe(
        '"Inter Noto Sans SC"',
      );

      // 2. Locale registered and stock `font-size` cell shadowed in-place at order 11.
      expect(registeredLocales).toEqual(["dsh-fonts"]);
      expect(slotRegistrations).toHaveLength(1);
      expect(slotRegistrations[0]!.options).toMatchObject({
        name: "settings.general.item",
        id: "font-size",
        order: 11,
        locale: "dsh-fonts",
        priority: FONTS_SLOT_PRIORITY,
      });

      // DSH passes an updated translator to the same slot on a language switch.
      const Panel = slotRegistrations[0]!.component as React.ComponentType<{
        t: (key: string) => string;
        useDocumentPortal: () => null;
      }>;
      const render = (language: string) =>
        renderToStaticMarkup(
          React.createElement(Panel, {
            t: (key) => dictionaries[language]![key]!,
            useDocumentPortal: () => null,
          }),
        );
      expect(render("zh")).toContain("更多字体设置");
      expect(render("en")).toContain("More font settings");
      expect(dictionaries.zh!["fontFamily.ui.saveError"]).toContain("无法保存");
      expect(dictionaries.en!["fontFamily.ui.saveError"]).toContain("Could not save");

      // 3. Disposing all effects cleanly retracts stylesheet, active marker, and UI font variable.
      while (effects.length > 0) effects.pop()!();
      expect(fakeDoc.head.nodes).toHaveLength(0);
      expect(fakeDoc.body.hasAttribute(FONTS_ACTIVE_ATTRIBUTE)).toBe(false);
      expect(fakeDoc.body.style.getPropertyValue(UI_FONT_FAMILY_VARIABLE)).toBe("");
    } finally {
      (globalThis as unknown as { document: unknown }).document = prevDoc;
    }
  });

  it("rolls back refused and rejected writes, then clears the error on retry", async () => {
    const fakeDoc = createFakeDocument();
    const harness = createFakeConfigForm({ uiFontFamily: "Inter" });
    const controller = new UiFontController({
      form: harness.form,
      doc: fakeDoc as unknown as Document,
    });
    const set = harness.form.set;
    harness.form.set = async () => {
      harness.pushRemote({ uiFontFamily: "Recovered" });
      return false;
    };
    controller.setUiFontFamily("Refused");
    await Promise.resolve();
    expect(controller.saveFailed).toBe(true);
    expect(controller.getSnapshot()).toBe('"Recovered"');
    expect(fakeDoc.body.style.getPropertyValue(UI_FONT_FAMILY_VARIABLE)).toBe('"Recovered"');

    harness.form.set = async () => {
      throw new Error("offline");
    };
    controller.setUiFontFamily("Rejected");
    await Promise.resolve();
    expect(controller.saveFailed).toBe(true);
    expect(controller.getSnapshot()).toBe('"Recovered"');

    harness.form.set = set;
    controller.setUiFontFamily("Retry");
    harness.flushPendingWrites();
    await Promise.resolve();
    expect(controller.saveFailed).toBe(false);
    expect(controller.getSnapshot()).toBe('"Retry"');
    controller.dispose();
  });

  it("handles missing snapshots, superseded writes and late rejection after disposal", async () => {
    const fakeDoc = createFakeDocument();
    const harness = createFakeConfigForm<{ uiFontFamily: string }>(undefined);
    harness.form.set = async (_field, value) => {
      if (value === '"Accepted"') return true;
      throw new Error("offline");
    };
    const controller = new UiFontController({
      form: harness.form,
      fallbackInitial: "Boot",
      doc: fakeDoc as unknown as Document,
    });
    controller.setUiFontFamily("Rejected");
    await Promise.resolve();
    expect(controller.getSnapshot()).toBe('"Boot"');
    controller.setUiFontFamily("Rejected");
    controller.setUiFontFamily("Accepted");
    await Promise.resolve();
    expect(controller.saveFailed).toBe(false);
    expect(controller.getSnapshot()).toBe('"Accepted"');
    controller.setUiFontFamily("Rejected");
    controller.dispose();
    await Promise.resolve();
    expect(fakeDoc.body.hasAttribute(FONTS_ACTIVE_ATTRIBUTE)).toBe(false);
    expect(fakeDoc.body.style.getPropertyValue(UI_FONT_FAMILY_VARIABLE)).toBe("");
  });

  it("protects local UI font edits against stale Host write echoes and syncs system font fetches", async () => {
    const fakeDoc = createFakeDocument();
    const harness = createFakeConfigForm<{ uiFontFamily: string }>({ uiFontFamily: "" });
    const controller = new UiFontController({
      form: harness.form,
      doc: fakeDoc as unknown as Document,
    });

    // User picks font A then quickly switches to font B before write A settles.
    controller.setUiFontFamily("ChillRoundF");
    controller.setUiFontFamily("Inter Noto Sans SC, sans-serif");

    expect(controller.getSnapshot()).toBe('"Inter Noto Sans SC", sans-serif');
    expect(fakeDoc.body.style.getPropertyValue(UI_FONT_FAMILY_VARIABLE)).toBe(
      '"Inter Noto Sans SC", sans-serif',
    );
    expect(harness.writes).toEqual([
      { field: "uiFontFamily", value: '"ChillRoundF"' },
      { field: "uiFontFamily", value: '"Inter Noto Sans SC", sans-serif' },
    ]);

    // Even if a stale remote snapshot arrives while writes are pending, local selection stays intact.
    harness.pushRemote({ uiFontFamily: '"ChillRoundF"' });
    expect(controller.getSnapshot()).toBe('"Inter Noto Sans SC", sans-serif');

    harness.flushPendingWrites();
    await Promise.resolve();
    await Promise.resolve();
    expect(controller.getSnapshot()).toBe('"Inter Noto Sans SC", sans-serif');

    // Resetting to empty removes the CSS variable while keeping the active separation gate.
    controller.setUiFontFamily("");
    expect(fakeDoc.body.style.getPropertyValue(UI_FONT_FAMILY_VARIABLE)).toBe("");
    expect(fakeDoc.body.hasAttribute(FONTS_ACTIVE_ATTRIBUTE)).toBe(true);

    controller.dispose();
    expect(fakeDoc.body.hasAttribute(FONTS_ACTIVE_ATTRIBUTE)).toBe(false);

    // SystemFontsStore fetch, refresh, and reset lifecycle.
    const urls: string[] = [];
    const store = new SystemFontsStore(async (input) => {
      urls.push(input);
      return Response.json({
        fonts: [
          { family: "Inter", aliases: [], monospace: false },
          { family: "Maple Mono NF CN", aliases: [], monospace: true },
        ],
        platform: "linux",
        source: "fontconfig",
        cachedAt: 1,
      });
    });
    store.ensureLoaded();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(store.getSnapshot().status).toBe("ready");
    expect(store.getSnapshot().fonts).toHaveLength(2);
    expect(urls).toEqual(["api/fonts.system"]);

    // Subsequent ensureLoaded is a no-op once ready; refresh hits ?refresh=1.
    store.ensureLoaded();
    store.refresh();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(urls).toEqual(["api/fonts.system", "api/fonts.system?refresh=1"]);

    // Font list normalization & parsing round-trip.
    expect(normalizeFontFamily('  "Maple Mono", sans-serif, <bad>Font  ')).toBe(
      '"Maple Mono", sans-serif, "badFont"',
    );
    expect(parseFontFamilyList('"Maple Mono", sans-serif, "maple mono"')).toEqual([
      "Maple Mono",
      "sans-serif",
    ]);

    store.reset();
    expect(store.getSnapshot().status).toBe("idle");
    store.dispose();
  });
});
