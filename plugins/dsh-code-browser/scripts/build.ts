import { join } from "node:path";
import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

const root = pluginRootFrom(import.meta.url);

await buildPlugin({
  name: "dsh-code-browser",
  root,
  client: {
    stylesheets: {
      "src/client/code-browser.css": async () =>
        (await import(join(root, "src", "client", "styles.ts"))).CODE_BROWSER_CSS,
    },
  },
});
