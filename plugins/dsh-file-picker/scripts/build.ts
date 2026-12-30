import { join } from "node:path";
import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

const root = pluginRootFrom(import.meta.url);

await buildPlugin({
  name: "dsh-file-picker",
  root,
  // Host and Client augment Cordis Context.connection with different services.
  tsconfigs: ["tsconfig.host.json", "tsconfig.json"],
  client: {
    stylesheets: {
      "src/client/file-picker.css": async () =>
        (await import(join(root, "src", "client", "styles.ts"))).FILE_PICKER_CSS,
    },
  },
});
