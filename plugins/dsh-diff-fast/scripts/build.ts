import { join } from "node:path";
import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

const root = pluginRootFrom(import.meta.url);

await buildPlugin({
  name: "dsh-diff-fast",
  root,
  client: {
    stylesheets: {
      "src/client/diff-fast.css": async () =>
        (await import(join(root, "src", "client", "styles.ts"))).DIFF_FAST_CSS,
    },
  },
});
