/**
 * Desktop shell viewer lifecycle controller owned by the Cordis Host plugin.
 *
 * The authenticated entry URL is collected in-process via `webserver/entry-url`
 * and passed to the Electron viewer over environment variables (`DSH_SHELL_URL`),
 * never through argv or stdout scraping.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-app-boot";
import type {} from "@deepseek-ai/dsh-cmdline";
import type { WebEntryUrl } from "@deepseek-ai/dsh-host-webserver";
import type {} from "@deepseek-ai/dsh-web-app";
import type { Config } from "./config.ts";

/** Environment variable carrying the authenticated entry URL into the Electron viewer. */
export const DSH_SHELL_URL_ENV = "DSH_SHELL_URL";

/** Environment variable carrying the active DSH profile name into the Electron viewer. */
export const DSH_SHELL_PROFILE_ENV = "DSH_SHELL_PROFILE";

/** Window class / Wayland app_id matching the desktop entry's `StartupWMClass`. */
export const DSH_SHELL_WM_CLASS = "dev.woxqaq.dsh";

/** Grace period before escalating a closing viewer from SIGTERM to SIGKILL. */
export const VIEWER_CLOSE_TIMEOUT_MS = 2_000;

/** Build-time viewer locator generated into `lib/runtime.json`. */
export interface RuntimeMetadata {
  readonly viewerCommand?: string;
  readonly devAppDir?: string;
}

/** Resolved command and arguments used to launch the desktop viewer. */
export interface ViewerLaunchSpec {
  readonly command: string;
  readonly args: string[];
}

/** Public Cordis service exposed as `ctx.nativeShell`. */
export interface NativeShellService {
  /** Whether a desktop viewer window process is currently running. */
  isOpen(): boolean;
  /** Launch the desktop viewer window if it is not already open. */
  open(): void;
  /** Terminate the active desktop viewer window without triggering `exitOnClose`. */
  close(): Promise<void>;
}

declare module "@deepseek-ai/cordis" {
  interface Context {
    /** Desktop shell lifecycle controller; present while `dsh-shell` is active. */
    nativeShell: NativeShellService;
  }
}

