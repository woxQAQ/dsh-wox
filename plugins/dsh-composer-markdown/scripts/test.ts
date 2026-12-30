import { pluginRootFrom, runPluginTests } from "../../../scripts/plugin-toolchain.ts";

await runPluginTests({
  root: pluginRootFrom(import.meta.url),
  beforeTest: async () => {
    await import("./build.ts");
  },
});
