import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

await buildPlugin({
  name: "dsh-workbench",
  root: pluginRootFrom(import.meta.url),
  client: { entry: "src/client/index.tsx" },
});
