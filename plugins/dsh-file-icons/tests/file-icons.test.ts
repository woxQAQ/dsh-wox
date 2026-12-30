/**
 * End-to-end plugin contract & behavioral tests for `dsh-file-icons` (`@lobehub/assets-fileicon`):
 * 1. Package manifest (`./assets/*` export), patch, locales, safe SVG icon, Host volatile config,
 *    and packaged `lib/assets/<rev>/*.svg` integrity (zero missing assets across all mappings).
 * 2. Compiled `lib/client.js` execution inside a DSH `window.__ModuleLoader__` harness with a
 *    mutable `@deepseek-ai/dsh-client-ui-primitives/client` module table:
 *    - Full replacement of all 11 traditional + 48 stock DSH code kinds (never falls back to stock)
 *    - Rich `@lobehub/assets-fileicon` coverage (Nix, Justfile, TypeScript/TSX/d.ts/test, Bun,
 *      Rust, Go, Python, Markdown/README/LICENSE, Office/PDF/Media/Archives, prototype-safety)
 *    - Theme-aware `*_light.svg` switching via `ctx.theme` (`theme/change`) and volatile `themeAware`
 *    - Semantic workspace `FileTree` folder icons (closed/open, live toggle, clean DOM teardown)
 *    - Third-party extensibility (`iconName`, `src`, and inline `artwork` rules via `ctx.fileIcons`)
 *    - Clean HMR / disable teardown restoring exact original `ui-primitives` exports
 */

import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ColorScheme,
  FileIconsService,
  MutablePrimitivesExports,
} from "../src/client/index.ts";
import { collectReferencedLobeIcons, STOCK_KIND_TO_LOBE_ICON } from "../src/client/lobe-map.ts";
import type { FileIconsConfig } from "../src/types.ts";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

