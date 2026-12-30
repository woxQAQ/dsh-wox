/**
 * Workspace task runner for `dsh-wox` plugins.
 *
 * Discovers every plugin under `plugins/*` automatically from the filesystem
 * so adding or removing a plugin requires zero hardcoded script updates.
 */

import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { WORKSPACE_ROOT } from "./peers.ts";
import { runWorkspaceStep } from "./plugin-toolchain.ts";

export function discoverPluginDirs(): string[] {
  const pluginsRoot = join(WORKSPACE_ROOT, "plugins");
  return readdirSync(pluginsRoot, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(pluginsRoot, entry.name, "package.json")),
    )
    .map((entry) => join(pluginsRoot, entry.name))
    .sort();
}

if (import.meta.main) {
  const command = process.argv[2] ?? "check";
  const pluginDirs = discoverPluginDirs();

  if (command === "check") {
    runWorkspaceStep(pluginDirs, ["typecheck", "build", "test"]);
  } else if (command === "build" || command === "typecheck" || command === "test") {
    runWorkspaceStep(pluginDirs, [command]);
  } else {
    console.error(`Unknown workspace command: ${command}`);
    process.exit(1);
  }
}
