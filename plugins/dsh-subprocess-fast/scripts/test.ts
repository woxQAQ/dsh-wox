import { pluginRootFrom, runPluginTests } from "../../../scripts/plugin-toolchain.ts";

await runPluginTests({
  root: pluginRootFrom(import.meta.url),
  steps: [
    { runner: "bun", targets: ["tests/containment-env.test.ts"], forwardArgs: false },
    { runner: "node", targets: ["tests/subprocess-fast.test.mjs"] },
  ],
});
