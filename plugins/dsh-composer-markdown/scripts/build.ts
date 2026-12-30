import { buildPlugin, pluginRootFrom } from "../../../scripts/plugin-toolchain.ts";

await buildPlugin({
  name: "dsh-composer-markdown",
  root: pluginRootFrom(import.meta.url),
  client: {
    entry: "src/client/index.tsx",
    external: ["react", "react/jsx-runtime", "react-dom", "react-dom/client"],
    includeEmptyMeta: true,
  },
});
