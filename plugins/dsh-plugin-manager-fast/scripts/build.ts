import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

await buildPlugin({
  name: "dsh-plugin-manager-fast",
  root: pluginRootFrom(import.meta.url),
  // Lower TC39 Stage 3 `@Remote` decorators with `tsc` before bundling.
  host: { tscEmit: true },
});
