import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { Context } from "@deepseek-ai/cordis";

for (const integrated of [false, true])
  test(`built client mounts and disposes ${integrated ? "native center" : "overlay"} slots`, async () => {
    const ctx = new Context();
    const slots = new Set<string>();
    const registrations: Record<string, unknown> = {};
    const require = createRequire(import.meta.url);
    const window = {
      __ModuleLoader__: {
        load(entry: { id: string; factory: (req: NodeRequire) => unknown }) {
          registrations[entry.id] = entry.factory(require);
        },
      },
    };
    runInNewContext(readFileSync(new URL("../lib/client.js", import.meta.url), "utf8"), { window });
    const plugin = registrations["dsh-workbench"] as { apply(ctx: Context): void };
    expect(typeof plugin.apply).toBe("function");
    const services = {
      slots: {
        spec(name: string) {
          return name === "layout.center" && integrated
            ? { kind: "single", scope: "root" }
            : undefined;
        },
        inject(_name: string, register: () => () => void) {
          return register();
        },
        register({ name, id, key }: { name: string; id?: string; key?: string }) {
          const label = `${name}/${id ?? key}`;
          slots.add(label);
          return () => {
            slots.delete(label);
          };
        },
      },
      locale: { register: () => () => {}, bind: () => (key: string) => key },
      uiSession: { adapter: { current: {} } },
      sessions: {},
      layout: {},
      uiWorkspace: {},
    };
    for (const [name, value] of Object.entries(services))
      ctx.reflect.provide(name as never, value as never);
    const fiber = ctx.plugin(plugin);
    await new Promise<void>((resolve) => setImmediate(resolve));
    try {
      expect(slots).toEqual(
        new Set([
          "main/workbench.home",
          "main/workbench.browser",
          "main/workbench.review",
          integrated ? "layout.center/undefined" : "shell.overlay/dsh-workbench",
          "sidebar.workspaces.content/undefined",
          "workbench.session/undefined",
        ]),
      );
      expect(ctx.get("workbench")?.getTabs()).toEqual([]);
      await fiber.dispose();
      expect(ctx.get("workbench")).toBeUndefined();
      expect(slots.size).toBe(0);
    } finally {
      await ctx.fiber.dispose();
    }
  });
