import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

await buildPlugin({
  name: "dsh-acp-agy",
  root: pluginRootFrom(import.meta.url),
});