/** Strip auth tokens and the raw entry URL from diagnostic output. */
export function redactDiagnostics(text: string, entryUrl?: string): string {
  let cleaned = text;
  if (entryUrl !== undefined && entryUrl.length > 0) {
    cleaned = cleaned.replaceAll(entryUrl, "[login URL]");
  }
  return cleaned.replace(/([?&]token=)[^\s&#]+/gi, "$1[redacted]");
}

/** Load optional `runtime.json` placed beside the built plugin bundle. */
export function readRuntimeMetadata(moduleUrl: string = import.meta.url): RuntimeMetadata {
  const dir = dirname(fileURLToPath(moduleUrl));
  const runtimePath = join(dir, "runtime.json");
  if (!existsSync(runtimePath)) return {};
  try {
    const parsed: unknown = JSON.parse(readFileSync(runtimePath, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return {};
    const record = parsed as Record<string, unknown>;
    return {
      ...(typeof record.viewerCommand === "string" && record.viewerCommand.trim().length > 0
        ? { viewerCommand: record.viewerCommand.trim() }
        : {}),
      ...(typeof record.devAppDir === "string" && record.devAppDir.trim().length > 0
        ? { devAppDir: record.devAppDir.trim() }
        : {}),
    };
  } catch {
    return {};
  }
}

/** Resolve the package root directory from the compiled module location. */
export function resolvePackageDir(moduleUrl: string = import.meta.url): string {
  return dirname(dirname(fileURLToPath(moduleUrl)));
}

/** Platform flags passed to `electron` when running directly from a source checkout. */
export function electronPlatformArgs(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  if (platform !== "linux") return [];
  const args = [`--class=${DSH_SHELL_WM_CLASS}`];
  const hasWayland =
    typeof env.WAYLAND_DISPLAY === "string" && env.WAYLAND_DISPLAY.trim().length > 0;
  if (hasWayland && env.DSH_SHELL_FORCE_X11 !== "1") {
    args.push(
      "--ozone-platform-hint=auto",
      "--enable-features=WaylandWindowDecorations",
      "--enable-wayland-ime=true",
    );
  }
  return args;
}

/** Resolve the executable and arguments for the Electron viewer. */
export function resolveViewerLaunch(
  config: Pick<Config, "command" | "args">,
  metadata: RuntimeMetadata,
  pkgDir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): ViewerLaunchSpec {
  const explicit = config.command?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return { command: explicit, args: [...config.args] };
  }
  if (metadata.viewerCommand !== undefined && metadata.viewerCommand.length > 0) {
    return { command: metadata.viewerCommand, args: [...config.args] };
  }
  if (metadata.devAppDir !== undefined && existsSync(join(metadata.devAppDir, "package.json"))) {
    return {
      command: "electron",
      args: [...electronPlatformArgs(platform, env), metadata.devAppDir, ...config.args],
    };
  }
  const bundledAppDir = join(pkgDir, "app");
  if (existsSync(join(bundledAppDir, "package.json"))) {
    return {
      command: "electron",
      args: [...electronPlatformArgs(platform, env), bundledAppDir, ...config.args],
    };
  }
  throw new Error(
    "dsh-shell: viewer executable not found; build the plugin with Nix (DSH_SHELL_VIEWER_BIN), " +
      "run in a source checkout with `electron`, or configure `command` in cordis.patch.yml",
  );
}

/** Collect the authenticated entry URL directly from mounted `webServer` providers. */
export function collectEntryUrl(ctx: Context): string {
  const baseUrl = ctx.webApp.getAdvertisedUrl();
  const entries: WebEntryUrl[] = [];
  ctx.emit(ctx.webServer, "webserver/entry-url", baseUrl, entries);
  return entries.find((entry) => entry.open)?.url ?? entries[0]?.url ?? baseUrl;
}

/** Whether a Linux environment lacks both X11 and Wayland displays. */
export function isHeadlessLinux(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (platform !== "linux") return false;
  const hasDisplay = typeof env.DISPLAY === "string" && env.DISPLAY.trim().length > 0;
  const hasWayland =
    typeof env.WAYLAND_DISPLAY === "string" && env.WAYLAND_DISPLAY.trim().length > 0;
  return !hasDisplay && !hasWayland;
}

export interface ShellControllerOptions {
  readonly ctx: Context;
  readonly config: Config;
  readonly metadata?: RuntimeMetadata;
  readonly pkgDir?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly closeTimeoutMs?: number;
  readonly logError?: (message: string) => void;
  readonly logInfo?: (message: string) => void;
}

/** Manages the Electron viewer child process for one mounted `dsh-shell` plugin scope. */
export class ShellController implements NativeShellService {
  private activeChild: ChildProcess | null = null;
  private closing = false;
  private disposed = false;
  private closePromise: Promise<void> | null = null;

  private readonly ctx: Context;
  private readonly config: Config;
  private readonly metadata: RuntimeMetadata;
  private readonly pkgDir: string;
  private readonly platform: NodeJS.Platform;
  private readonly env: NodeJS.ProcessEnv;
  private readonly closeTimeoutMs: number;
  private readonly logError: (message: string) => void;
  private readonly logInfo: (message: string) => void;

  constructor(options: ShellControllerOptions) {
    this.ctx = options.ctx;
    this.config = options.config;
    this.metadata = options.metadata ?? readRuntimeMetadata();
    this.pkgDir = options.pkgDir ?? resolvePackageDir();
    this.platform = options.platform ?? process.platform;
    this.env = options.env ?? process.env;
    this.closeTimeoutMs = options.closeTimeoutMs ?? VIEWER_CLOSE_TIMEOUT_MS;
    this.logError = options.logError ?? ((msg) => console.error(msg));
    this.logInfo = options.logInfo ?? ((msg) => console.log(msg));
  }

  isOpen(): boolean {
    return this.activeChild !== null;
  }

  open(): void {
    if (this.disposed || this.activeChild !== null) return;

    if (this.config.command === undefined && isHeadlessLinux(this.platform, this.env)) {
      this.logInfo(
        "dsh-shell: no graphical display detected (DISPLAY / WAYLAND_DISPLAY unset); skipping desktop window",
      );
      return;
    }

    let spec: ViewerLaunchSpec;
    try {
      spec = resolveViewerLaunch(this.config, this.metadata, this.pkgDir, this.platform, this.env);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      this.logError(`${reason}; use the dsh web URL printed at startup`);
      return;
    }

    const entryUrl = collectEntryUrl(this.ctx);
    const profileName = this.ctx.get("profileContext")?.name ?? "web";

    // Strip ELECTRON_RUN_AS_NODE if inherited from an Electron-based IDE terminal.
    const childEnv: NodeJS.ProcessEnv = {
      ...this.env,
      [DSH_SHELL_URL_ENV]: entryUrl,
      [DSH_SHELL_PROFILE_ENV]: profileName,
    };
    delete childEnv.ELECTRON_RUN_AS_NODE;

    let child: ChildProcess;
    try {
      child = spawn(spec.command, spec.args, {
        env: childEnv,
        stdio: ["ignore", "ignore", "pipe"],
      });
    } catch (error) {
      const reason = redactDiagnostics(
        error instanceof Error ? error.message : String(error),
        entryUrl,
      );
      this.logError(
        `dsh-shell: could not launch desktop shell (${reason}); use the dsh web URL printed at startup`,
      );
      return;
    }

    this.activeChild = child;
    this.closing = false;

    let stderrBuffer = "";
    child.stderr?.setEncoding("utf8");
    child.stderr?.on("data", (chunk: string) => {
      stderrBuffer += chunk;
      if (stderrBuffer.length > 8192) {
        stderrBuffer = stderrBuffer.slice(-8192);
      }
    });

    child.once("error", (error: Error) => {
      if (this.activeChild === child) {
        this.activeChild = null;
      }
      if (this.disposed || this.closing) return;
      const reason = redactDiagnostics(error.message, entryUrl);
      this.logError(
        `dsh-shell: could not launch desktop shell (${reason}); use the dsh web URL printed at startup`,
      );
    });

    child.once("exit", (code, signal) => {
      if (this.activeChild === child) {
        this.activeChild = null;
      }
      if (this.disposed || this.closing) return;

      if (code === 0) {
        if (this.config.exitOnClose) {
          this.ctx.get("appExit")?.(0);
        }
        return;
      }

      const firstErr = redactDiagnostics(stderrBuffer.trim().split(/\r?\n/u)[0] ?? "", entryUrl);
      const status = signal !== null ? `signal ${signal}` : `code ${String(code ?? "unknown")}`;
      const detail = firstErr.length > 0 ? `: ${firstErr}` : "";
      this.logError(
        `dsh-shell: desktop shell exited with ${status}${detail}; use the dsh web URL printed at startup`,
      );
    });
  }

  close(): Promise<void> {
    if (this.closePromise !== null) return this.closePromise;
    const child = this.activeChild;
    if (child === null || child.exitCode !== null || child.signalCode !== null) {
      this.activeChild = null;
      return Promise.resolve();
    }

    this.closing = true;
    const closeTask = new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (this.activeChild === child) {
          this.activeChild = null;
        }
        this.closing = false;
        this.closePromise = null;
        resolve();
      };

      child.once("exit", finish);
      child.once("error", finish);

      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {
          // Process may have already exited.
        }
        finish();
      }, this.closeTimeoutMs);
      timer.unref();

      try {
        child.kill("SIGTERM");
      } catch {
        finish();
      }
    });

    this.closePromise = closeTask;
    return closeTask;
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    await this.close();
  }
}
