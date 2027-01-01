import { expect, test } from "bun:test";
import { Context } from "@deepseek-ai/cordis";
import { apply } from "../src/client/index.ts";
import { connectWorkbench } from "../src/client/workbench.ts";
import type { LauncherItem, WorkspaceRef } from "../../_shared/workbench.ts";
import type { AcpSessionClientStore } from "../src/client/store.ts";
import {
  dismissPermission,
  type PendingAcpPermissionInteraction,
} from "../src/client/AcpPermissionPanel.tsx";

test("dismissing a prompt never records a persistent decision", () => {
  const always = { kind: "reject_always", optionId: "never", name: "Never" };
  const once = { kind: "reject_once", optionId: "no", name: "No" };
  expect(dismissPermission([always])).toEqual({ outcome: "cancelled" });
  expect(dismissPermission([always, once])).toEqual({ outcome: "selected", optionId: "no" });
});

const tick = () => new Promise<void>((done) => setImmediate(done));

test("ACP launch resolves the selected worktree and ignores stale registration or session results", async () => {
  const ctx = new Context();
  const checkout = { id: "project", projectPath: "/project", path: "/tree-a" };
  const sibling = { ...checkout, path: "/tree-b" };
  let active = checkout;
  const registered = Promise.withResolvers<string>();
  const ready = Promise.withResolvers<LauncherItem>();
  const opened: string[] = [];
  const requests: unknown[] = [];
  const workbench = {
    getWorkspace: () => active,
    registerSessionLabel: () => () => {},
    registerLauncher: (item: LauncherItem) => {
      ready.resolve(item);
      return () => {};
    },
    resolveWorkspaceId: undefined as undefined | ((workspace: WorkspaceRef) => Promise<string>),
  };
  ctx.provide("workbench", workbench as never);
  ctx.provide("sessions", {
    refresh: async () => {},
    list: { getSnapshot: () => ({ byId: {} }) },
  } as never);
  ctx.provide("uiWorkspace", { openSession: (id: string) => opened.push(id) } as never);
  const dispose = connectWorkbench(ctx, {
    fetch: async (url, init) => {
      if (url === "/api/acp.agents")
        return Response.json({ agents: [{ id: "fake", name: "Fake" }] });
      expect(url).toBe("/api/acp.create");
      requests.push(JSON.parse(init?.body as string));
      if (requests.length === 2) active = sibling;
      return Response.json({ sessionId: `session-${requests.length}` });
    },
  });
  try {
    const item = await ready.promise;
    await expect(item.create(checkout)).rejects.toThrow("cannot register");
    workbench.resolveWorkspaceId = async (workspace) => {
      expect(workspace).toEqual(checkout);
      return registered.promise;
    };
    const pending = item.create(checkout);
    active = sibling;
    registered.resolve("registered-a");
    await pending;
    await item.create(checkout);
    expect(requests).toHaveLength(0);
    active = checkout;
    await item.create(checkout);
    await item.create(checkout);
    const payload = { agentId: "fake", workspaceId: "registered-a" };
    expect(requests).toEqual([payload, payload]);
    expect(opened).toEqual(["session-1"]);
  } finally {
    dispose();
    await ctx.fiber.dispose();
  }
});

