import type { WorkspaceRef } from "../../../_shared/workbench.ts";
import type { Checkout } from "./catalog.ts";
export function same(a: WorkspaceRef | null | undefined, b: WorkspaceRef) {
  return a?.id === b.id && a.path === b.path;
}
export function directory(register: (path: string) => Promise<string>) {
  let trees: Checkout[] | undefined;
  let failed = false;
  const listeners = new Set<() => void>();
  let pending: AbortController | undefined;
  const creating = new Map<string, Promise<string>>();
  async function read(signal?: AbortSignal) {
    const response = await fetch("api/workbench.worktrees", { signal: signal ?? null });
    if (!response.ok) throw Error(`Worktrees (HTTP ${response.status})`);
    const result = (await response.json()) as { items: Checkout[] };
    if (!Array.isArray(result.items)) throw Error("Invalid worktree catalog");
    return result.items;
  }
  const refresh = async () => {
    pending?.abort();
    const request = (pending = new AbortController());
    try {
      const result = await read(request.signal);
      if (!request.signal.aborted) {
        trees = result;
        failed = false;
      }
    } catch {
      if (request.signal.aborted) return;
      failed = true;
      trees ??= [];
    }
    if (!request.signal.aborted) for (const fn of listeners) fn();
  };
  return {
    refresh,
    dispose() {
      pending?.abort();
      listeners.clear();
    },
    snapshot: () => trees,
    failed: () => failed,
    subscribe(fn: () => void) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    async resolve(w: WorkspaceRef) {
      if (!w.projectPath || w.path === w.projectPath) return w.id;
      const key = JSON.stringify([w.id, w.path]);
      const current = creating.get(key);
      if (current) return current;
      const action = async () => {
        // Recheck the checkout before letting DSH attach a new conversation.
        const latest = await read();
        if (!latest.some((t) => t.workspaceId === w.id && t.path === w.path))
          throw Error(`Worktree unavailable · ${w.path}`);
        const registered = (w as WorkspaceRef & { registrationId?: string }).registrationId;
        if (registered && latest.some((t) => t.workspaceId === registered && t.path === w.path))
          return registered;
        return register(w.path);
      };
      const promise = action();
      creating.set(key, promise);
      try {
        return await promise;
      } finally {
        creating.delete(key);
      }
    },
  };
}