interface FakeElement {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

interface ReactiveField<T> {
  get(): T;
  set(next: T): void;
  subscribe(listener: () => void): () => void;
}

function createReactiveField<T>(initial: T): ReactiveField<T> {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(next: T) {
      if (Object.is(current, next)) return;
      current = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function renderElement(node: unknown): FakeElement {
  let current = node as FakeElement;
  while (typeof current.type === "function") {
    current = (current.type as (props: Record<string, unknown>) => FakeElement)(current.props);
  }
  return current;
}

interface BuiltHarness {
  readonly moduleId: string;
  readonly requestedExternals: readonly string[];
  readonly primitives: MutablePrimitivesExports;
  readonly originalClassifyFileType: MutablePrimitivesExports["classifyFileType"];
  readonly originalFileTypeIcon: MutablePrimitivesExports["FileTypeIcon"];
  readonly originalClassifyLinkPath: NonNullable<MutablePrimitivesExports["classifyLinkPath"]>;
  readonly stockIconCalls: number;
  readonly providedServices: Map<string, unknown>;
  readonly config: {
    readonly folderIcons: ReactiveField<boolean>;
    readonly themeAware: ReactiveField<boolean>;
  };
  readonly setTheme: (scheme: ColorScheme) => void;
  readonly disposeAll: () => void;
}

function bootBuiltClientPlugin(options?: {
  readonly inputTriggers?: unknown;
  readonly config?: Partial<FileIconsConfig>;
  readonly colorScheme?: ColorScheme;
}): BuiltHarness {
  const clientPath = join(pluginRoot, "lib", "client.js");
  expect(existsSync(clientPath)).toBe(true);
  const source = readFileSync(clientPath, "utf8");

  let captured:
    | {
        id: string;
        factory: (req: (id: string) => unknown) => {
          inject?: readonly string[];
          apply: (ctx: unknown, config?: unknown) => void;
        };
      }
    | undefined;

  const runner = new Function("window", source);
  runner({
    __ModuleLoader__: {
      load(entry: NonNullable<typeof captured>) {
        captured = entry;
      },
    },
  });
  expect(captured).toBeDefined();

  let stockIconCalls = 0;
  const originalClassifyFileType: MutablePrimitivesExports["classifyFileType"] = () =>
    "stock-original";
  const originalFileTypeIcon: MutablePrimitivesExports["FileTypeIcon"] = () => {
    stockIconCalls += 1;
    return { type: "stock-file-type-icon", props: {} } as unknown as ReturnType<
      MutablePrimitivesExports["FileTypeIcon"]
    >;
  };
  const originalClassifyLinkPath: NonNullable<MutablePrimitivesExports["classifyLinkPath"]> = () =>
    "other";

  const primitives: MutablePrimitivesExports = {
    FileTypeIcon: originalFileTypeIcon,
    classifyFileType: originalClassifyFileType,
    classifyLinkPath: originalClassifyLinkPath,
  };

  let idCounter = 0;
  const fakeReact = {
    useId: () => `:r${++idCounter}:`,
    useSyncExternalStore: <T>(_sub: unknown, get: () => T) => get(),
  };
  const fakeJsxRuntime = {
    jsx: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
    jsxs: (type: unknown, props: Record<string, unknown>) => ({ type, props }),
  };

  const requestedExternals: string[] = [];
  const clientExports = captured!.factory((specifier) => {
    requestedExternals.push(specifier);
    if (specifier === "react") return fakeReact;
    if (specifier === "react/jsx-runtime") return fakeJsxRuntime;
    if (specifier === "@deepseek-ai/dsh-client-ui-primitives/client") return primitives;
    throw new Error(`Unexpected browser runtime require: ${specifier}`);
  });

  expect(clientExports.inject).toEqual([]);
  expect(typeof clientExports.apply).toBe("function");

  const providedServices = new Map<string, unknown>();
  const cleanups: Array<() => void> = [];
  let activeScheme: ColorScheme = options?.colorScheme ?? "dark";
  const themeListeners = new Set<(snapshot: { active: { colorScheme: ColorScheme } }) => void>();

  const fakeTheme = {
    getTheme: () => ({ active: { colorScheme: activeScheme } }),
  };

  const fakeCtx = {
    effect(fn: () => void | (() => void)) {
      const dispose = fn();
      if (typeof dispose === "function") cleanups.push(dispose);
      return () => {
        if (typeof dispose === "function") dispose();
      };
    },
    reflect: {
      provide(serviceName: string, service: unknown) {
        providedServices.set(serviceName, service);
        return () => {
          providedServices.delete(serviceName);
        };
      },
    },
    inject(deps: readonly string[], callback: (sub: unknown) => void) {
      if (deps.includes("inputTriggers") && options?.inputTriggers) {
        callback({ inputTriggers: options.inputTriggers, effect: fakeCtx.effect });
      }
      if (deps.includes("theme")) {
        callback({
          get: (key: string) => (key === "theme" ? fakeTheme : undefined),
          effect: fakeCtx.effect,
          on: (
            event: string,
            listener: (snapshot: { active: { colorScheme: ColorScheme } }) => void,
          ) => {
            if (event === "theme/change") {
              themeListeners.add(listener);
              return () => {
                themeListeners.delete(listener);
              };
            }
            return () => {};
          },
        });
      }
    },
  };

  const config = {
    folderIcons: createReactiveField(options?.config?.folderIcons ?? true),
    themeAware: createReactiveField(options?.config?.themeAware ?? true),
  };

  clientExports.apply(fakeCtx, config);

  return {
    moduleId: captured!.id,
    requestedExternals,
    primitives,
    originalClassifyFileType,
    originalFileTypeIcon,
    originalClassifyLinkPath,
    get stockIconCalls() {
      return stockIconCalls;
    },
    providedServices,
    config,
    setTheme(scheme: ColorScheme) {
      activeScheme = scheme;
      for (const listener of [...themeListeners]) {
        listener({ active: { colorScheme: scheme } });
      }
    },
    disposeAll() {
      for (let i = cleanups.length - 1; i >= 0; i--) {
        cleanups[i]!();
      }
    },
  };
}

describe("composer @ references", () => {
  it("orders only native file candidates and restores early and late sources", async () => {
    const session = { name: "task", icon: "session", value: "session-id" };
    const rows = [
      { name: "z.ts", icon: "file", value: "ts" },
      { name: "src/", icon: "folder", drill: true, value: "src", section: "Files" },
      { name: "a.md", icon: "file", value: "md" },
      { name: "docs/", icon: "folder", drill: true, value: "docs" },
      session,
    ];
    const candidates = async () => rows;
    const source = { trigger: "@", name: "reference", candidates };
    const unrelated = { ...source, trigger: "/" };
    const triggers = {
      live: { sources: [source, unrelated] },
      registerSource(entry: typeof source) {
        this.live.sources.push(entry);
        return () => {
          this.live.sources.splice(this.live.sources.indexOf(entry), 1);
        };
      },
    };
    const original = triggers.registerSource;
    const h = bootBuiltClientPlugin({ inputTriggers: triggers });
    const request = { signal: new AbortController().signal };
    const fetchRows = (entry: typeof source) =>
      Reflect.apply(entry.candidates, entry, [{}, request]);
    const result = await fetchRows(source);
    expect(result.map((row: { value: string }) => row.value)).toEqual([
      "src",
      "docs",
      "ts",
      "md",
      "session-id",
    ]);
    expect(result[0]).toMatchObject({ name: "src/", drill: true, section: "Files" });
    expect(result[4]).toBe(session);
    expect(renderElement(result[0].icon({ size: 14 })).props.src).toContain("/folder-src.svg");
    expect(renderElement(result[2].icon({ size: 14 })).props.src).toContain("/typescript.svg");
    expect(unrelated.candidates).toBe(candidates);
    expect(rows[0]?.icon).toBe("file");
    triggers.live.sources.splice(0, 1);
    const late = { ...source, candidates };
    const remove = triggers.registerSource(late);
    expect((await fetchRows(late))[0].value).toBe("src");
    remove();
    expect(late.candidates).toBe(candidates);
    h.disposeAll();
    expect(source.candidates).toBe(candidates);
    expect(triggers.registerSource).toBe(original);
  });
});

describe("dsh-file-icons bundle, manifest & @lobehub/assets-fileicon package integrity", () => {
  it("publishes valid exports, Host volatile config, and every referenced SVG under lib/assets/<rev>/", async () => {
    const pkg = JSON.parse(readFileSync(join(pluginRoot, "package.json"), "utf8"));
    expect(pkg.name).toBe("dsh-file-icons");
    expect(pkg.exports["."]).toBe("./lib/index.js");
    expect(pkg.exports["./client"]).toBe("./lib/client.js");
    expect(pkg.exports["./assets/*"]).toBe("./lib/assets/*");
    expect(pkg.exports["./icon"]).toBe("./icon.svg");
    expect(pkg.dsh.bundle.patch).toBe("./cordis.patch.yml");
    expect(pkg.dsh.client.platform).toBe("web");
    expect(pkg.dsh.client.immediately).toBe(true);
    expect(pkg.dsh.client.inject).toContain("@deepseek-ai/dsh-client-ui-primitives");
    expect(pkg.dsh.client.external).toContain("@deepseek-ai/dsh-client-ui-primitives/client");

    const patch = readFileSync(join(pluginRoot, "cordis.patch.yml"), "utf8");
    expect(patch).toContain("id: file-icons");
    expect(patch).toContain("name: dsh-file-icons");

    const enLocale = JSON.parse(readFileSync(join(pluginRoot, "locale", "en.json"), "utf8"));
    const zhLocale = JSON.parse(readFileSync(join(pluginRoot, "locale", "zh.json"), "utf8"));
    expect(enLocale.meta.title.length).toBeGreaterThan(0);
    expect(zhLocale.meta.title.length).toBeGreaterThan(0);

    const iconSvg = readFileSync(join(pluginRoot, "icon.svg"), "utf8");
    expect(iconSvg).toContain('viewBox="0 0 36 36"');
    expect(iconSvg).not.toMatch(/<script|onload|onerror|<style/i);

    // Verify packaged `@lobehub/assets-fileicon` SVG directory & every referenced icon exists.
    const assetsParent = join(pluginRoot, "lib", "assets");
    expect(existsSync(assetsParent)).toBe(true);
    const revDirs = readdirSync(assetsParent);
    expect(revDirs.length).toBe(1);
    const assetsDir = join(assetsParent, revDirs[0]!);
    const svgFiles = readdirSync(assetsDir).filter((name) => name.endsWith(".svg"));
    expect(svgFiles.length).toBeGreaterThanOrEqual(900);

    const svgStems = new Set(svgFiles.map((name) => name.slice(0, -4)));
    for (const referenced of collectReferencedLobeIcons()) {
      expect(svgStems.has(referenced)).toBe(true);
    }

    // Verify Host volatile config contract.
    const hostPath = join(pluginRoot, "lib", "index.js");
    expect(existsSync(hostPath)).toBe(true);
    const hostMod = await import(hostPath);
    expect(hostMod.name).toBe("file-icons");
    expect(typeof hostMod.apply).toBe("function");

    const defaults = hostMod.Config({});
    expect(defaults.folderIcons.get()).toBe(true);
    expect(defaults.themeAware.get()).toBe(true);

    const custom = hostMod.Config({ folderIcons: false, themeAware: false });
    expect(custom.folderIcons.get()).toBe(false);
    expect(custom.themeAware.get()).toBe(false);
  });
});

describe("dsh-file-icons runtime behavior on built lib/client.js", () => {
  it("replaces every stock DSH FileType and modern developer file with @lobehub/assets-fileicon SVGs without calling stock renderer", () => {
    const h = bootBuiltClientPlugin({ colorScheme: "dark" });
    expect(h.moduleId).toBe("dsh-file-icons");
    expect(new Set(h.requestedExternals)).toEqual(
      new Set(["react", "react/jsx-runtime", "@deepseek-ai/dsh-client-ui-primitives/client"]),
    );

    // 1. Every stock DSH explicit `kind` (11 traditional + 48 code) renders as a LobeHub `<img>`.
    for (const [stockKind, expectedIcon] of STOCK_KIND_TO_LOBE_ICON.entries()) {
      const el = renderElement(
        h.primitives.FileTypeIcon({ kind: stockKind as never, size: 20, className: "tile" }),
      );
      expect(el.type).toBe("img");
      expect(el.props.width).toBe(20);
      expect(el.props.height).toBe(20);
      expect(el.props.className).toBe("tile");
      expect(el.props["data-lobe-file-icon"]).toBe(expectedIcon);
      expect(String(el.props.src)).toMatch(
        new RegExp(`^plugins/dsh-file-icons/assets/lobe-[^/]+/${expectedIcon}\\.svg$`),
      );
    }

    // 2. Path-based & FileTree (`kind={classifyFileType(name)}`) rendering across diverse real-world paths.
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ["flake.nix", "nix", "code"],
      ["flake.lock", "nix", "code"],
      ["Justfile", "robot", "code"],
      ["scripts/ci.just", "robot", "code"],
      ["src/App.tsx", "react_ts", "code"],
      ["src/types.d.ts", "typescript-def", "code"],
      ["tests/app.test.ts", "test-ts", "code"],
      ["package.json", "nodejs", "code"],
      ["bunfig.toml", "bun", "code"],
      ["pnpm-lock.yaml", "pnpm", "code"],
      ["tsconfig.json", "tsconfig", "code"],
      ["Cargo.toml", "rust", "code"],
      ["src/main.rs", "rust", "code"],
      ["go.mod", "go-mod", "code"],
      ["README.md", "readme", "other"],
      ["LICENSE", "certificate", "other"],
      ["docs/guide.mdx", "mdx", "other"],
      ["paper.typ", "typst", "document"],
      ["report.pdf", "pdf", "document"],
      ["budget.xlsx", "table", "document"],
      ["slides.pptx", "powerpoint", "document"],
      ["spec.docx", "word", "document"],
      ["logo.svg", "svg", "image"],
      ["photo.png", "image", "image"],
      ["demo.mp4", "video", "other"],
      ["archive.tar.gz", "zip", "other"],
      [".env.local", "tune", "code"],
      ["C:\\repo\\Dockerfile.prod", "docker", "code"],
      ["constructor", "file", "other"],
      ["__proto__", "file", "other"],
      ["unknown-file", "file", "other"],
    ];

    for (const [path, expectedIcon, expectedLink] of cases) {
      const classified = h.primitives.classifyFileType(path);
      expect(classified).toBe(expectedIcon);
      expect(h.primitives.classifyLinkPath!(path)).toBe(expectedLink);

      // FileTree pattern: <FileTypeIcon kind={classifyFileType(name)} size={16} />
      const treeEl = renderElement(
        h.primitives.FileTypeIcon({ kind: classified as never, size: 16 }),
      );
      expect(treeEl.type).toBe("img");
      expect(treeEl.props["data-lobe-file-icon"]).toBe(expectedIcon);
      expect(treeEl.props.width).toBe(16);

      // Card pattern: <FileTypeIcon path={path} /> (defaults to size 28)
      const cardEl = renderElement(h.primitives.FileTypeIcon({ path }));
      expect(cardEl.type).toBe("img");
      expect(cardEl.props["data-lobe-file-icon"]).toBe(expectedIcon);
      expect(cardEl.props.width).toBe(28);
    }

    // Stock FileTypeIcon renderer is never invoked once the bridge is active.
    expect(h.stockIconCalls).toBe(0);

    h.disposeAll();
  });

  it("switches *_light.svg variants reactively on theme changes, resolves semantic folders, supports extensions, and tears down cleanly", () => {
    const h = bootBuiltClientPlugin({ colorScheme: "dark" });
    const fileIcons = h.providedServices.get("fileIcons") as FileIconsService;
    expect(fileIcons).toBeDefined();

    // Dark mode uses base SVG for icons with light variants (e.g. bun, pnpm, next, vercel).
    const darkBun = renderElement(h.primitives.FileTypeIcon({ path: "bunfig.toml", size: 16 }));
    expect(String(darkBun.props.src)).toMatch(/\/bun\.svg$/);

    // Switch DSH theme to light -> automatically picks `bun_light.svg` and `folder-intellij_light.svg`.
    h.setTheme("light");
    const lightBun = renderElement(h.primitives.FileTypeIcon({ path: "bunfig.toml", size: 16 }));
    expect(String(lightBun.props.src)).toMatch(/\/bun_light\.svg$/);
    expect(fileIcons.resolveFolderUrl(".idea", false)).toMatch(/\/folder-intellij_light\.svg$/);
    expect(fileIcons.resolveFolderUrl(".idea", true)).toMatch(/\/folder-intellij-open_light\.svg$/);

    // Disable `themeAware` live -> reverts to base SVG even in light theme.
    h.config.themeAware.set(false);
    const nonAwareBun = renderElement(h.primitives.FileTypeIcon({ path: "bunfig.toml", size: 16 }));
    expect(String(nonAwareBun.props.src)).toMatch(/\/bun\.svg$/);

    // Re-enable `themeAware` and check semantic folder URLs (closed & open).
    h.config.themeAware.set(true);
    expect(fileIcons.resolveFolderUrl("plugins/dsh-file-icons/src", false)).toMatch(
      /\/folder-src\.svg$/,
    );
    expect(fileIcons.resolveFolderUrl("plugins/dsh-file-icons/src", true)).toMatch(
      /\/folder-src-open\.svg$/,
    );
    expect(fileIcons.resolveFolderUrl("tests", false)).toMatch(/\/folder-test\.svg$/);
    expect(fileIcons.resolveFolderUrl("docs", true)).toMatch(/\/folder-docs-open\.svg$/);
    expect(fileIcons.resolveFolderUrl("nix", false)).toMatch(/\/folder-config\.svg$/);
    expect(fileIcons.resolveFolderUrl("random-dir", false)).toMatch(/\/folder\.svg$/);
    expect(fileIcons.resolveFolderUrl("random-dir", true)).toMatch(/\/folder-open\.svg$/);

    // Explicit semantic folder kinds through `FileTypeIcon`.
    const folderEl = renderElement(
      h.primitives.FileTypeIcon({ kind: "folder-open:scripts" as never, size: 16 }),
    );
    expect(folderEl.type).toBe("img");
    expect(String(folderEl.props.src)).toMatch(/\/folder-scripts-open\.svg$/);

    // Third-party plugin extensibility: `iconName` rule, `src` rule, and inline `artwork` rule.
    const disposeCustomAsset = fileIcons.register({
      id: "acme-config",
      fileNames: ["acme.config"],
      iconName: "settings",
    });
    expect(h.primitives.classifyFileType("acme.config")).toBe("acme-config");
    const customAssetEl = renderElement(
      h.primitives.FileTypeIcon({ path: "acme.config", size: 16 }),
    );
    expect(customAssetEl.type).toBe("img");
    expect(String(customAssetEl.props.src)).toMatch(/\/settings\.svg$/);
    disposeCustomAsset();

    const disposeArtwork = fileIcons.register({
      id: "custom-vec",
      extensions: ["cvec"],
      artwork:
        '<defs><linearGradient id="__DSH_FILE_ICON_INSTANCE__g"/></defs><rect x="1" y="1" width="18" height="18" rx="4" fill="#239DAD"/>',
    });
    const artworkEl = renderElement(h.primitives.FileTypeIcon({ path: "demo.cvec", size: 16 }));
    expect(artworkEl.type).toBe("svg");
    const html = (artworkEl.props.dangerouslySetInnerHTML as { __html: string }).__html;
    expect(html).toContain("#239DAD");
    expect(html).not.toContain("__DSH_FILE_ICON_INSTANCE__");
    expect(html).toMatch(/id="dsh-file-icon-r\d+g"/);
    disposeArtwork();
    expect(h.primitives.classifyFileType("demo.cvec")).toBe("file");

    // Full plugin teardown (disable / HMR reload) restores exact original exports and drops service.
    h.disposeAll();
    expect(h.providedServices.has("fileIcons")).toBe(false);
    expect(h.primitives.classifyFileType).toBe(h.originalClassifyFileType);
    expect(h.primitives.FileTypeIcon).toBe(h.originalFileTypeIcon);
    expect(h.primitives.classifyLinkPath).toBe(h.originalClassifyLinkPath);
  });

  it("syncs workspace FileTree directory CSS variables and cleans up style/properties when folderIcons toggles or plugin disposes", async () => {
    const { installFolderTreeIcons } = await import("../src/client/folder-tree.ts");
    const { FileIconRegistry } = await import("../src/client/registry.ts");

    const registry = new FileIconRegistry();
    registry.setColorScheme("dark");

    // Lightweight DOM double covering the exact selector & style contract used by `installFolderTreeIcons`.
    const createStyleBag = () => {
      const map = new Map<string, string>();
      return {
        getPropertyValue: (k: string) => map.get(k) ?? "",
        setProperty: (k: string, v: string) => {
          map.set(k, v);
        },
        removeProperty: (k: string) => {
          map.delete(k);
        },
        snapshot: () => Object.fromEntries(map),
      };
    };

    const mkDirRow = (path: string, expanded: boolean) => {
      let isExpanded = expanded;
      const style = createStyleBag();
      const button = {
        getAttribute: (name: string) => (name === "aria-expanded" ? String(isExpanded) : null),
      };
      return {
        style,
        setExpanded(next: boolean) {
          isExpanded = next;
        },
        getAttribute: (name: string) => (name === "data-files-path" ? path : null),
        querySelector: () => button,
      };
    };

    const srcRow = mkDirRow("plugins/dsh-file-icons/src", false);
    const ideaRow = mkDirRow(".idea", true);
    const rows = [srcRow, ideaRow];
    const headChildren: Array<{
      attrs: Map<string, string>;
      textContent: string;
      remove: () => void;
    }> = [];

    const fakeDoc = {
      head: {
        appendChild(el: { attrs: Map<string, string>; textContent: string; remove: () => void }) {
          headChildren.push(el);
        },
      },
      body: {},
      createElement(_tag: string) {
        const el = {
          attrs: new Map<string, string>(),
          textContent: "",
          setAttribute(k: string, v: string) {
            el.attrs.set(k, v);
          },
          remove() {
            const idx = headChildren.indexOf(el);
            if (idx >= 0) headChildren.splice(idx, 1);
          },
        };
        return el;
      },
      querySelectorAll: () => rows,
    };

    const dispose = installFolderTreeIcons(registry, fakeDoc as unknown as Document);
    expect(headChildren.length).toBe(1);
    expect(headChildren[0]!.textContent).toContain('li[data-files-entry="directory"]');
    expect(srcRow.style.getPropertyValue("--dsh-lobe-folder-icon")).toContain("folder-src.svg");
    expect(ideaRow.style.getPropertyValue("--dsh-lobe-folder-icon")).toContain(
      "folder-intellij-open.svg",
    );

    // Switching to light theme updates `.idea` row to `folder-intellij-open_light.svg`.
    registry.setColorScheme("light");
    expect(ideaRow.style.getPropertyValue("--dsh-lobe-folder-icon")).toContain(
      "folder-intellij-open_light.svg",
    );

    // Disabling `folderIcons` removes the injected stylesheet and clears inline CSS variables.
    registry.setFolderIconsEnabled(false);
    expect(headChildren.length).toBe(0);
    expect(srcRow.style.getPropertyValue("--dsh-lobe-folder-icon")).toBe("");
    expect(ideaRow.style.getPropertyValue("--dsh-lobe-folder-icon")).toBe("");

    // Re-enabling restores them, and final dispose cleans everything up.
    srcRow.setExpanded(true);
    registry.setFolderIconsEnabled(true);
    expect(headChildren.length).toBe(1);
    expect(srcRow.style.getPropertyValue("--dsh-lobe-folder-icon")).toContain(
      "folder-src-open.svg",
    );

    dispose();
    expect(headChildren.length).toBe(0);
    expect(srcRow.style.getPropertyValue("--dsh-lobe-folder-icon")).toBe("");
  });
});