test("stream only selected or running ACP sessions, including legacy switches and concurrent permissions", async () => {
  const originalFetch = globalThis.fetch;
  const ctx = new Context();
  const requests: { path: string; signal: AbortSignal; send(value: unknown): void }[] = [];
  const observers = new Set<() => void>();
  const publish = () => {
    for (const listener of observers) listener();
  };
  const row = (
    runtime: string | null,
    preset: string | null,
    mainView: number,
    running = false,
    workbenchPane = 0,
  ) => ({
    running,
    projectionValues: { acpRuntime: runtime, agentPreset: preset },
    retainedBy: { mainView, workbenchPane },
  });
  const byId = { a: row(null, "standard", 1), b: row("agy", null, 0), c: row(null, "acp:agy", 0) };
  const pending = new Map<string, PendingAcpPermissionInteraction>();
  let injectControls!: (id: string) => { getStore(): AcpSessionClientStore | undefined };
  let select!: (input: { pendingInteraction: unknown }) => unknown;
  try {
    globalThis.fetch = (async (input: string, init: RequestInit) => {
      const signal = init.signal!;
      return new Response(
        new ReadableStream({
          start(controller) {
            requests.push({
              path: input,
              signal,
              send(value) {
                controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(value)}\n\n`));
              },
            });
            signal.addEventListener("abort", () => controller.close(), { once: true });
          },
        }),
      );
    }) as unknown as typeof fetch;
    ctx.provide("sessions", {
      list: {
        getSnapshot: () => ({ byId }),
        subscribe(fn: () => void) {
          observers.add(fn);
          return () => observers.delete(fn);
        },
      },
    } as never);
    ctx.provide("uiSession", {
      registerPendingInteraction: () => (interaction: PendingAcpPermissionInteraction) => {
        if (pending.has(interaction.key)) throw new Error("duplicate permission");
        pending.set(interaction.key, interaction);
        return () => pending.delete(interaction.key);
      },
    } as never);
    ctx.provide("slots", {
      inject: (_name: string, register: () => () => void) => register(),
      register(meta: { name: string; inject: typeof injectControls; select: typeof select }) {
        if (meta.name === "conversation.input.right") injectControls = meta.inject;
        if (meta.name === "conversation.composer") select = meta.select;
        return () => {};
      },
    } as never);
    apply(ctx);
    const a = injectControls("a"),
      b = injectControls("b");
    expect(requests.length).toBe(0);
    expect(a.getStore()).toBeUndefined();
    byId.a = row(null, "acp:old", 1);
    publish();
    expect(a.getStore()?.agentId).toBe("old");
    expect(requests[0]?.path).toBe("api/acp.events?sessionId=a");
    byId.a = row(null, "standard", 1);
    publish();
    expect(requests[0]!.signal.aborted).toBe(true);
    expect(a.getStore()).toBeUndefined();
    byId.a = row(null, "standard", 0, true);
    byId.b = row("agy", "acp:other", 1);
    byId.c = row(null, "acp:agy", 0, true);
    publish();
    publish();
    expect(requests.length).toBe(3);
    expect(b.getStore()?.agentId).toBe("agy");
    const snapshot = (sessionId: string) => ({
      sessionId,
      isAcp: true,
      agentId: "agy",
      connected: true,
      options: [],
      pendingPermissions: [{ requestId: "same-id", title: "Approve", options: [] }],
    });
    requests[1]!.send(snapshot("a"));
    await tick();
    expect(pending.size).toBe(0);
    requests[1]!.send(snapshot("b"));
    requests[2]!.send(snapshot("c"));
    await tick();
    expect(pending.size).toBe(2);
    for (const interaction of pending.values()) {
      expect(interaction.kind).toBe("acp.permission");
      expect(select({ pendingInteraction: interaction })).toBe(interaction);
    }
    byId.b = row("agy", null, 0, true);
    publish();
    expect(requests[1]!.signal.aborted).toBe(false);
    byId.b = row("agy", null, 0, false, 1);
    publish();
    expect(requests[1]!.signal.aborted).toBe(false);
    expect(requests).toHaveLength(3);
    expect(pending.size).toBe(2);
    byId.b = row("agy", null, 0, false);
    publish();
    expect(requests[1]!.signal.aborted).toBe(true);
    expect(pending.size).toBe(1);
  } finally {
    globalThis.fetch = originalFetch;
    await ctx.fiber.dispose();
  }
  expect(requests.every((x) => x.signal.aborted)).toBe(true);
  expect(observers.size).toBe(0);
  expect(pending.size).toBe(0);
});
