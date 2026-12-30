/**
 * Deterministic behavioral tests for `HostEnvironmentCache` and `LinuxContainment`
 * across their internal seams (`EnvHostPort` and `LinuxHostPort`).
 */

import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "bun:test";
import { HostEnvironmentCache, type EnvHostPort } from "../src/host-env.ts";
import {
  LinuxContainment,
  type LinuxHostPort,
  type SystemctlResult,
} from "../src/linux-containment.ts";
import type { LinuxLaunchFiles } from "../src/runner-protocol.ts";

function createFakeEnvHost(
  initial: Record<string, string | undefined>,
  options?: {
    platform?: NodeJS.Platform;
    cwd?: string;
    executables?: Iterable<string>;
  },
) {
  let now = 1_000;
  let scrubCalls = 0;
  const env: Record<string, string | undefined> = { ...initial };
  const executables = new Set(options?.executables ?? []);
  const host: EnvHostPort = {
    platform: options?.platform ?? "linux",
    readParentEnv: () => env,
    scrubParentEnv: () => {
      scrubCalls += 1;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(env)) {
        if (v !== undefined) out[k] = v;
      }
      return out;
    },
    isExecutableFile: async (path) => executables.has(path),
    cwd: () => options?.cwd ?? "/work",
    now: () => now,
  };
  return {
    host,
    env,
    executables,
    advance: (ms: number) => {
      now += ms;
    },
    get scrubCalls() {
      return scrubCalls;
    },
  };
}

test("HostEnvironmentCache detects mutations to arbitrary parent env vars immediately and keeps instances isolated", () => {
  const first = createFakeEnvHost({ PATH: "/usr/bin", HOME: "/home/a", GIT_AUTHOR_NAME: "alice" });
  const second = createFakeEnvHost({ PATH: "/usr/bin", HOME: "/home/b" });
  const cacheA = new HostEnvironmentCache(first.host);
  const cacheB = new HostEnvironmentCache(second.host);

  assert.equal(cacheA.scrubbedBase().env.HOME, "/home/a");
  assert.equal(cacheA.scrubbedBase().env.HOME, "/home/a");
  assert.equal(first.scrubCalls, 1);
  assert.equal(cacheB.scrubbedBase().env.HOME, "/home/b");

  // Mutating an arbitrary non-12-key variable must invalidate immediately (no 1 s stale window).
  first.env.HOME = "/home/updated";
  first.env.GIT_AUTHOR_NAME = "bob";
  const updated = cacheA.scrubbedBase();
  assert.equal(updated.env.HOME, "/home/updated");
  assert.equal(updated.env.GIT_AUTHOR_NAME, "bob");
  assert.equal(first.scrubCalls, 2);
  // Second instance stays completely unaffected.
  assert.equal(cacheB.scrubbedBase().env.HOME, "/home/b");
});

test("HostEnvironmentCache enforces null-byte validation, tombstones, reserved control env, and Windows case-insensitive overrides", () => {
  const win = createFakeEnvHost(
    { Path: "C:\\Windows", HOME: "C:\\Users\\a", NODE_OPTIONS: "--x" },
    { platform: "win32" },
  );
  const cache = new HostEnvironmentCache(win.host);

  const runner = cache.runnerEnvironment("sel", "DSH_SUBPROCESS_RUNNER");
  assert.equal(runner.NODE_OPTIONS, undefined);
  assert.equal(runner.SYSTEMD_LOG_TARGET, "null");
  assert.equal(runner.DSH_SUBPROCESS_RUNNER, "sel");

  const child = cache.childEnv({ PATH: "C:\\Custom", home: undefined });
  assert.equal(child.PATH, "C:\\Custom");
  assert.equal(child.Path, undefined);
  assert.equal(child.HOME, undefined);

  assert.throws(
    () =>
      cache.targetEnvironment({
        argv: ["/bin/sh"],
        cwd: "/work",
        env: { dsh_subprocess_control: "1" },
      }),
    /DSH_SUBPROCESS_CONTROL/,
  );

  assert.throws(
    () =>
      cache.targetEnvironment({
        argv: ["/bin/sh\0bad"],
        cwd: "/work",
      }),
    /null bytes/,
  );
});

