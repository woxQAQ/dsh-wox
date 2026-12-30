import { join } from "node:path";
import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

const root = pluginRootFrom(import.meta.url);

await buildPlugin({
  name: "dsh-sidebar-enhance",
  root,
  client: {
    stylesheets: {
      "src/client/sidebar-enhance.css": async () =>
        (await import(join(root, "src", "client", "styles.ts"))).SIDEBAR_ENHANCE_CSS,
    },
  },
});
