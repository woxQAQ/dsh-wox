import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-api-workspace-controller/client";
import type {} from "@deepseek-ai/dsh-client-ui-sidebar-right/client";
import type {} from "@deepseek-ai/dsh-client-ui-workspace/client";
import type {} from "@deepseek-ai/dsh-client-locale/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import type { WorkbenchResource, WorkspaceRef } from "../../../_shared/workbench.ts";
import type { WorkspaceTabs } from "./store.ts";
import { terminalPanel } from "./terminal-panel.tsx";

declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface LocaleNamespaceMap {
    "workbench.terminal": "create" | "missing" | "session" | "main" | "swap";
  }
}

// The native sidebar owns the terminal view, process binding and window hold.
// Store its durable content address, never a layout-local tab id or a command.
function resource(sessionId: string, contentId: string, title: string): WorkbenchResource {
  return {
    kind: "terminal",
    key: JSON.stringify([sessionId, contentId]),
    title: `${title} · ${contentId.slice(-5)}`,
    params: { sessionId, contentId },
  };
}

export function setupTerminal(ctx: Context, wb: WorkspaceTabs): () => void {
  const fiber = ctx.inject(["sidebarRight", "sidebarRightTabs", "workspaces"], (child) => {
    child.effect(() => connect(child, wb), "workbench: native terminal navigation");
  });
  return () => {
    void fiber.dispose();
  };
}

