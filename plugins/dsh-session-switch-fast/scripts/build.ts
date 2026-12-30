import { join } from "node:path";
import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

const root = pluginRootFrom(import.meta.url);

await buildPlugin({
  name: "dsh-session-switch-fast",
  root,
  client: {
    external: ["react", "react/jsx-runtime", "react-dom", "react-dom/client"],
    stylesheets: {
      "src/client/session-switch-fast.css": async () =>
        (await import(join(root, "src", "client", "styles.ts"))).SESSION_SWITCH_FAST_CSS,
    },
  },
});
