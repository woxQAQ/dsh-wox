import { join } from "node:path";
import { wrapModuleLoaderClient } from "./plugin-toolchain.ts";

// Compile the distribution's installed MIT layout sources. Keep the original root,
// its store and all sibling slots. A missing workbench returns the native main panel.
export async function buildLayout(root: string) {
  const entry = join(root, "src/client/index.ts");
  const source = await Bun.file(entry).text();
  const frame = await Bun.file(join(root, "src/client/AppFrame.tsx")).text();
  const children = "'main': { kind: 'keyed', scope: 'root' },";
  const outlet = "<CenterColumn inert={drawerOpen}>{main}</CenterColumn>";
  if (source.split(children).length !== 2 || frame.split(outlet).length !== 2)
    throw Error("Unsupported DSH layout source. Check the center column and slot declarations.");
  const result = await Bun.build({
    entrypoints: [entry],
    target: "browser",
    format: "cjs",
    minify: true,
    define: {
      "process.env.NODE_ENV": '"production"',
      "process.env.DSH_CLIENT_TITLE": JSON.stringify(
        process.env.DSH_CLIENT_TITLE || "DeepSeek Harness",
      ),
    },
    jsx: { development: false },
    external: ["react", "react/jsx-runtime", "@deepseek-ai/dsh-client-store"],
    plugins: [
      {
        name: "workbench-center",
        setup(build) {
          build.onLoad(
            {
              filter:
                /\/ui-layout\/src\/client\/index\.ts$|\/dsh-client-ui-layout\/src\/client\/index\.ts$/,
            },
            () => ({
              loader: "ts",
              contents: source.replace(
                children,
                `${children}\n'layout.center': { kind: 'single', scope: 'root' },`,
              ),
            }),
          );
          build.onLoad({ filter: /\/AppFrame\.tsx$/ }, () => ({
            loader: "tsx",
            contents: frame.replace(
              outlet,
              `<CenterColumn inert={drawerOpen}>{renderSlot('layout.center', { main }, { fallback: main })}</CenterColumn>`,
            ),
          }));
        },
      },
    ],
  });
  const js = result.outputs.find((file) => file.path.endsWith(".js"));
  const css = result.outputs.find((file) => file.path.endsWith(".css"));
  if (!result.success || !js || !css) throw Error("Missing layout assets");
  const body = await js.text();
  if (body.split("layout.center").length !== 3)
    throw Error("Missing layout.center declaration or renderer");
  if (/\bprocess\.\w+/.test(body))
    throw Error("Unresolved process reference in built browser layout bundle");
  return wrapModuleLoaderClient({
    id: "@deepseek-ai/dsh-client-ui-layout",
    body,
    stylesheets: { "AppFrame.module.css": await css.text() },
  });
}
if (import.meta.main) {
  const [root, out] = Bun.argv.slice(2);
  if (!root || !out) throw Error("Expected layout package directory and output file");
  await Bun.write(out, await buildLayout(root));
}
