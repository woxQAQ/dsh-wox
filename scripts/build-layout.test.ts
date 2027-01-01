import { test, expect } from "bun:test";
import { runInNewContext } from "node:vm";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { buildLayout } from "./build-layout.ts";

const require = createRequire(import.meta.url);
test("distribution layout ships the DSH entry with a center outlet and native fallback", async () => {
  const root = dirname(require.resolve("@deepseek-ai/dsh-client-ui-layout/package.json"));
  const js = await buildLayout(root);
  const externals = new Set<string>();
  let loaded = false;
  runInNewContext(js, {
    window: {
      __ModuleLoader__: {
        load(entry: {
          id: string;
          factory: (resolve: (name: string) => unknown) => { apply: unknown; inject: string[] };
          meta: () => { stylesheets: Record<string, { text(): string }> };
        }) {
          expect(entry.id).toBe("@deepseek-ai/dsh-client-ui-layout");
          const layout = entry.factory((name) => {
            externals.add(name);
            return name === "@deepseek-ai/dsh-client-store" ? {} : require(name);
          });
          expect(typeof layout.apply).toBe("function");
          expect(layout.inject).toContain("slots");
          const styles = entry.meta().stylesheets["AppFrame.module.css"]!.text();
          expect(styles).toContain("data-sidebar-collapsed");
          expect(styles).not.toContain(":global(");
          loaded = true;
        },
      },
    },
  });
  expect(loaded).toBe(true);
  expect(externals).toEqual(
    new Set(["@deepseek-ai/dsh-client-store", "react", "react/jsx-runtime"]),
  );
  expect(js.match(/layout\.center/g)).toHaveLength(2);
  expect(js).toMatch(/layout\.center.{0,50}fallback:/);
});
