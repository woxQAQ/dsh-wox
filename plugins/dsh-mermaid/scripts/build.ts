import { join } from "node:path";
import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

const root = pluginRootFrom(import.meta.url);

await buildPlugin({
  name: "dsh-mermaid",
  root,
  client: {
    stylesheets: {
      "src/client/mermaid.css": async () =>
        (await import(join(root, "src", "client", "styles.ts"))).MERMAID_CSS,
    },
  },
});