test("HostEnvironmentCache caches PATH hits until TTL expiry or file removal", async () => {
  const fake = createFakeEnvHost({ PATH: "/a:/b" }, { executables: ["/b/tool"] });
  const cache = new HostEnvironmentCache(fake.host);

  assert.equal(await cache.resolveExecutable("tool"), "/b/tool");
  fake.executables.add("/a/tool");
  // Within TTL and `/b/tool` still executable -> cache hit returns `/b/tool`.
  assert.equal(await cache.resolveExecutable("tool"), "/b/tool");
  // Removing `/b/tool` immediately evicts and discovers `/a/tool`.
  fake.executables.delete("/b/tool");
  assert.equal(await cache.resolveExecutable("tool"), "/a/tool");
});

function createFakeLinuxHarness() {
  let now = 5_000;
  let probeAvailable = true;
  let managerConfirmed = true;
  let listenerInode: string | undefined = "12345";
  let launcherIno = 100;
  let probeCount = 0;
  let spawnSyncCount = 0;
  const files = new Map<string, string>();
  const existing = new Set<string>(["/sys/fs/cgroup/user.slice/cgroup.events"]);
  const systemctlCalls: string[][] = [];
  let queryHandler: (args: readonly string[]) => Promise<SystemctlResult> = async () => ({
    status: 0,
    stdout: "",
    stderr: "",
  });

  const envFake = createFakeEnvHost({ PATH: "/usr/bin", XDG_RUNTIME_DIR: "/run/user/1000" });
  const envCache = new HostEnvironmentCache(envFake.host);

  const host: LinuxHostPort = {
    spawn: (() => {
      const child = new EventEmitter() as ReturnType<LinuxHostPort["spawn"]>;
      Object.assign(child, {
        pid: 4242,
        exitCode: null,
        signalCode: null,
        stdin: null,
        stdout: null,
        stderr: null,
        stdio: [null, null, null],
      });
      return child;
    }) as LinuxHostPort["spawn"],
    spawnSync: ((cmd: string, args?: readonly string[]) => {
      spawnSyncCount += 1;
      if (cmd === "systemd-run" && args !== undefined) {
        probeCount += 1;
        const unitArg = args.find((a) => a.startsWith("--unit=")) ?? "--unit=probe";
        const unit = `${unitArg.slice("--unit=".length)}.scope`;
        if (!probeAvailable)
          return { status: 1, stdout: "", stderr: "failed", pid: 1, output: [], signal: null };
        return {
          status: 0,
          stdout: `ActiveState=active\nControlGroup=/user.slice/${unit}\n`,
          stderr: "",
          pid: 1,
          output: [],
          signal: null,
        };
      }
      if (cmd === "systemctl" && args?.includes("--property=Version")) {
        return {
          status: managerConfirmed ? 0 : 1,
          stdout: "256",
          stderr: "",
          pid: 1,
          output: [],
          signal: null,
        };
      }
      return {
        status: 0,
        stdout: "LoadState=loaded\nActiveState=active\nTasksCurrent=3\n",
        stderr: "",
        pid: 1,
        output: [],
        signal: null,
      };
    }) as unknown as LinuxHostPort["spawnSync"],
    querySystemctl: async (_cmd, args) => {
      systemctlCalls.push([...args]);
      return queryHandler(args);
    },
    readText: (path) => {
      if (path === "/proc/net/unix") {
        if (listenerInode === undefined) return "Num RefCount Protocol Flags Type St Inode Path\n";
        return `0000: 00000002 00000000 00010000 0001 01 ${listenerInode} /run/user/1000/systemd/private\n`;
      }
      const value = files.get(path);
      if (value === undefined) {
        const err = new Error(`ENOENT: ${path}`) as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      }
      return value;
    },
    exists: (path) => existing.has(path) || files.has(path),
    statIdentity: () => ({ isFile: () => true, dev: 1, ino: launcherIno, size: 100, mtimeMs: 1 }),
    sleep: async () => {},
    now: () => now,
    readParentEnv: () => envFake.env,
    cwd: () => "/work",
    resolveRunnerInvocation: () => ["/usr/bin/node", "/fake/runner.js"],
    runnerAvailable: () => true,
    loadLinuxExecve: (() => ({})) as unknown as LinuxHostPort["loadLinuxExecve"],
    createLaunchFiles: (): LinuxLaunchFiles => {
      const req = "/tmp/fake-launch/request.json";
      existing.add(req);
      return {
        directory: "/tmp/fake-launch",
        requestPath: req,
        startupErrorPath: "/tmp/fake-launch/error.json",
      };
    },
    readStartupError: () => undefined,
    cleanupLaunchFiles: () => {},
    cleanupLaunchFilesAsync: async () => {},
    systemdRun: "systemd-run",
    systemctl: "systemctl",
    unixSocketTable: "/proc/net/unix",
    cgroupRoot: "/sys/fs/cgroup",
  };

  return {
    containment: new LinuxContainment(envCache, host, 2_000),
    files,
    existing,
    systemctlCalls,
    setQueryHandler: (fn: typeof queryHandler) => {
      queryHandler = fn;
    },
    advance: (ms: number) => {
      now += ms;
    },
    setProbeAvailable: (v: boolean) => {
      probeAvailable = v;
    },
    setManagerConfirmed: (v: boolean) => {
      managerConfirmed = v;
    },
    setListenerInode: (v: string | undefined) => {
      listenerInode = v;
    },
    bumpLauncher: () => {
      launcherIno += 1;
    },
    get probeCount() {
      return probeCount;
    },
    get spawnSyncCount() {
      return spawnSyncCount;
    },
  };
}

