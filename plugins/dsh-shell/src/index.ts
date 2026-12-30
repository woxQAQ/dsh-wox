/**
 * `dsh-shell` — DeepSeek Harness Host plugin that opens the Web UI inside an
 * Electron desktop window.
 */

import { Context } from "@deepseek-ai/cordis";
import { auditStartupEntries } from "@deepseek-ai/dsh-app-boot";
import { launchedThroughSsh, launchEnvironmentOf } from "@deepseek-ai/dsh-launch-environment";
import type {} from "@deepseek-ai/cordis-plugin-loader";
import type {} from "@deepseek-ai/dsh-host-webserver";
import type {} from "@deepseek-ai/dsh-web-app";
import { Config } from "./config.ts";
import { ShellController } from "./runtime.ts";

export { Config } from "./config.ts";
export type { Config as ShellConfig } from "./config.ts";
export {
  DSH_SHELL_PROFILE_ENV,
  DSH_SHELL_URL_ENV,
  DSH_SHELL_WM_CLASS,
  ShellController,
  collectEntryUrl,
  electronPlatformArgs,
  isHeadlessLinux,
  readRuntimeMetadata,
  redactDiagnostics,
  resolveViewerLaunch,
  type RuntimeMetadata,
  type NativeShellService,
  type ViewerLaunchSpec,
} from "./runtime.ts";

/** Stable Cordis plugin name. */
export const name = "native-shell";

/** Services required before the native shell can resolve its target URL. */
export const inject = ["webServer", "webApp"];

/**
 * Mount the native desktop shell controller and schedule window launch once
 * startup settles (unless suppressed by `--no-open` or an SSH session).
 */
export function apply(ctx: Context, rawConfig: Partial<Config> = {}): void {
  const config = Config(rawConfig);
  const controller = new ShellController({ ctx, config });
  ctx.provide("nativeShell", controller);

  const lifetime = new AbortController();
  ctx.effect(
    () => async () => {
      lifetime.abort();
      await controller.dispose();
    },
    "dsh-shell: native viewer lifecycle",
  );

  const shouldOpen = config.open && !launchedThroughSsh(launchEnvironmentOf(ctx));
  if (!shouldOpen) return;

  const launch = (): void => {
    if (lifetime.signal.aborted || ctx.get("webServer") === undefined) return;
    controller.open();
  };

  const settled = ctx.get("loader")?.await();
  if (settled === undefined) {
    launch();
    return;
  }

  void settled
    .then(async () => {
      if (lifetime.signal.aborted) return;
      await auditStartupEntries(ctx[Context.root], "dsh shell", () => {});
      launch();
    })
    .catch(() => {
      // Loader/startup audit owns boot failure diagnostics; never launch an orphan window.
    });
}
