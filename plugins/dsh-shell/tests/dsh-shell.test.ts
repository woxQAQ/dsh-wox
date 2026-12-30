/**
 * Behavioral integration tests for the `dsh-shell` Cordis Host plugin.
 *
 * Exercises the real Cordis plugin lifecycle, `webserver/entry-url` collection,
 * child process launch/termination, `--no-open`/SSH suppression, and error
 * redaction against a real spawned viewer process.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Context } from "@deepseek-ai/cordis";
import {
  createLaunchEnvironmentSnapshot,
  DSH_LAUNCH_ENVIRONMENT_KEY,
} from "@deepseek-ai/dsh-launch-environment";
import type { WebEntryUrl } from "@deepseek-ai/dsh-host-webserver";
import * as DshShell from "../src/index.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "dsh-shell-test-"));
  tempDirs.push(dir);
  return dir;
}

function writeFakeViewer(dir: string, scriptBody: string): string {
  const file = join(dir, "fake-viewer.mjs");
  writeFileSync(file, scriptBody);
  return file;
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Timed out waiting for condition");
}

function createHostContext(
  options: {
    entryUrl?: string;
    advertisedUrl?: string;
    profileName?: string;
    ssh?: boolean;
    onAppExit?: (code: number) => void;
  } = {},
): Context {
  const ctx = new Context();
  const advertisedUrl = options.advertisedUrl ?? "http://127.0.0.1:41234/";
  const entryUrl = options.entryUrl ?? "http://127.0.0.1:41234/?token=secret-tok-123";
  const webServer = {
    host: "127.0.0.1",
    port: 41234,
    protocol: "http:",
    getOrigin: () => advertisedUrl,
  };

  ctx.provide("webServer", webServer as never);
  ctx.provide("webApp", { getAdvertisedUrl: () => advertisedUrl });
  ctx.provide("profileContext", { name: options.profileName ?? "web" } as never);
  ctx.provide("appExit", (code: number) => {
    options.onAppExit?.(code);
  });
  if (options.ssh) {
    ctx.provide(
      DSH_LAUNCH_ENVIRONMENT_KEY,
      createLaunchEnvironmentSnapshot([
        { source: "process", values: { SSH_CONNECTION: "10.0.0.1 55555 10.0.0.2 22" } },
      ]),
    );
  }

  ctx.on("webserver/entry-url", (_baseUrl: string, entries: WebEntryUrl[]) => {
    entries.push({ label: "dsh web", url: entryUrl, open: true });
  });

  return ctx;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("dsh-shell host plugin behavior", () => {
  test("collects authenticated URL via webserver/entry-url, passes it via env (not argv), and triggers appExit(0) on close", async () => {
    const dir = makeTempDir();
    const reportPath = join(dir, "report.json");
    const viewerScript = writeFakeViewer(
      dir,
      `
      import { writeFileSync } from 'node:fs'
      writeFileSync(${JSON.stringify(reportPath)}, JSON.stringify({
        url: process.env.DSH_SHELL_URL ?? null,
        profile: process.env.DSH_SHELL_PROFILE ?? null,
        argv: process.argv.slice(2),
      }))
      setTimeout(() => process.exit(0), 60)
    `,
    );

    const exitCodes: number[] = [];
    const ctx = createHostContext({
      profileName: "work",
      entryUrl: "http://127.0.0.1:41234/?token=top-secret-token",
      onAppExit: (code) => exitCodes.push(code),
    });

    const fork = ctx.plugin(DshShell, {
      open: true,
      exitOnClose: true,
      command: process.execPath,
      args: [viewerScript],
    });

    await waitUntil(() => exitCodes.length > 0);
    expect(exitCodes).toEqual([0]);
    expect(ctx.nativeShell.isOpen()).toBe(false);

    const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
      url: string | null;
      profile: string | null;
      argv: string[];
      electronRunAsNode?: string | null;
    };
    expect(report.url).toBe("http://127.0.0.1:41234/?token=top-secret-token");
    expect(report.profile).toBe("work");
    expect(report.argv.join(" ")).not.toContain("top-secret-token");

    await fork.dispose();
  });

  test("strips ELECTRON_RUN_AS_NODE and passes Wayland Ozone flags in Linux checkout mode", async () => {
    const dir = makeTempDir();
    const reportPath = join(dir, "env-report.json");
    const viewerScript = writeFakeViewer(
      dir,
      `
      import { writeFileSync } from 'node:fs'
      writeFileSync(${JSON.stringify(reportPath)}, JSON.stringify({
        electronRunAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null,
      }))
      process.exit(0)
    `,
    );

    const ctx = createHostContext();
    const controller = new DshShell.ShellController({
      ctx,
      config: DshShell.Config({
        open: true,
        exitOnClose: false,
        command: process.execPath,
        args: [viewerScript],
      }),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    });
    controller.open();
    await waitUntil(() => !controller.isOpen());
    const report = JSON.parse(readFileSync(reportPath, "utf8")) as {
      electronRunAsNode: string | null;
    };
    expect(report.electronRunAsNode).toBeNull();
    await controller.dispose();

    const appDir = join(dir, "app");
    writeFileSync(join(dir, "dummy"), "");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(join(appDir, "package.json"), '{"main":"dist/main.cjs"}\n');

    const waylandSpec = DshShell.resolveViewerLaunch(
      { command: undefined, args: ["--extra"] },
      { devAppDir: appDir },
      dir,
      "linux",
      { WAYLAND_DISPLAY: "wayland-0" },
    );
    expect(waylandSpec.command).toBe("electron");
    expect(waylandSpec.args).toContain(`--class=${DshShell.DSH_SHELL_WM_CLASS}`);
    expect(waylandSpec.args).toContain("--ozone-platform-hint=auto");
    expect(waylandSpec.args).toContain("--enable-wayland-ime=true");
    expect(waylandSpec.args.slice(-2)).toEqual([appDir, "--extra"]);

    const macSpec = DshShell.resolveViewerLaunch(
      { command: undefined, args: [] },
      { devAppDir: appDir },
      dir,
      "darwin",
      {},
    );
    expect(macSpec).toEqual({ command: "electron", args: [appDir] });
  });

  test("keeps dsh alive when exitOnClose is false and allows reopening via ctx.nativeShell.open()", async () => {
    const dir = makeTempDir();
    const counterPath = join(dir, "count.txt");
    const viewerScript = writeFakeViewer(
      dir,
      `
      import { appendFileSync } from 'node:fs'
      appendFileSync(${JSON.stringify(counterPath)}, 'launch\\n')
      process.exit(0)
    `,
    );

    const exitCodes: number[] = [];
    const ctx = createHostContext({ onAppExit: (code) => exitCodes.push(code) });

    const fork = ctx.plugin(DshShell, {
      open: true,
      exitOnClose: false,
      command: process.execPath,
      args: [viewerScript],
    });

    const countLaunches = (): number => {
      try {
        return readFileSync(counterPath, "utf8").trim().split("\n").filter(Boolean).length;
      } catch {
        return 0;
      }
    };

    await waitUntil(
      () =>
        ctx.get("nativeShell") !== undefined && countLaunches() === 1 && !ctx.nativeShell.isOpen(),
    );
    expect(exitCodes).toEqual([]);

    ctx.nativeShell.open();
    await waitUntil(() => countLaunches() === 2 && !ctx.nativeShell.isOpen());
    expect(exitCodes).toEqual([]);

    await fork.dispose();
  });

  test("terminates the active viewer on plugin disposal without invoking appExit", async () => {
    const dir = makeTempDir();
    const markerPath = join(dir, "signals.txt");
    const viewerScript = writeFakeViewer(
      dir,
      `
      import { appendFileSync } from 'node:fs'
      appendFileSync(${JSON.stringify(markerPath)}, 'started\\n')
      process.on('SIGTERM', () => {
        appendFileSync(${JSON.stringify(markerPath)}, 'SIGTERM\\n')
        process.exit(0)
      })
      setInterval(() => {}, 1000)
    `,
    );

    const exitCodes: number[] = [];
    const ctx = createHostContext({ onAppExit: (code) => exitCodes.push(code) });

    const fork = ctx.plugin(DshShell, {
      open: true,
      exitOnClose: true,
      command: process.execPath,
      args: [viewerScript],
    });

    await waitUntil(() => {
      try {
        return readFileSync(markerPath, "utf8").includes("started");
      } catch {
        return false;
      }
    });
    expect(ctx.nativeShell.isOpen()).toBe(true);

    await fork.dispose();
    expect(exitCodes).toEqual([]);

    const log = readFileSync(markerPath, "utf8");
    expect(log).toContain("SIGTERM");
  });

  test("skips launching viewer when open is false or launched over SSH", async () => {
    const dir = makeTempDir();
    const touchedPath = join(dir, "should-not-exist");
    const viewerScript = writeFakeViewer(
      dir,
      `
      import { writeFileSync } from 'node:fs'
      writeFileSync(${JSON.stringify(touchedPath)}, 'ran')
    `,
    );

    const ctxNoOpen = createHostContext();
    const fork1 = ctxNoOpen.plugin(DshShell, {
      open: false,
      command: process.execPath,
      args: [viewerScript],
    });
    await waitUntil(() => ctxNoOpen.get("nativeShell") !== undefined);
    expect(ctxNoOpen.nativeShell.isOpen()).toBe(false);
    await fork1.dispose();

    const ctxSsh = createHostContext({ ssh: true });
    const fork2 = ctxSsh.plugin(DshShell, {
      open: true,
      command: process.execPath,
      args: [viewerScript],
    });
    await waitUntil(() => ctxSsh.get("nativeShell") !== undefined);
    expect(ctxSsh.nativeShell.isOpen()).toBe(false);
    await fork2.dispose();
  });

  test("treats non-zero viewer exit as non-fatal and redacts auth token from diagnostics", async () => {
    const dir = makeTempDir();
    const viewerScript = writeFakeViewer(
      dir,
      `
      console.error('failed opening ' + process.env.DSH_SHELL_URL)
      process.exit(2)
    `,
    );

    const exitCodes: number[] = [];
    const errors: string[] = [];
    const ctx = createHostContext({
      entryUrl: "http://127.0.0.1:41234/?token=never-leak-this",
      onAppExit: (code) => exitCodes.push(code),
    });

    const controller = new DshShell.ShellController({
      ctx,
      config: DshShell.Config({
        open: true,
        exitOnClose: true,
        command: process.execPath,
        args: [viewerScript],
      }),
      logError: (msg) => errors.push(msg),
    });

    controller.open();
    await waitUntil(() => !controller.isOpen() && errors.length > 0);

    expect(exitCodes).toEqual([]);
    expect(errors[0]).toContain("code 2");
    expect(errors[0]).not.toContain("never-leak-this");
    expect(errors[0]).toContain("[login URL]");

    await controller.dispose();
  });
});
