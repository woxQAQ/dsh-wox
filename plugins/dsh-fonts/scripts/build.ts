import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

await buildPlugin({
  name: "dsh-fonts",
  root: pluginRootFrom(import.meta.url),
  client: {},
});
