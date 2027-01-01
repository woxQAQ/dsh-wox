import { expect, test } from "bun:test";
import { directory } from "../src/client/directory.ts";

test("worktree creation resolves the exact registration, deduplicates concurrent requests and rejects removed paths", async () => {
  const previous = globalThis.fetch;
  const paths: string[] = [];
  const source = directory(async (path) => {
    paths.push(path);
    return "registered";
  });
  const workspace = { id: "repo", path: "/linked", projectPath: "/repo" };
  let response = Response.json({
    items: [
      { workspaceId: "repo", path: "/linked" },
      { workspaceId: "old", path: "/linked" },
    ],
  });
  try {
    globalThis.fetch = (async () => response.clone()) as typeof fetch;
    expect(await source.resolve({ ...workspace, registrationId: "old" } as typeof workspace)).toBe(
      "old",
    );
    expect(await Promise.all([source.resolve(workspace), source.resolve(workspace)])).toEqual([
      "registered",
      "registered",
    ]);
    expect(paths).toEqual(["/linked"]);
    await source.refresh();
    const snapshot = source.snapshot();
    response = new Response(null, { status: 503 });
    await source.refresh();
    expect(source.failed()).toBe(true);
    expect(source.snapshot()).toBe(snapshot);
    response = Response.json({ items: [] });
    await source.refresh();
    expect(source.failed()).toBe(false);
    await expect(source.resolve(workspace)).rejects.toThrow("unavailable");
    expect(paths).toHaveLength(1);
  } finally {
    source.dispose();
    globalThis.fetch = previous;
  }
});
