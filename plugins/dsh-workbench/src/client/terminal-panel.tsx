import { useEffect, useState, useSyncExternalStore, type ComponentType } from "react";
import type { Context } from "@deepseek-ai/cordis";
import type {} from "@deepseek-ai/dsh-client-ui-theme/client";
import type {} from "@deepseek-ai/dsh-client-ui-sidebar-terminal/client";
import type { PropsRuntime } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { MainPanelId } from "@deepseek-ai/dsh-client-ui-layout/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import type { TerminalView } from "@deepseek-ai/dsh-api-terminal-controller/client";
import type { WorkbenchResource } from "../../../_shared/workbench.ts";
import type { WorkspaceTabs } from "./store.ts";

export const TERMINAL_PANEL = "workbench.terminal" as MainPanelId;
const SLOT = "sidebar.right.pane.tab";
const NATIVE = "@deepseek-ai/dsh-client-ui-sidebar-terminal";

// Only reuse the built-in 0.4 terminal seat. Unknown replacements may rely on
// other sidebar props, so leave them under their own layout manager.
function nativeSeat(ctx: Context) {
  const entry = ctx.slots?.entriesOfSlot(SLOT).find((e) => e.options.key === NATIVE);
  if (
    !entry ||
    (entry.module && entry.module !== NATIVE) ||
    typeof entry.component !== "function" ||
    !entry.inject ||
    entry.locale !== "sidebarTerminal"
  )
    return;
  return entry;
}

interface Selection {
  paneId?: string | undefined;
  sessionId: SessionId;
  tabId: string;
  contentId: string;
  model: TerminalView;
  Body: ComponentType<BodyProps>;
}
type ThemeHook = PropsRuntime<"main">["useTheme"];
interface BodyProps {
  useTabInfo(): { tab: { id: string; visible: boolean; actions: { openTab(): void } } };
  useTerminal(): ReturnType<TerminalView["state"]["getSnapshot"]>;
  view(): TerminalView;
  useTheme: ThemeHook;
  t: (key: string, params?: Record<string, string>) => string;
}

