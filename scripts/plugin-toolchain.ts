/**
 * Shared build, typecheck, and test toolchain for all `plugins/*` packages.
 *
 * Centralizes peer symlinking (short-circuited via `DSH_PEERS_SYNCED=1` during
 * workspace runs), `tsc --noEmit` checks, clean `lib/` Host ESM builds (with
 * optional `tsc` Stage-3 decorator emission), `window.__ModuleLoader__` browser
 * client bundle wrapping, and uniform `bun`/`node` test execution.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync, type SpawnSyncOptions, type SpawnSyncReturns } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ensurePeerSymlinks, resolveDshNodeModules, WORKSPACE_ROOT } from "./peers.ts";

export const DEFAULT_CLIENT_EXTERNALS = [
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
  "@deepseek-ai/dsh-client-ui-primitives/client",
] as const;

export interface ClientBundleSpec {
  /** Relative path from plugin root; defaults to `src/client/index.ts`. */
  readonly entry?: string;
  /** Browser CJS externals; defaults to {@link DEFAULT_CLIENT_EXTERNALS}. */
  readonly external?: readonly string[];
  /** Extra `Bun.build` `define` entries merged over `process.env.NODE_ENV = "production"`. */
  readonly define?: Readonly<Record<string, string>>;
  /** Virtual stylesheet entries embedded into `meta().stylesheets`. */
  readonly stylesheets?: Readonly<Record<string, string | (() => string | Promise<string>)>>;
  /** Emit `meta: () => ({ stylesheets: {} })` even when `stylesheets` is empty. */
  readonly includeEmptyMeta?: boolean;
}

export interface PluginBuildSpec {
  /** Plugin package name (used as `window.__ModuleLoader__` id and log prefix). */
  readonly name: string;
  /** Absolute plugin root directory (typically resolved from `import.meta.url`). */
  readonly root: string;
  /** `tsconfig` files relative to `root` verified under `--check`; defaults to `['tsconfig.json']`. */
  readonly tsconfigs?: readonly string[];
  /** Optional Host build customization; defaults to direct `Bun.build` of `src/index.ts`. */
  readonly host?: {
    readonly entry?: string;
    /** Run `tsc` before bundling to lower TC39 Stage 3 decorators. */
    readonly tscEmit?: boolean;
  };
  /** Optional browser client bundle specification (static or lazy so hooks can supply `define`). */
  readonly client?: ClientBundleSpec | (() => ClientBundleSpec | Promise<ClientBundleSpec>);
  /** Hook run after `lib/` is recreated and before Host/Client compilation. */
  readonly beforeBuild?: (ctx: {
    readonly root: string;
    readonly libDir: string;
  }) => void | Promise<void>;
  /** Hook run after Host/Client compilation completes. */
  readonly afterBuild?: (ctx: {
    readonly root: string;
    readonly libDir: string;
  }) => void | Promise<void>;
  /** Custom log line printed on success. */
  readonly summary?: () => string;
}

export type PluginTestStep =
  | {
      readonly runner: "bun";
      /** Targets relative to `root`; omitted forwards CLI args or defaults to `['tests']`. */
      readonly targets?: readonly string[];
      /** When true, CLI args replace default targets; defaults to true. */
      readonly forwardArgs?: boolean;
    }
  | {
      readonly runner: "node";
      readonly nodeArgs?: readonly string[];
      readonly targets: readonly string[];
    };

export interface PluginTestSpec {
  readonly root: string;
  /** Test steps executed in order; defaults to one `bun test` step forwarding CLI args. */
  readonly steps?: readonly PluginTestStep[];
  /** Optional hook executed before running test steps (e.g. ensure built client bundle is fresh). */
  readonly beforeTest?: () => void | Promise<void>;
}

/** Internal seam isolating subprocess execution, bundling, peer sync, and exit handling. */
export interface ToolchainHost {
  readonly argv: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  ensurePeers(): string | undefined;
  resolveDshNodeModules(): string | undefined;
  exec(
    command: string,
    args: readonly string[],
    options: SpawnSyncOptions,
  ): SpawnSyncReturns<Buffer | string>;
  bunBuild(options: Parameters<typeof Bun.build>[0]): ReturnType<typeof Bun.build>;
  exists(path: string): boolean;
  mkdir(path: string): void;
  rm(path: string): void;
  writeText(path: string, content: string): void;
  mkdtemp(prefix: string): string;
  log(message: string): void;
  error(message: string): void;
  exit(code: number): never;
}

export const defaultToolchainHost: ToolchainHost = {
  get argv() {
    return process.argv;
  },
  get env() {
    return process.env;
  },
  ensurePeers: () => ensurePeerSymlinks(),
  resolveDshNodeModules,
  exec: (command, args, options) => spawnSync(command, [...args], options),
  bunBuild: (options) => Bun.build(options),
  exists: existsSync,
  mkdir: (path) => {
    mkdirSync(path, { recursive: true });
  },
  rm: (path) => {
    rmSync(path, { recursive: true, force: true });
  },
  writeText: (path, content) => {
    writeFileSync(path, content, "utf8");
  },
  mkdtemp: (prefix) => mkdtempSync(prefix),
  log: (message) => {
    console.log(message);
  },
  error: (message) => {
    console.error(message);
  },
  exit: (code) => process.exit(code),
};

