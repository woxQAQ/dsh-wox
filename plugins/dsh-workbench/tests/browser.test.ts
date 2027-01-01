import { expect, test } from "bun:test";
import type { Context } from "@deepseek-ai/cordis";
import { address, pageFor } from "../src/client/browser.ts";
import { setupBrowser } from "../src/client/Preview.tsx";
import { WorkspaceTabs } from "../src/client/store.ts";
const origin = "http://127.0.0.1:3080";
test("normalizes local previews and refuses unsupported schemes, credentials and the shell", () => {
  for (const host of ["localhost", "127.0.0.1", "[::1]"])
    expect(address(` ${host}:5173/hello `, origin)).toBe(`http://${host}:5173/hello`);
  expect(address("example.org/path?q=1#hash", origin)).toBe("https://example.org/path?q=1#hash");
  for (const bad of [
    "",
    "javascript:alert(1)",
    "file:///tmp",
    "data:text/html,test",
    "blob:https://x.com",
    "//example.org",
    "https://bad:secret@example.org",
    "https://user@example.org",
    "http://127.1:3080/api",
    "127.0.0.1:3080",
    "localhost:99999",
    "https://a\\b",
    "https://a\nb",
  ])
    expect(address(bad, origin)).toBeUndefined();
});
test("navigation is bounded, rejects invalid visits and branches from the current entry", () => {
  const page = pageFor({ kind: "browser", key: "one", title: "Browser", params: {} });
  for (let i = 0; i < 55; i++) page.visit(`localhost:3000/${i}`, origin);
  for (let i = 0; i < 55; i++) page.move(-1);
  expect(page.current).toBe("http://localhost:3000/5");
  expect(page.back).toBe(false);
  page.move(1);
  expect(page.current).toBe("http://localhost:3000/6");
  expect(page.visit(origin, origin)).toBe(false);
  expect(page.forward).toBe(true);
  page.visit("example.com", origin);
  expect(page.forward).toBe(false);
  page.move(-1);
  expect(page.current).toBe("http://localhost:3000/6");
});
test("desktop redirects replace submitted URLs, preserve drafts and reject shell navigation", () => {
  const page = pageFor({ kind: "browser", key: "desktop", title: "Browser", params: {} });
  page.visit("localhost:3000", origin);
  page.visit("example.com", origin);
  page.draft = "typing";
  expect(page.observe("https://example.com/welcome", origin, true)).toBe(true);
  expect(page.observe("https://example.com/docs", origin, false)).toBe(true);
  expect(page.observe(origin, origin, false)).toBe(false);
  expect(page.current).toBe("https://example.com/docs");
  expect(page.draft).toBe("typing");
  page.move(-1);
  expect(page.current).toBe("https://example.com/welcome");
  page.move(-1);
  expect(page.current).toBe("http://localhost:3000/");
});
test("browser tabs follow moves, reopen and checkout switches without persisting URLs", () => {
  const data = new Map<string, string>();
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
  };
  const panels: string[] = [];
  const ctx = {
    layout: { selectPanel: (p: string) => panels.push(p) },
    slots: { inject: () => () => {} },
  } as unknown as Context;
  const create = () => {
    const wb = new WorkspaceTabs(() => {}, storage);
    setupBrowser(ctx, wb, (k) => k);
    return wb;
  };
  const a = { id: "p", path: "/main" },
    b = { ...a, path: "/other" };
  const wb = create();
  wb.browse(a);
  const open = wb.launchers.get("browser")!;
  open.create(a);
  const first = wb.getActive()!;
  open.create(a);
  const second = wb.getActive()!;
  expect(first.key).not.toBe(second.key);
  expect(first.title).not.toBe(second.title);
  expect(panels.at(-1)).toBe("workbench.browser");
  const url = "http://localhost:4000/private?token=secret#fragment";
  pageFor(second).visit(url, origin);
  pageFor(second).draft = "private-draft";
  wb.split(second, "right", "main");
  expect(pageFor(wb.getSideActive()!).draft).toBe("private-draft");
  expect(pageFor(wb.getSideActive()!).current).toBe(url);
  expect(pageFor(wb.getActive()!).current).toBeUndefined();
  wb.browse(b);
  open.create(a);
  expect(wb.getTabs()).toHaveLength(0);
  open.create(b);
  expect(pageFor(wb.getActive()!).current).toBeUndefined();
  wb.browse(a);
  expect(pageFor(wb.getSideActive()!).current).toBe(url);
  const fresh = create();
  fresh.browse(a);
  expect(fresh.getSideActive()?.key).toBe(second.key);
  expect(pageFor(fresh.getSideActive()!).current).toBeUndefined();
  expect(pageFor(fresh.getSideActive()!).draft).toBeUndefined();
  fresh.close(fresh.getActive()!);
  fresh.launchers.get("browser")!.create(a);
  fresh.reopen();
  expect(new Set(fresh.getTabs().map((tab) => tab.title)).size).toBe(3);
  wb.activate(second);
  wb.close(second);
  wb.reopen();
  expect(pageFor(wb.getActive()!).current).toBe(url);
  expect([...data.values()].join("")).not.toMatch(/localhost|private|secret|fragment/);
});
