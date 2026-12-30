import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

await buildPlugin({
  name: "dsh-llm-agy-acp",
  root: pluginRootFrom(import.meta.url),
  afterBuild: ({ root, libDir }) => {
    copyFileSync(join(root, "src", "client.js"), join(libDir, "client.js"));
  },
  summary: () => "dsh-llm-agy-acp: built lib/index.js + lib/client.js",
});
