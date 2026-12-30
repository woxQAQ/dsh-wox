/**
 * Behavioral tests for `dsh-subprocess-fast`:
 * - Collect-mode stdout/stderr & clean runGit-style `done -> terminate -> waitForExit`
 * - Process-range containment: terminating a parent also terminates its background child
 * - LinuxScopeSelector confirmation TTL & immediate invalidation on `scopeNotStarted`
 * - Negative control: missing executable rejects with `SUBPROCESS_EXECUTABLE_NOT_FOUND`
 */

import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const dshNm = process.env.DSH_NODE_MODULES;
assert.ok(dshNm, "DSH_NODE_MODULES must point to the installed @deepseek-ai/dsh/node_modules");

const { Context } = await import(join(dshNm, "@deepseek-ai/cordis/lib/index.js"));
const { SubprocessExecutableNotFoundError } = await import(
  join(dshNm, "@deepseek-ai/dsh-subprocess/lib/index.js")
);
const { LocalSubprocessRuntime } = await import(join(pluginRoot, "lib/index.js"));

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

test("collect-mode spawn and runGit-style finally terminate/waitForExit preserve output and exit code", async () => {
  const ctx = new Context();
  ctx.plugin(LocalSubprocessRuntime);
  await new Promise((r) => setImmediate(r));

  const handle = ctx.subprocess.spawn({
    argv: ["/bin/sh", "-c", 'printf "hello-out"; printf "hello-err" >&2'],
    cwd: process.cwd(),
    graceMs: 1000,
    stdio: {
      stdin: "ignore",
      stdout: { maxBytes: 4096 },
      stderr: { maxBytes: 4096 },
    },
  });
  try {
    const outcome = await handle.done;
    assert.equal(outcome.exitCode, 0);
    assert.equal(outcome.signal, null);
    assert.equal(handle.collected.stdout.readFrom(0).text, "hello-out");
    assert.equal(handle.collected.stderr.readFrom(0).text, "hello-err");
  } finally {
    handle.terminate();
    await handle.waitForExit();
  }
});

test("terminate + waitForExit reaps both parent and background child without blocking the event loop", async () => {
  const ctx = new Context();
  ctx.plugin(LocalSubprocessRuntime);
  await new Promise((r) => setImmediate(r));

  const handle = ctx.subprocess.spawn({
    argv: ["/bin/sh", "-c", 'sleep 30 & child=$!; echo "$child"; exec sleep 30'],
    cwd: process.cwd(),
    graceMs: 500,
    stdio: {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    },
  });

  const childPid = await new Promise((resolvePid, rejectPid) => {
    let buf = "";
    const timer = setTimeout(() => rejectPid(new Error("timed out waiting for child pid")), 5000);
    handle.stdout.setEncoding("utf8");
    handle.stdout.on("data", (chunk) => {
      buf += chunk;
      const line = buf.split("\n")[0]?.trim();
      if (line && /^\d+$/.test(line)) {
        clearTimeout(timer);
        resolvePid(Number(line));
      }
    });
  });

  assert.equal(pidAlive(childPid), true, "background child should be alive before terminate");

  // Verify the event loop remains responsive while async termination runs.
  let immediateRan = false;
  const immediate = setImmediate(() => {
    immediateRan = true;
  });
  handle.terminate();
  await Promise.all([handle.done.catch(() => {}), handle.waitForExit()]);
  clearImmediate(immediate);

  assert.equal(
    pidAlive(childPid),
    false,
    "background child should be terminated after waitForExit",
  );
  assert.equal(
    immediateRan,
    true,
    "event loop should process pending callbacks during async termination",
  );
});

test("negative control: resolveExecutable rejects with SUBPROCESS_EXECUTABLE_NOT_FOUND for nonexistent command", async () => {
  const ctx = new Context();
  ctx.plugin(LocalSubprocessRuntime);
  await new Promise((r) => setImmediate(r));

  await assert.rejects(
    () => ctx.subprocess.resolveExecutable("dsh-definitely-nonexistent-binary-999999"),
    (error) =>
      error instanceof SubprocessExecutableNotFoundError &&
      error.code === "SUBPROCESS_EXECUTABLE_NOT_FOUND",
  );
});

