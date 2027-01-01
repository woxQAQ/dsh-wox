import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-connection";
import { listWorktrees } from "./host/worktrees.ts";
import { lifecycle, type SessionLocation } from "./host/lifecycle.ts";
import { statusHandler } from "./host/status.ts";
import { setupHandler } from "./host/setup.ts";

// dsh-workspace augments Cordis with Host-only session services. This package
// checks Host and Client together, so describe only the two registry reads here.
interface Registry {
  list(): readonly { id: string; defaultEnvironmentId: string }[];
  environments: { mainDirectory(id: string): string };
}
interface Controller {
  list(request: object, signal: AbortSignal): Promise<{ items: readonly SessionLocation[] }>;
}

/** The browser selects an existing checkout. Only the Host determines which paths to probe. */
export function apply(ctx: Context): void {
  ctx.inject(["connection", "workspaceRegistry" as never], (child) => {
    child.effect(() => {
      const lifetime = new AbortController();
      const registry = child.get("workspaceRegistry" as never) as unknown as Registry;
      const projects = () =>
        registry.list().map(({ id, defaultEnvironmentId }) => ({
          workspaceId: id,
          path: registry.environments.mainDirectory(defaultEnvironmentId),
        }));
      const busy = new Set<string>();
      const actions = child.inject(["sessionController" as never], (scope) => {
        const sessions = scope.get("sessionController" as never) as unknown as Controller;
        scope.effect(
          () =>
            scope.connection.fetch.register({
              path: "/api/workbench.worktrees.action",
              methods: ["POST"],
              requestBody: "buffered",
              fetch: lifecycle(
                { projects, sessions: async (signal) => (await sessions.list({}, signal)).items },
                lifetime.signal,
                busy,
              ),
            }),
          "workbench: worktree lifecycle",
        );
      });
      const status = child.connection.fetch.register({
        path: "/api/workbench.status",
        methods: ["POST"],
        requestBody: "buffered",
        fetch: statusHandler(projects, lifetime.signal),
      });
      const setup = child.connection.fetch.register({
        path: "/api/workbench.setup",
        methods: ["POST"],
        requestBody: "buffered",
        fetch: setupHandler(projects, lifetime.signal, busy),
      });
      const unregister = child.connection.fetch.register({
        path: "/api/workbench.worktrees",
        methods: ["GET"],
        requestBody: "buffered",
        async fetch(request) {
          const headers = { "cache-control": "no-store" };
          if (new URL(request.url).search) return new Response(null, { status: 400, headers });
          const signal = AbortSignal.any([lifetime.signal, request.signal]);
          const items = await listWorktrees(projects(), signal);
          return Response.json({ items }, { headers });
        },
      });
      return () => {
        lifetime.abort();
        status();
        setup();
        void actions.dispose();
        unregister();
      };
    }, "workbench: discover registered Git worktrees");
  });
}
