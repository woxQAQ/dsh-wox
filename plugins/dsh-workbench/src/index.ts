import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import { listWorktrees } from "./host/worktrees.ts";

// dsh-workspace augments Cordis with Host-only session services. This package
// checks Host and Client together, so describe only the two registry reads here.
interface Registry {
  list(): readonly { id: string; defaultEnvironmentId: string }[];
  environments: { mainDirectory(id: string): string };
}

/** The browser selects an existing checkout. Only the Host determines which paths to probe. */
export function apply(ctx: Context): void {
  ctx.inject(["connection", "workspaceRegistry" as never], (child) => {
    child.effect(() => {
      const lifetime = new AbortController();
      const unregister = child.connection.fetch.register({
        path: "/api/workbench.worktrees",
        methods: ["GET"],
        requestBody: "buffered",
        async fetch(request) {
          const headers = { "cache-control": "no-store" };
          if (new URL(request.url).search) return new Response(null, { status: 400, headers });
          const registry = child.get("workspaceRegistry" as never) as unknown as Registry;
          const projects = registry.list().map(({ id, defaultEnvironmentId }) => ({
            workspaceId: id,
            path: registry.environments.mainDirectory(defaultEnvironmentId),
          }));
          const signal = AbortSignal.any([lifetime.signal, request.signal]);
          const items = await listWorktrees(projects, signal);
          return Response.json({ items }, { headers });
        },
      });
      return () => {
        lifetime.abort();
        unregister();
      };
    }, "workbench: discover registered Git worktrees");
  });
}