test("cgroup v2 fast path does not skip signalling when a background child outlives a normally exiting parent", async () => {
  const ctx = new Context();
  ctx.plugin(LocalSubprocessRuntime);
  await new Promise((r) => setImmediate(r));

  const handle = ctx.subprocess.spawn({
    argv: ["/bin/sh", "-c", 'sleep 30 >/dev/null 2>&1 & echo "$!"; exit 0'],
    cwd: process.cwd(),
    graceMs: 500,
    stdio: {
      stdin: "ignore",
      stdout: { maxBytes: 4096 },
      stderr: "ignore",
    },
  });

  const outcome = await handle.done;
  assert.equal(outcome.exitCode, 0);
  const survivorPid = Number(handle.collected.stdout.readFrom(0).text.trim());
  assert.ok(
    Number.isInteger(survivorPid) && survivorPid > 0,
    "expected surviving background child PID",
  );
  assert.equal(
    pidAlive(survivorPid),
    true,
    "background child should still be alive after direct parent exits",
  );

  handle.terminate();
  await handle.waitForExit();
  assert.equal(
    pidAlive(survivorPid),
    false,
    "surviving background child must be terminated when scope is populated",
  );
});

test("resolveExecutable validates cached hits and rejects immediately if the executable is deleted", async () => {
  const ctx = new Context();
  ctx.plugin(LocalSubprocessRuntime);
  await new Promise((r) => setImmediate(r));

  const dir = mkdtempSync(join(tmpdir(), "dsh-resolve-cache-"));
  const bin = join(dir, "dsh-ephemeral-tool");
  try {
    writeFileSync(bin, "#!/bin/sh\nexit 0\n");
    chmodSync(bin, 0o755);
    const env = { PATH: dir };

    assert.equal(await ctx.subprocess.resolveExecutable("dsh-ephemeral-tool", env), bin);
    // Second lookup exercises the validated cache hit path.
    assert.equal(await ctx.subprocess.resolveExecutable("dsh-ephemeral-tool", env), bin);

    unlinkSync(bin);
    await assert.rejects(
      () => ctx.subprocess.resolveExecutable("dsh-ephemeral-tool", env),
      (error) =>
        error instanceof SubprocessExecutableNotFoundError &&
        error.code === "SUBPROCESS_EXECUTABLE_NOT_FOUND",
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("cached child environment applies explicit overrides and rejects reserved control marker", async () => {
  const ctx = new Context();
  ctx.plugin(LocalSubprocessRuntime);
  await new Promise((r) => setImmediate(r));

  const handle = ctx.subprocess.spawn({
    argv: ["/bin/sh", "-c", 'printf "%s|%s" "${DSH_FAST_TEST_VAR:-unset}" "${HOME:-unset}"'],
    cwd: process.cwd(),
    env: { DSH_FAST_TEST_VAR: "applied", HOME: undefined },
    graceMs: 1000,
    stdio: {
      stdin: "ignore",
      stdout: { maxBytes: 4096 },
      stderr: "ignore",
    },
  });
  try {
    const outcome = await handle.done;
    assert.equal(outcome.exitCode, 0);
    assert.equal(handle.collected.stdout.readFrom(0).text, "applied|unset");
  } finally {
    handle.terminate();
    await handle.waitForExit();
  }

  assert.throws(() => {
    ctx.subprocess.spawn({
      argv: ["/bin/sh", "-c", "exit 0"],
      cwd: process.cwd(),
      env: { DSH_SUBPROCESS_CONTROL: "forged" },
      graceMs: 1000,
      stdio: { stdin: "ignore", stdout: "ignore", stderr: "ignore" },
    });
  }, /DSH_SUBPROCESS_CONTROL/);
});