test("LinuxContainment caches confirmation within TTL, reprobes on launcher change or start failure", () => {
  const h = createFakeLinuxHarness();
  const d1 = h.containment.select();
  assert.equal(d1.kind, "scope");
  assert.equal(d1.reason, "probe-available");
  assert.equal(d1.cgroupParentDir, "/sys/fs/cgroup/user.slice");
  assert.equal(h.probeCount, 1);

  // Within TTL: reuses cached verdict without re-probing.
  h.advance(1_000);
  const d2 = h.containment.select();
  assert.equal(d2.kind, "scope");
  assert.equal(d2.reason, "manager-confirmed");
  assert.equal(h.probeCount, 1);

  // Past TTL with changed launcher binary: triggers fresh probe.
  h.advance(2_500);
  h.bumpLauncher();
  const d3 = h.containment.select();
  assert.equal(d3.kind, "scope");
  assert.equal(d3.probe, "launcher-changed");
  assert.equal(h.probeCount, 2);

  // Start failure invalidates immediately even within TTL.
  h.containment.reportStartFailure(d3.generation);
  const d4 = h.containment.select();
  assert.equal(d4.kind, "scope");
  assert.equal(d4.probe, "scope-not-started");
  assert.equal(h.probeCount, 3);
});

test("SystemdScopeOwner recovers from a rejected systemctl kill without poisoning pendingSignals and reads task count from cgroup v2", async () => {
  const h = createFakeLinuxHarness();
  const decision = h.containment.select();
  assert.equal(decision.kind, "scope");

  const scope = h.containment.prepareTerminal(
    {
      argv: ["/bin/sh"],
      cwd: "/work",
      rows: 24,
      cols: 80,
      terminalType: "xterm-256color",
      graceMs: 100,
    },
    { PATH: "/usr/bin" },
    decision,
  );
  const unitArg = scope.args.find((a) => a.startsWith("--unit="))!;
  const unit = `${unitArg.slice("--unit=".length)}.scope`;
  const cgroupDir = `/sys/fs/cgroup/user.slice/${unit}`;

  // Simulate bootstrap consuming request and scope becoming populated with 2 tasks.
  h.existing.delete("/tmp/fake-launch/request.json");
  h.files.set(`${cgroupDir}/cgroup.events`, "populated 1\n");
  h.files.set(`${cgroupDir}/pids.current`, "2\n");

  let directRunning = true;
  const settled = Promise.withResolvers<void>();
  const owner = scope.bindOwner({
    running: () => directRunning,
    signal: () => true,
    settled: settled.promise,
  });

  // Task count uses cgroup v2 `pids.current` without calling synchronous `systemctl show`.
  const syncBefore = h.spawnSyncCount;
  assert.equal(owner.inspectTaskCount?.(), 2);
  assert.equal(h.spawnSyncCount, syncBefore);

  // First systemctl kill rejects with a transient error; second SIGKILL succeeds and empties cgroup.
  let killAttempt = 0;
  h.setQueryHandler(async (args) => {
    if (args.includes("kill")) {
      killAttempt += 1;
      if (killAttempt === 1) throw new Error("transient dbus disconnect");
      directRunning = false;
      settled.resolve();
      h.files.set(`${cgroupDir}/cgroup.events`, "populated 0\n");
      return { status: 0, stdout: "", stderr: "" };
    }
    return { status: 0, stdout: "", stderr: "" };
  });

  owner.signal("SIGTERM");
  owner.signal("SIGKILL");
  // Must resolve cleanly instead of staying permanently rejected from the first kill failure.
  await owner.waitForExit();
  assert.equal(killAttempt, 2);
});
