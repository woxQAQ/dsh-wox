/** Profile-read error wrapper reusing upstream `PluginManagerError` identity. */

import { PluginManagerError, type PluginManagerErrorCode } from "@deepseek-ai/dsh-plugin-manager";

export { PluginManagerError, type PluginManagerErrorCode };

/**
 * Run one synchronous profile read, converting its failure into `PLUGIN_MANAGER_PROFILE_READ_FAILED`.
 */
export function readProfileState<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    throw new PluginManagerError(
      `plugin-manager: failed to read the profile: ${(error as Error).message}`,
      "PLUGIN_MANAGER_PROFILE_READ_FAILED",
      { cause: error },
    );
  }
}
