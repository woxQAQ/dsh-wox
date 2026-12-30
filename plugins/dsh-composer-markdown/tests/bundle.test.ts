import { expect, test } from "bun:test";
import { runInNewContext } from "node:vm";
import manifest from "../package.json";

test("client entry registers only the invisible composer dock", async () => {
  const bundle = await Bun.file(new URL("../lib/client.js", import.meta.url)).text();
  let loaded;
  runInNewContext(bundle, {
    window: {
      __ModuleLoader__: {
        load(entry) {
          loaded = entry;
        },
      },
    },
  });
  expect(loaded.id).toBe(manifest.name);
  expect(Object.keys(loaded.meta().stylesheets)).toEqual([]);
  expect(bundle).not.toContain("dsh-md-button");
  expect(bundle).not.toContain("MarkdownText");
  const client = loaded.factory((id) => {
    expect(["react", "react/jsx-runtime"]).toContain(id);
    return {}; // Slot registration must not depend on a mounted renderer.
  });
  const names = [];
  client.apply({
    slots: {
      inject(name, fn) {
        names.push(name);
        return fn();
      },
      register({ name }, view) {
        expect(name).toBe(names.at(-1));
        expect(typeof view).toBe("function");
      },
    },
  });
  expect(names).toEqual(["conversation.input.dock"]);
});