/** Resolve the plugin root directory from a script at `plugins/<name>/scripts/<file>.ts`. */
export function pluginRootFrom(scriptMetaUrl: string): string {
  return resolve(dirname(fileURLToPath(scriptMetaUrl)), "..");
}

/** Ensure peer symlinks once per workspace invocation (`DSH_PEERS_SYNCED=1` short-circuits child tasks). */
export function ensureWorkspacePeers(
  host: ToolchainHost = defaultToolchainHost,
): string | undefined {
  if (host.env.DSH_PEERS_SYNCED === "1") {
    return host.resolveDshNodeModules();
  }
  return host.ensurePeers() ?? host.resolveDshNodeModules();
}

/** Wrap a compiled browser CJS body for DSH's `window.__ModuleLoader__`. */
export function wrapModuleLoaderClient(options: {
  readonly id: string;
  readonly body: string;
  readonly stylesheets?: Readonly<Record<string, string>>;
  readonly includeEmptyMeta?: boolean;
}): string {
  const sheetEntries = Object.entries(options.stylesheets ?? {});
  const lines = [
    `/* Built by ${options.id} scripts/build.ts */`,
    ";(() => {",
    "  window.__ModuleLoader__.load({",
    `    id: ${JSON.stringify(options.id)},`,
    "    factory: (require) => {",
    "      var module = { exports: {} };",
    "      var exports = module.exports;",
    options.body,
    "      return module.exports;",
    "    },",
  ];
  if (sheetEntries.length > 0) {
    lines.push("    meta: () => ({");
    lines.push("      stylesheets: {");
    for (const [virtualPath, cssText] of sheetEntries) {
      lines.push(`        ${JSON.stringify(virtualPath)}: {`);
      lines.push(`          text: () => ${JSON.stringify(cssText)},`);
      lines.push("        },");
    }
    lines.push("      },");
    lines.push("    }),");
  } else if (options.includeEmptyMeta) {
    lines.push("    meta: () => ({ stylesheets: {} }),");
  }
  lines.push("  });");
  lines.push("})();");
  lines.push("");
  return lines.join("\n");
}

/** Run `tsc --noEmit` across one or more tsconfig paths relative to `root`. */
export function runTypechecks(
  root: string,
  tsconfigs: readonly string[] = ["tsconfig.json"],
  host: ToolchainHost = defaultToolchainHost,
): void {
  for (const rel of tsconfigs) {
    const cfgPath = join(root, rel);
    if (!host.exists(cfgPath)) continue;
    const tsc = host.exec("tsc", ["-p", cfgPath, "--noEmit"], { stdio: "inherit", env: host.env });
    if (tsc.error) {
      host.error("tsc not found on PATH; run inside `nix develop` or install typescript");
      host.exit(1);
    }
    if ((tsc.status ?? 1) !== 0) {
      host.exit(tsc.status ?? 1);
    }
  }
}

async function buildHostWithTscEmit(
  root: string,
  libDir: string,
  host: ToolchainHost,
): Promise<void> {
  const stageDir = host.mkdtemp(join(tmpdir(), "dsh-plugin-tsc-emit-"));
  const emitDir = join(stageDir, "emit");
  const emitConfigPath = join(stageDir, "tsconfig.emit.json");
  try {
    host.writeText(
      emitConfigPath,
      JSON.stringify(
        {
          extends: join(root, "tsconfig.json"),
          compilerOptions: {
            noEmit: false,
            noCheck: true,
            allowImportingTsExtensions: false,
            rewriteRelativeImportExtensions: true,
            outDir: emitDir,
            rootDir: join(root, "src"),
            typeRoots: [join(WORKSPACE_ROOT, "node_modules", "@types")],
            sourceMap: true,
          },
          include: [join(root, "src", "**", "*.ts")],
        },
        null,
        2,
      ),
    );
    const tsc = host.exec("tsc", ["-p", emitConfigPath], { stdio: "inherit", env: host.env });
    if (tsc.error) {
      host.error("tsc not found on PATH; run inside `nix develop` or install typescript");
      host.exit(1);
    }
    if ((tsc.status ?? 1) !== 0) {
      host.exit(tsc.status ?? 1);
    }
    const result = await host.bunBuild({
      entrypoints: [join(emitDir, "index.js")],
      outdir: libDir,
      target: "node",
      format: "esm",
      packages: "external",
      sourcemap: "linked",
    });
    if (!result.success) {
      for (const log of result.logs) host.error(String(log));
      host.exit(1);
    }
  } finally {
    host.rm(stageDir);
  }
}

/**
 * Execute `--check` typechecking or clean Host (+ optional Client) production build
 * for one workspace plugin.
 */
