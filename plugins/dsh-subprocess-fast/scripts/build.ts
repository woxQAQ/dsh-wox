import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

await buildPlugin({
  name: "dsh-subprocess-fast",
  root: pluginRootFrom(import.meta.url),
});
