import { join } from "node:path";
import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

const root = pluginRootFrom(import.meta.url);

await buildPlugin({
  name: "dsh-acp",
  root,
  client: {
    stylesheets: {
      "src/client/acp.css": async () =>
        (await import(join(root, "src", "client", "styles.ts"))).ACP_CSS,
    },
  },
});