export async function buildPlugin(
  spec: PluginBuildSpec,
  host: ToolchainHost = defaultToolchainHost,
): Promise<void> {
  const checkOnly = host.argv.includes("--check");
  ensureWorkspacePeers(host);

  if (checkOnly) {
    runTypechecks(spec.root, spec.tsconfigs ?? ["tsconfig.json"], host);
    host.exit(0);
  }

  const libDir = join(spec.root, "lib");
  host.rm(libDir);
  host.mkdir(libDir);

  await spec.beforeBuild?.({ root: spec.root, libDir });

  if (spec.host?.tscEmit === true) {
    await buildHostWithTscEmit(spec.root, libDir, host);
  } else {
    const hostEntry = join(spec.root, spec.host?.entry ?? join("src", "index.ts"));
    const hostResult = await host.bunBuild({
      entrypoints: [hostEntry],
      outdir: libDir,
      target: "node",
      format: "esm",
      packages: "external",
      sourcemap: "linked",
    });
    if (!hostResult.success) {
      for (const log of hostResult.logs) host.error(String(log));
      host.exit(1);
    }
  }

  const clientSpec = typeof spec.client === "function" ? await spec.client() : spec.client;
  if (clientSpec !== undefined) {
    const clientEntry = join(spec.root, clientSpec.entry ?? join("src", "client", "index.ts"));
    const clientResult = await host.bunBuild({
      entrypoints: [clientEntry],
      target: "browser",
      format: "cjs",
      minify: false,
      external: [...(clientSpec.external ?? DEFAULT_CLIENT_EXTERNALS)],
      define: {
        "process.env.NODE_ENV": '"production"',
        ...clientSpec.define,
      },
    });
    if (!clientResult.success || clientResult.outputs.length === 0) {
      for (const log of clientResult.logs) host.error(String(log));
      host.exit(1);
    }
    const clientBody = await clientResult.outputs[0]!.text();
    const resolvedSheets: Record<string, string> = {};
    for (const [virtualPath, provider] of Object.entries(clientSpec.stylesheets ?? {})) {
      resolvedSheets[virtualPath] = typeof provider === "function" ? await provider() : provider;
    }
    const wrapped = wrapModuleLoaderClient({
      id: spec.name,
      body: clientBody,
      stylesheets: resolvedSheets,
      includeEmptyMeta: clientSpec.includeEmptyMeta,
    });
    host.writeText(join(libDir, "client.js"), wrapped);
  }

  await spec.afterBuild?.({ root: spec.root, libDir });

  if (spec.summary !== undefined) {
    host.log(spec.summary());
  } else {
    const artifacts = clientSpec !== undefined ? "lib/index.js + lib/client.js" : "lib/index.js";
    host.log(`${spec.name}: built ${artifacts}`);
  }
}

function runChecked(
  host: ToolchainHost,
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
): void {
  const res = host.exec(command, args, { cwd, stdio: "inherit", env });
  if (res.error) {
    host.error(String(res.error));
    host.exit(1);
  }
  if (res.status !== 0) host.exit(res.status ?? 1);
}

/**
 * Execute one or more test steps for a plugin with uniform peer linking,
 * `DSH_NODE_MODULES` propagation, and CLI argument forwarding.
 */
export async function runPluginTests(
  spec: PluginTestSpec,
  host: ToolchainHost = defaultToolchainHost,
): Promise<void> {
  const dshNm = ensureWorkspacePeers(host);
  await spec.beforeTest?.();

  const env: NodeJS.ProcessEnv = {
    ...host.env,
    DSH_PEERS_SYNCED: "1",
    ...(dshNm === undefined ? {} : { DSH_NODE_MODULES: dshNm }),
  };
  const cliArgs = host.argv.slice(2);
  const steps: readonly PluginTestStep[] = spec.steps ?? [{ runner: "bun", forwardArgs: true }];

  for (const step of steps) {
    let command: string;
    let args: string[];
    if (step.runner === "bun") {
      const shouldForward = step.forwardArgs !== false;
      const targets =
        shouldForward && cliArgs.length > 0
          ? cliArgs
          : (step.targets ?? ["tests"]).map((target) => join(spec.root, target));
      command = "bun";
      args = ["test", ...targets];
    } else {
      command = "node";
      args = [
        ...(step.nodeArgs ?? []),
        "--test",
        ...step.targets.map((target) => join(spec.root, target)),
      ];
    }
    runChecked(host, command, args, spec.root, env);
  }
  host.exit(0);
}

/** Run shared tests once and package scripts per plugin with `DSH_PEERS_SYNCED=1`. */
export function runWorkspaceStep(
  pluginDirs: readonly string[],
  scripts: readonly string[],
  host: ToolchainHost = defaultToolchainHost,
): void {
  const dshNm = ensureWorkspacePeers(host);
  const env: NodeJS.ProcessEnv = {
    ...host.env,
    DSH_PEERS_SYNCED: "1",
    ...(dshNm === undefined ? {} : { DSH_NODE_MODULES: dshNm }),
  };
  if (scripts.includes("test")) runChecked(host, "bun", ["test", "./scripts"], WORKSPACE_ROOT, env);
  for (const dir of pluginDirs) {
    for (const script of scripts) runChecked(host, "bun", ["run", script], dir, env);
  }
}
