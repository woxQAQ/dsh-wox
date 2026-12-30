/**
 * Behavioral tests for `scripts/plugin-toolchain.ts` across its `ToolchainHost` seam.
 */

import assert from "node:assert/strict";
import { test } from "bun:test";
import { WORKSPACE_ROOT } from "./peers.ts";
import {
  buildPlugin,
  runPluginTests,
  runWorkspaceStep,
  wrapModuleLoaderClient,
  type ToolchainHost,
} from "./plugin-toolchain.ts";

class ExitSignal extends Error {
  constructor(readonly code: number) {
    super(`exit(${code})`);
  }
}

function createFakeHost(options?: {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  existing?: Iterable<string>;
}) {
  let ensurePeersCalls = 0;
  const execCalls: Array<{ cmd: string; args: string[]; cwd?: string; env?: NodeJS.ProcessEnv }> =
    [];
  const writes = new Map<string, string>();
  const removed: string[] = [];
  const logs: string[] = [];
  const existing = new Set(options?.existing ?? ["/plugin/tsconfig.json"]);

  const host: ToolchainHost = {
    argv: options?.argv ?? ["bun", "script.ts"],
    env: options?.env ?? {},
    ensurePeers: () => {
      ensurePeersCalls += 1;
      return "/fake/dsh/node_modules";
    },
    resolveDshNodeModules: () => "/fake/dsh/node_modules",
    exec: (cmd, args, opts) => {
      execCalls.push({
        cmd,
        args: [...args],
        cwd: typeof opts.cwd === "string" ? opts.cwd : undefined,
        env: opts.env,
      });
      return { status: 0, pid: 1, output: [], stdout: "", stderr: "", signal: null };
    },
    bunBuild: async () => ({
      success: true,
      logs: [],
      outputs: [{ text: async () => "exports.ok = true;" } as never],
    }),
    exists: (path) => existing.has(path),
    mkdir: () => {},
    rm: (path) => {
      removed.push(path);
    },
    writeText: (path, content) => {
      writes.set(path, content);
    },
    mkdtemp: () => "/tmp/fake-stage",
    log: (msg) => {
      logs.push(msg);
    },
    error: (msg) => {
      logs.push(`ERR:${msg}`);
    },
    exit: (code): never => {
      throw new ExitSignal(code);
    },
  };

  return {
    host,
    execCalls,
    writes,
    removed,
    logs,
    get ensurePeersCalls() {
      return ensurePeersCalls;
    },
  };
}

test("workspace test and check run shared tests once, while build skips them", () => {
  for (const scripts of [["test"], ["typecheck", "build", "test"], ["build"]]) {
    const fake = createFakeHost();
    runWorkspaceStep(["/first", "/second"], scripts, fake.host);
    const shared = fake.execCalls.filter((call) => call.cwd === WORKSPACE_ROOT);
    assert.deepEqual(
      shared.map((call) => call.args),
      scripts.includes("test") ? [["test", "./scripts"]] : [],
    );
    for (const dir of ["/first", "/second"]) {
      assert.deepEqual(
        fake.execCalls.filter((call) => call.cwd === dir).map((call) => call.args),
        scripts.map((script) => ["run", script]),
      );
    }
  }
});

test("a failed shared suite stops the workspace with its exit code", () => {
  const { host, execCalls } = createFakeHost();
  const exec = host.exec;
  host.exec = (...args) => ({ ...exec(...args), status: 3 });
  assert.throws(
    () => runWorkspaceStep(["/first"], ["test"], host),
    (err: unknown) => err instanceof ExitSignal && err.code === 3,
  );
  assert.deepEqual(
    execCalls.map((call) => call.cwd),
    [WORKSPACE_ROOT],
  );
});

test("wrapModuleLoaderClient formats stylesheets and optional empty meta consistently", () => {
  const withCss = wrapModuleLoaderClient({
    id: "demo",
    body: "exports.a = 1;",
    stylesheets: { "src/client/demo.css": ".x { color: red; }" },
  });
  assert.ok(withCss.includes('id: "demo"'));
  assert.ok(withCss.includes('"src/client/demo.css"'));
  assert.ok(withCss.includes(".x { color: red; }"));

  const emptyMeta = wrapModuleLoaderClient({
    id: "demo-empty",
    body: "exports.a = 1;",
    includeEmptyMeta: true,
  });
  assert.ok(emptyMeta.includes("meta: () => ({ stylesheets: {} })"));

  const noMeta = wrapModuleLoaderClient({
    id: "demo-plain",
    body: "exports.a = 1;",
  });
  assert.ok(!noMeta.includes("meta:"));
});

test("buildPlugin short-circuits peer linking when DSH_PEERS_SYNCED=1 and checks multiple tsconfigs under --check", async () => {
  const fake = createFakeHost({
    argv: ["bun", "build.ts", "--check"],
    env: { DSH_PEERS_SYNCED: "1" },
    existing: ["/plugin/tsconfig.host.json", "/plugin/tsconfig.json"],
  });
  await assert.rejects(
    () =>
      buildPlugin(
        {
          name: "demo",
          root: "/plugin",
          tsconfigs: ["tsconfig.host.json", "tsconfig.json"],
        },
        fake.host,
      ),
    (err: unknown) => err instanceof ExitSignal && err.code === 0,
  );
  assert.equal(fake.ensurePeersCalls, 0);
  assert.deepStrictEqual(
    fake.execCalls.map((c) => c.args),
    [
      ["-p", "/plugin/tsconfig.host.json", "--noEmit"],
      ["-p", "/plugin/tsconfig.json", "--noEmit"],
    ],
  );
});

test("buildPlugin cleans lib/ and emits wrapped client bundle with resolved stylesheets", async () => {
  const fake = createFakeHost();
  await buildPlugin(
    {
      name: "demo",
      root: "/plugin",
      client: {
        stylesheets: { "src/client/demo.css": async () => ".demo {}" },
      },
    },
    fake.host,
  );

  assert.equal(fake.ensurePeersCalls, 1);
  assert.deepStrictEqual(fake.removed, ["/plugin/lib"]);
  const clientJs = fake.writes.get("/plugin/lib/client.js");
  assert.ok(clientJs?.includes("exports.ok = true;"));
  assert.ok(clientJs?.includes(".demo {}"));
});

test("runPluginTests forwards CLI filter arguments and propagates DSH_NODE_MODULES + DSH_PEERS_SYNCED", async () => {
  const fake = createFakeHost({
    argv: ["bun", "test.ts", "tests/focus.test.ts", "-t", "smoke"],
  });
  await assert.rejects(
    () => runPluginTests({ root: "/plugin" }, fake.host),
    (err: unknown) => err instanceof ExitSignal && err.code === 0,
  );
  assert.equal(fake.execCalls.length, 1);
  assert.equal(fake.execCalls[0]!.cmd, "bun");
  assert.deepStrictEqual(fake.execCalls[0]!.args, ["test", "tests/focus.test.ts", "-t", "smoke"]);
  assert.equal(fake.execCalls[0]!.env?.DSH_NODE_MODULES, "/fake/dsh/node_modules");
  assert.equal(fake.execCalls[0]!.env?.DSH_PEERS_SYNCED, "1");
});