function connect(ctx: Context, wb: WorkspaceTabs): () => void {
  const { sidebarRight: right, sidebarRightTabs: types, workspaces, locale } = ctx;
  const copy = locale.register("workbench.terminal", {
    en: {
      create: "New terminal",
      main: "Open terminal in main view",
      swap: "Swap panes to show the terminal alongside its session",
      missing: "Terminal unavailable",
      session: "Open a session in this workspace first.",
    },
    zh: {
      create: "新建终端",
      main: "在主视图打开终端",
      swap: "交换两栏，同时显示终端和所属会话",
      missing: "终端不可用",
      session: "请先打开此工作区的会话。",
    },
  });
  const text = locale.bind("workbench.terminal");
  const checkout = (workspace: WorkspaceRef | null) =>
    JSON.stringify([workspace?.id, workspace?.path]);
  const members = () => {
    const workspace = wb.getWorkspace();
    const allowed = workspace?.sessionIds && new Set(workspace.sessionIds);
    const list = workspaces.list.getSnapshot();
    // A checkout can combine sessions registered under distinct native workspace IDs.
    const sessions = allowed
      ? list.items.flatMap((item) => item.sessionIds.filter((id) => allowed.has(id)))
      : (list.items.find((item) => item.workspaceId === workspace?.id)?.sessionIds ?? []);
    return sessions.filter((id) => !list.archivedSessionIds.includes(id));
  };
  let pending: AbortController | undefined;
  const retain = async (
    sessionId: SessionId,
    operation: (signal: AbortSignal) => void | Promise<void>,
  ) => {
    pending?.abort();
    const request = (pending = new AbortController());
    const root = checkout(wb.getWorkspace());
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
    try {
      const release = await right.retain(sessionId, signal);
      try {
        if (
          !signal.aborted &&
          checkout(wb.getWorkspace()) === root &&
          members().includes(sessionId)
        )
          await operation(signal);
      } finally {
        release();
      }
    } catch (error) {
      if (!request.signal.aborted) throw error;
    } finally {
      if (pending === request) pending = undefined;
    }
  };
  const fresh = new WeakSet<WorkbenchResource>();
  const panel = terminalPanel(
    ctx,
    wb,
    () => text("missing"),
    (owner, contentId, paneId) => {
      const current = () => (paneId === undefined ? wb.getActive() : wb.getSideActive(paneId));
      const active = current();
      if (
        active?.kind !== "terminal" ||
        active.params.sessionId !== owner ||
        active.params.contentId !== contentId
      )
        return;
      void launch(wb.getWorkspace(), owner, () => current() === active).catch((error) => {
        if (current() === active) wb.fail(error);
      });
    },
    members,
  );
  const removeProvider = wb.registerProvider({
    kind: "terminal",
    renderPane: panel.renderPane,
    async activate(tab) {
      const sessionId = members().find((s) => s === tab.params.sessionId);
      if (!sessionId || !types.get("terminal")) throw new Error(text("missing"));
      await retain(sessionId, async (signal) => {
        if (wb.getActive() !== tab) return;
        const found = right
          .tabsIn(sessionId)
          .find((t) => t.kind === "terminal" && t.contentId === tab.params.contentId);
        // Never create a new process to replace an expired or explicitly closed one.
        if (!found) throw new Error(text("missing"));
        if (panel.show(sessionId, found.id, found.contentId, fresh.delete(tab))) return;
        if (right.mounted.getSnapshot() !== sessionId) ctx.uiWorkspace.openSession(sessionId);
        if (right.mounted.getSnapshot() !== sessionId) {
          await new Promise<void>((resolve, reject) => {
            const finish = () => {
              if (!signal.aborted && right.mounted.getSnapshot() !== sessionId) return;
              off();
              signal.removeEventListener("abort", finish);
              if (signal.aborted) reject(new Error(text("missing")));
              else resolve();
            };
            const off = right.mounted.subscribe(finish);
            signal.addEventListener("abort", finish, { once: true });
            finish();
          });
          if (signal.aborted || wb.getActive() !== tab || !members().includes(sessionId)) return;
        }
        right.focus(found.id, { reveal: true });
      });
    },
    close(tab) {
      // close(), closeIn() and even hide() on floating tabs can kill the PTY.
      if (panel.supported()) return;
      if (
        right.mounted.getSnapshot() === tab.params.sessionId &&
        right.active()?.contentId === tab.params.contentId &&
        right.isExpanded()
      )
        right.toggleExpanded();
    },
  });
  let launchers: (() => void)[] = [];
  let lastWorkspace: string | undefined;
  let lastMembers: string | undefined;
  async function launch(
    workspace: WorkspaceRef | null,
    owner?: SessionId,
    sourceActive?: () => boolean,
  ) {
    const sessionId = members().find((id) => id === (owner ?? wb.getTargetSessionId()));
    if (!workspace || checkout(workspace) !== checkout(wb.getWorkspace()) || !sessionId)
      throw new Error(text("session"));
    const active = wb.getActive();
    await retain(sessionId, () => {
      if (wb.getActive() !== active || sessionId !== (owner ?? wb.getTargetSessionId())) return;
      if (sourceActive && !sourceActive()) return;
      const id = right.openTabIn(
        sessionId,
        "terminal",
        panel.supported() ? { openMode: "background-lazy" } : {},
      );
      const tab = right.tabsIn(sessionId).find((t) => t.id === id && t.kind === "terminal");
      if (!tab) throw new Error(text("missing"));
      const entry = resource(
        sessionId,
        tab.contentId,
        types.get("terminal")?.title(tab.contentId) ?? text("create"),
      );
      fresh.add(entry);
      wb.open(entry);
    });
  }
  function refresh() {
    const root = checkout(wb.getWorkspace());
    if (lastWorkspace !== undefined && root !== lastWorkspace) pending?.abort();
    lastWorkspace = root;
    lastMembers = JSON.stringify(wb.getWorkspace()?.sessionIds);
    for (const remove of launchers.splice(0)) remove();
    const type = types.get("terminal");
    if (!type) return;
    launchers.push(
      wb.registerLauncher({
        id: "terminal.new",
        group: "tools",
        title: text("create"),
        create: (workspace) => launch(workspace),
      }),
    );
    const sessions = new Set(members());
    for (const tab of right.openTabs.getSnapshot()) {
      if (tab.kind !== "terminal" || !sessions.has(tab.sessionId)) continue;
      const entry = resource(tab.sessionId, tab.contentId, type.title(tab.contentId));
      launchers.push(
        wb.registerLauncher({
          id: `terminal:${entry.key}`,
          group: "tools",
          title: entry.title,
          create(workspace) {
            if (
              checkout(workspace) === root &&
              checkout(wb.getWorkspace()) === root &&
              members().includes(tab.sessionId)
            )
              wb.open(entry);
          },
        }),
      );
    }
  }
  const releases = [
    types.subscribe(refresh),
    right.openTabs.subscribe(refresh),
    workspaces.list.subscribe(refresh),
    locale.subscribe(refresh),
    wb.subscribe(() => {
      if (
        checkout(wb.getWorkspace()) !== lastWorkspace ||
        JSON.stringify(wb.getWorkspace()?.sessionIds) !== lastMembers
      ) {
        refresh();
      }
    }),
  ];
  refresh();
  return () => {
    pending?.abort();
    for (const off of releases) off();
    for (const remove of launchers) remove();
    panel.dispose();
    removeProvider();
    copy();
  };
}
