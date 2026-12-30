import { pluginRootFrom, runPluginTests } from "../../../scripts/plugin-toolchain.ts";

await runPluginTests({
  root: pluginRootFrom(import.meta.url),
  steps: [
    { runner: "bun", targets: ["tests/bundle-inventory.test.ts"], forwardArgs: false },
    {
      runner: "node",
      nodeArgs: ["--expose-internals"],
      targets: ["tests/plugin-manager-fast.test.mjs"],
    },
  ],
});