export function terminalPanel(
  ctx: Context,
  wb: WorkspaceTabs,
  missing: () => string,
  newTerminal: (owner: SessionId, contentId: string, paneId?: string) => void,
  members: () => readonly SessionId[],
) {
  const right = ctx.sidebarRight;
  let selection: Selection | undefined;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };
  const snapshot = () => selection;
  const set = (next: Selection | undefined) => {
    selection = next;
    for (const listener of listeners) listener();
  };
  function Screen({ selected, useTheme }: { selected: Selection; useTheme: ThemeHook }) {
    const { Body, model, tabId } = selected;
    const state = useSyncExternalStore(model.state.subscribe, model.state.getSnapshot);
    return (
      <Body
        view={() => model}
        useTerminal={() => state}
        useTheme={useTheme}
        useTabInfo={() => ({
          tab: {
            id: tabId,
            visible: true,
            actions: {
              openTab: () => newTerminal(selected.sessionId, selected.contentId, selected.paneId),
            },
          },
        })}
        t={ctx.locale.bind("sidebarTerminal") as BodyProps["t"]}
      />
    );
  }
  function Main({ useTheme }: PropsRuntime<"main">) {
    const selected = useSyncExternalStore(subscribe, snapshot);
    const mounted = useSyncExternalStore(right.mounted.subscribe, right.mounted.getSnapshot);
    // A TerminalView owns a single render acknowledgement stream. The native
    // dock must have left the screen before its model mounts in this column.
    if (mounted !== undefined) return null;
    return <Frame selected={selected} useTheme={useTheme} />;
  }
  function Frame({ selected, useTheme }: { selected: Selection | undefined; useTheme: ThemeHook }) {
    if (!selected) return <p role="status">{missing()}</p>;
    return (
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflow: "hidden",
          display: "grid",
          gridTemplateRows: "minmax(0,1fr)",
          gridTemplateColumns: "minmax(0,1fr)",
        }}
      >
        <Screen
          key={JSON.stringify([selected.sessionId, selected.tabId, selected.contentId])}
          selected={selected}
          useTheme={useTheme}
        />
      </div>
    );
  }
  const dispose = ctx.slots?.inject("main", () =>
    ctx.slots.register({ name: "main", key: TERMINAL_PANEL }, Main),
  );
  const clear = () => {
    if (!selection) return;
    const active = wb.getActive();
    if (
      active?.kind !== "terminal" ||
      !members().includes(selection.sessionId) ||
      active.params.sessionId !== selection.sessionId ||
      active.params.contentId !== selection.contentId ||
      !right.openTabs
        .getSnapshot()
        .some(
          (row) =>
            row.sessionId === selection?.sessionId &&
            row.tabId === selection.tabId &&
            row.contentId === selection.contentId,
        )
    )
      set(undefined);
  };
  const off = wb.subscribe(clear);
  const inventory = right.openTabs.subscribe(clear);
  const seat = ctx.slots?.subscribe(SLOT, () => {
    if (selection && nativeSeat(ctx)?.component !== selection.Body) set(undefined);
  });
  function resolve(
    sessionId: SessionId,
    tabId: string,
    contentId: string,
    create: boolean,
  ): Selection | undefined {
    const entry = nativeSeat(ctx);
    if (!entry) return;
    // view() mints a new PTY when a binding was lost. Only a user-initiated
    // New Terminal action may cross that boundary.
    if (!create && !ctx.webTerminals.boundTerminal(sessionId, contentId))
      throw new Error(missing());
    const injected = entry.inject!(sessionId as never) as {
      view?: (key: string) => TerminalView;
    };
    if (typeof injected.view !== "function") return;
    const model = injected.view(tabId);
    return { sessionId, tabId, contentId, model, Body: entry.component as Selection["Body"] };
  }
  // A restored layout can contain different resource keys for the same native
  // occurrence. Only the first visible pane can own its acknowledgement stream.
  function ownsSide(tab: WorkbenchResource, paneId?: string) {
    if (wb.getSideActive(paneId) !== tab || !members().some((id) => id === tab.params.sessionId))
      return false;
    const same = (other: WorkbenchResource | null) =>
      other?.kind === "terminal" &&
      other.params.sessionId === tab.params.sessionId &&
      other.params.contentId === tab.params.contentId;
    if (same(wb.getActive())) return false;
    if (paneId === undefined) return true;
    return wb.getSideIds().find((id) => same(wb.getSideActive(id))) === paneId;
  }
  async function loadSide(tab: WorkbenchResource, signal: AbortSignal, paneId?: string) {
    const workspace = wb.getWorkspace();
    const sessionId = members().find((id) => id === tab.params.sessionId);
    if (
      signal.aborted ||
      !sessionId ||
      right.mounted.getSnapshot() === sessionId ||
      !ownsSide(tab, paneId)
    )
      return;
    const release = await right.retain(sessionId, signal);
    try {
      if (
        signal.aborted ||
        wb.getWorkspace()?.id !== workspace?.id ||
        wb.getWorkspace()?.path !== workspace?.path ||
        !ownsSide(tab, paneId) ||
        !members().includes(sessionId) ||
        right.mounted.getSnapshot() === sessionId
      )
        return;
      const found = right
        .tabsIn(sessionId)
        .find((t) => t.kind === "terminal" && t.contentId === tab.params.contentId);
      if (found) {
        const selected = resolve(sessionId, found.id, found.contentId, false);
        if (selected) return { ...selected, paneId };
      }
    } finally {
      release();
    }
  }
  function Side({
    tab,
    useTheme,
    paneId,
  }: {
    tab: WorkbenchResource;
    useTheme: ThemeHook;
    paneId: string | undefined;
  }) {
    const owns = useSyncExternalStore(wb.subscribe, () => ownsSide(tab, paneId));
    const mounted = useSyncExternalStore(right.mounted.subscribe, right.mounted.getSnapshot);
    const main = useSyncExternalStore(subscribe, snapshot);
    // The selected native tab can remain mounted even in a collapsed dock.
    const conflict =
      mounted === tab.params.sessionId ||
      (main !== undefined &&
        main.sessionId === tab.params.sessionId &&
        main.contentId === tab.params.contentId);
    const inventory = useSyncExternalStore(right.openTabs.subscribe, right.openTabs.getSnapshot);
    const component = useSyncExternalStore(
      (fn) => ctx.slots?.subscribe(SLOT, fn) ?? (() => {}),
      () => nativeSeat(ctx)?.component,
    );
    const [selected, setSelected] = useState<Selection | null>();
    useEffect(() => {
      setSelected(undefined);
      if (!owns || conflict || !component) return;
      const request = new AbortController();
      void loadSide(
        tab,
        AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
        paneId,
      ).then(
        (value) => {
          if (!request.signal.aborted) setSelected(value ?? null);
        },
        () => {
          if (!request.signal.aborted) setSelected(null);
        },
      );
      return () => request.abort();
    }, [tab, conflict, component, paneId, owns]);
    if (!owns) return <p role="status">{missing()}</p>;
    const active = wb.getActive();
    if (conflict || !component)
      return (
        <div className="wb-home">
          {!!component &&
            active?.kind === "session" &&
            active.key === tab.params.sessionId &&
            !!wb.rendererFor(active) && (
              <button type="button" onClick={() => wb.swapSessionAndTerminal(paneId)}>
                {ctx.locale.bind("workbench.terminal")("swap")}
              </button>
            )}
          <button type="button" onClick={() => wb.activate(tab)}>
            {ctx.locale.bind("workbench.terminal")("main")}
          </button>
        </div>
      );
    if (selected === undefined) return null;
    const valid =
      selected &&
      selected.model !== main?.model &&
      selected.Body === component &&
      inventory.some(
        (row) =>
          row.sessionId === selected.sessionId &&
          row.tabId === selected.tabId &&
          row.contentId === selected.contentId,
      );
    return <Frame selected={valid ? selected : undefined} useTheme={useTheme} />;
  }
  return {
    loadSide,
    renderPane(tab: WorkbenchResource, runtime: unknown, paneId?: string) {
      return (
        <Side
          key={JSON.stringify([paneId, tab.key, tab.params.sessionId, tab.params.contentId])}
          paneId={paneId}
          tab={tab}
          useTheme={(runtime as PropsRuntime<"shell.overlay">).useTheme}
        />
      );
    },
    supported: () => !!nativeSeat(ctx),
    show(sessionId: SessionId, tabId: string, contentId: string, create: boolean) {
      const next = resolve(sessionId, tabId, contentId, create);
      if (!next) return false;
      ctx.layout.selectPanel(TERMINAL_PANEL);
      set(next);
      return true;
    },
    dispose() {
      off();
      inventory();
      seat?.();
      dispose?.();
      listeners.clear();
      selection = undefined;
    },
  };
}
