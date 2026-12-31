import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Context } from "@deepseek-ai/cordis";
import type { PropsRuntime, PropsRenderSlots } from "@deepseek-ai/dsh-client-ui-slots/client";
import type { MainPanelId } from "@deepseek-ai/dsh-client-ui-layout/client";
import type { SessionId } from "@deepseek-ai/dsh-session/types";
import type { WorkspaceId } from "@deepseek-ai/dsh-api-workspace-controller/client";
import type {} from "@deepseek-ai/dsh-client-ui-workspace/client";
import type {} from "@deepseek-ai/dsh-client-ui-session/client";
import type {} from "@deepseek-ai/dsh-client-ui-session-status/client";
import type {} from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {} from "@deepseek-ai/dsh-client-locale/client";
import type { LauncherItem, Workbench } from "../../../_shared/workbench.ts";
import { WorkspaceTabs, identity } from "./store.ts";
import { css } from "./styles.ts";
import { Divider, Pane, PaneBoundary } from "./Split.tsx";
import { setupTerminal } from "./terminal.ts";
import { TERMINAL_PANEL } from "./terminal-panel.tsx";
import { overlayChildren, renderSessionPane, setupSessionPane } from "./session-pane.tsx";

declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface LocaleNamespaceMap {
    workbench: keyof typeof en;
  }
}
declare module "@deepseek-ai/cordis" {
  interface Context {
    workbench: Workbench;
  }
}
export const inject = ["slots", "locale", "uiSession", "sessions", "layout", "uiWorkspace"];
const HOME = "workbench.home" as MainPanelId;
const en = {
  tabs: "Workspace tabs",
  workspace: "Switch workspace",
  close: "Close tab",
  new: "New tab",
  session: "New session",
  agents: "Agents",
  tools: "Tools",
  reopen: "Reopen closed tab",
  missing: "This view is unavailable",
  running: "Running",
  pending: "Action required",
  unread: "Unread",
  failed: "Failed",
  pin: "Keep open",
  split: "Move to split",
  right: "Split right",
  down: "Split below",
  merge: "Merge all tabs",
  back: "Move to main",
  resize: "Resize panes",
  side: "Secondary tabs",
};
const zh = {
  tabs: "工作区标签页",
  workspace: "切换工作区",
  close: "关闭标签页",
  new: "新建标签页",
  session: "新会话",
  agents: "智能体",
  tools: "工具",
  reopen: "重新打开关闭的标签页",
  missing: "此视图暂不可用",
  running: "运行中",
  pending: "等待操作",
  unread: "未读",
  failed: "执行失败",
  pin: "保留标签页",
  split: "移到副栏",
  right: "向右分屏",
  down: "向下分屏",
  merge: "合并所有标签页",
  back: "移回主栏",
  resize: "调整分屏大小",
  side: "副栏标签页",
};
const icons: Record<string, string> = { session: "◉", file: "◇", diff: "±", terminal: "›_" };
export function apply(ctx: Context) {
  ctx.effect(() => ctx.locale.register("workbench", { en, zh }), "workbench locales");
  const translate = ctx.locale.bind("workbench");
  const t = (key: keyof typeof en) => translate(key);
  let storage: Storage | undefined;
  try {
    storage = window.localStorage;
  } catch {
    /* Private windows may disable storage. */
  }
  const wb = new WorkspaceTabs(() => ctx.layout.selectPanel(HOME), storage, t("missing"));
  const current = ctx.uiSession.adapter.current;
  let restoreTarget: string | undefined;
  const native: LauncherItem = {
    id: "native",
    group: "agents",
    title: "DeepSeek Harness",
    async create(w) {
      const session = await ctx.sessions.create({ workspaceId: w.id as WorkspaceId });
      if (wb.getWorkspace()?.id === w.id) ctx.uiWorkspace.openSession(session);
    },
  };
  function Launcher({ dismiss }: { dismiss?: () => void }) {
    useSyncExternalStore(wb.subscribe, wb.snapshot);
    const workspace = wb.getWorkspace();
    if (!workspace) return null;
    const items = [native, ...wb.launchers.values()];
    return (
      <div className="wb-launcher">
        {(["agents", "tools"] as const).map((group) => {
          const entries = items.filter((x) => x.group === group);
          if (!entries.length) return null;
          return (
            <section key={group}>
              <strong>{t(group)}</strong>
              {entries.map((item) => (
                <button
                  key={item.id}
                  onClick={() => {
                    dismiss?.();
                    wb.fail("");
                    void Promise.resolve()
                      .then(() => item.create(workspace))
                      .catch((e) => {
                        if (wb.getWorkspace() === workspace) wb.fail(e);
                      });
                  }}
                >
                  {item.title}
                </button>
              ))}
            </section>
          );
        })}
        {wb.canReopen && (
          <button
            onClick={() => {
              dismiss?.();
              wb.reopen();
            }}
          >
            ↶ {t("reopen")}
          </button>
        )}
      </div>
    );
  }
  function Home() {
    useSyncExternalStore(wb.subscribe, wb.snapshot);
    return (
      <div className="wb-home">
        <h2>{wb.getWorkspace()?.path}</h2>
        <Launcher />
      </div>
    );
  }
  function Strip(runtime: PropsRuntime<"shell.overlay"> & PropsRenderSlots<"workbench.session">) {
    const { useWorkspaces, usePanelInfo, useSessions, useSessionStatus } = runtime;
    useSyncExternalStore(wb.subscribe, wb.snapshot);
    const key = useSyncExternalStore(current.subscribe, current.getSnapshot).key as
      | SessionId
      | undefined;
    const { items, archivedSessionIds } = useWorkspaces((s) => s);
    const panel = usePanelInfo((s) => s.activePanelId);
    const sessions = useSessions((s) => s.byId);
    const statuses = useSessionStatus((s) => s);
    const owner = items.find((w) => key && w.sessionIds.includes(key));
    const w = wb.getWorkspace();
    const shown = items.find((item) => item.workspaceId === w?.id);
    const last = useRef("");
    const previousPanel = useRef<MainPanelId | null>(null);
    const [menu, setMenu] = useState<false | "new" | "split">(false);
    const center = useRef<HTMLDivElement>(null);
    const secondary = useRef<HTMLButtonElement>(null);
    const [width, setWidth] = useState(0);
    const narrow = width < 720;
    const [bottom, setBottom] = useState(0);
    useLayoutEffect(() => {
      if (!center.current) return;
      const tools = center.current.closest("[data-shell-overlay]")?.previousElementSibling;
      const observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (entry.target === tools) setBottom(entry.target.getBoundingClientRect().height);
          else setWidth(entry.contentRect.width);
        }
      });
      observer.observe(center.current);
      if (tools?.matches("[data-shell-bottom]")) observer.observe(tools);
      return () => observer.disconnect();
    }, [w?.id, shown?.workspaceId]);
    const controls = useRef<HTMLDivElement>(null);
    const selected = useRef<HTMLButtonElement>(null);
    useLayoutEffect(() => {
      if (shown)
        wb.reconcile(
          new Set(shown.sessionIds.filter((id) => !archivedSessionIds.includes(id))),
          panel === null && !!owner,
        );
      if (!owner || !key || !sessions[key]) {
        if (!shown && !key && items.length && items.every((item) => item.sessionIds.length === 0)) {
          const first = items[0]!;
          wb.browse({ id: first.workspaceId, path: first.path });
        }
        return;
      }
      const signature = JSON.stringify([owner.workspaceId, owner.path, key, panel]);
      if (last.current === signature) return;
      const restore = !last.current || restoreTarget === key;
      const leavingTerminal = previousPanel.current === TERMINAL_PANEL;
      previousPanel.current = panel;
      last.current = signature;
      if (panel !== null && shown) return;
      restoreTarget = undefined;
      const active = wb.getActive();
      if (
        active?.kind === "terminal" &&
        !leavingTerminal &&
        active.params.sessionId === key &&
        wb.getWorkspace()?.id === owner.workspaceId
      )
        return;
      const members = new Set<string>(
        owner.sessionIds.filter((id) => !archivedSessionIds.includes(id)),
      );
      if (!members.has(key)) return;
      wb.follow(
        { id: owner.workspaceId, path: owner.path },
        { kind: "session", key, title: sessions[key].displayTitle, params: { sessionId: key } },
        restore,
        members,
      );
    }, [owner, key, panel, sessions, archivedSessionIds, shown, items]);
    const active = wb.getActive();
    const side = wb.getSideActive();
    const down = narrow || wb.direction === "down";
    useLayoutEffect(() => {
      secondary.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, [side, down]);
    useLayoutEffect(() => {
      selected.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }, [active, side, down]);
    useLayoutEffect(() => {
      if (!menu) return;
      const outside = (e: PointerEvent) => {
        if (!controls.current?.contains(e.target as Node)) setMenu(false);
      };
      const escape = (e: KeyboardEvent) => {
        if (e.key === "Escape") setMenu(false);
      };
      document.addEventListener("pointerdown", outside, true);
      document.addEventListener("keydown", escape);
      return () => {
        document.removeEventListener("pointerdown", outside, true);
        document.removeEventListener("keydown", escape);
      };
    }, [menu]);
    if (!w || !shown) return null;
    const main = wb.getMainTabs();
    const candidates = main.length > 1 ? main.filter((r) => wb.rendererFor(r)) : [];
    const workspaceSelect = (
      <select
        aria-label={t("workspace")}
        title={w.path}
        value={w.id}
        onChange={(e) => {
          const next = items.find((item) => item.workspaceId === e.currentTarget.value);
          if (!next) return;
          const saved = wb.savedTarget({
            id: next.workspaceId,
            path: next.path,
          }) as SessionId | null;
          const target =
            saved && next.sessionIds.includes(saved) && !archivedSessionIds.includes(saved)
              ? saved
              : next.sessionIds.find((id) => !archivedSessionIds.includes(id));
          if (target) {
            restoreTarget = target;
            ctx.uiWorkspace.openSession(target);
          } else wb.browse({ id: next.workspaceId, path: next.path });
        }}
      >
        {items.map((item) => (
          <option key={item.workspaceId} value={item.workspaceId}>
            {item.title || item.path}
          </option>
        ))}
      </select>
    );
    const tabs = (isSide: boolean) => (
      <div className="wb-tabs">
        {(isSide ? wb.getSideTabs() : main).map((r) => {
          const id = identity(r),
            isActive = (isSide ? side : active) === r,
            session = r.kind === "session" ? sessions[r.key as SessionId] : undefined;
          const agent = session ? wb.label(r.key) : undefined;
          const title = session?.blank ? agent || t("session") : session?.displayTitle || r.title;
          const status = session && statuses.get(session.id);
          const badge = status?.pendingInteraction
            ? "pending"
            : status?.completionFailed
              ? "failed"
              : (status?.running ?? session?.running)
                ? "running"
                : status?.completionUnread
                  ? "unread"
                  : null;
          const preview = wb.isPreview(r);
          return (
            <div
              className="wb-tab"
              key={id}
              data-active={isActive || undefined}
              draggable
              onDragStart={(e) => e.dataTransfer.setData("application/x-dsh-tab", id)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                wb.move(e.dataTransfer.getData("application/x-dsh-tab"), id);
              }}
              onAuxClick={(e) => {
                if (e.button === 1) wb.close(r);
              }}
            >
              <button
                ref={isActive ? (isSide ? secondary : selected) : null}
                aria-pressed={isActive}
                aria-label={[agent !== title && agent, title, badge && t(badge)]
                  .filter(Boolean)
                  .join(" · ")}
                title={[agent, r.params.path ?? title, preview ? t("pin") : null]
                  .filter(Boolean)
                  .join(" · ")}
                onClick={() => (isSide ? wb.selectSide(r) : wb.activate(r))}
                onDoubleClick={() => wb.pin(r)}
              >
                <span aria-hidden>{agent ? "✦" : (icons[r.kind] ?? "□")}</span>
                <span className="wb-name" style={{ fontStyle: preview ? "italic" : "normal" }}>
                  {title}
                </span>
                {badge && <i data-status={badge} title={t(badge)} />}
              </button>
              <button aria-label={`${t("close")} · ${title}`} onClick={() => wb.close(r)}>
                ×
              </button>
            </div>
          );
        })}
      </div>
    );
    const render = side && wb.rendererFor(side);
    const direction = down ? "right" : "down";
    return (
      <div className="wb-grid" style={{ bottom }}>
        <style>{css}</style>
        <div className="wb-center" ref={center}>
          <div className="wb-bar" aria-label={t("tabs")}>
            {workspaceSelect}
            {tabs(false)}
            <div ref={controls} style={{ marginInlineStart: "auto", display: "flex" }}>
              {!!candidates.length && (
                <button
                  title={t("split")}
                  aria-label={t("split")}
                  aria-expanded={menu === "split"}
                  onClick={() => setMenu(menu === "split" ? false : "split")}
                >
                  ◫
                </button>
              )}
              <button
                className="wb-new"
                aria-label={t("new")}
                aria-expanded={menu === "new"}
                onClick={() => setMenu(menu === "new" ? false : "new")}
              >
                +
              </button>
              {menu === "new" && <Launcher dismiss={() => setMenu(false)} />}
              {menu === "split" && !!candidates.length && (
                <div className="wb-launcher">
                  {(["right", "down"] as const).map(
                    (d) =>
                      (side ? (down ? d === "down" : d === "right") : !narrow || d === "down") && (
                        <section key={d}>
                          <strong>{t(side ? "split" : d)}</strong>
                          {candidates.map((r) => (
                            <button
                              key={identity(r)}
                              title={r.params.path ?? r.title}
                              onClick={() => {
                                setMenu(false);
                                wb.split(r, side ? wb.direction : d);
                              }}
                            >
                              {icons[r.kind]} {r.title}
                            </button>
                          ))}
                        </section>
                      ),
                  )}
                </div>
              )}
            </div>
            {wb.error && (
              <button role="alert" className="wb-error" onClick={() => wb.fail("")}>
                {wb.error} ×
              </button>
            )}
          </div>
          {side && (
            <>
              <div className="wb-side">
                <div className="wb-bar" aria-label={t("side")}>
                  {tabs(true)}
                  <button
                    style={{ marginInlineStart: "auto" }}
                    title={t("back")}
                    aria-label={t("back")}
                    onClick={() => wb.activate(side)}
                  >
                    {down ? "↑" : "←"}
                  </button>
                  {!narrow && (
                    <button
                      title={t(direction)}
                      aria-label={t(direction)}
                      onClick={() => wb.resize(wb.ratio, direction)}
                    >
                      {down ? "◫" : "⊟"}
                    </button>
                  )}
                  <button title={t("merge")} aria-label={t("merge")} onClick={() => wb.merge()}>
                    ⊞
                  </button>
                </div>
                <div className="wb-body">
                  {render ? (
                    <PaneBoundary
                      key={JSON.stringify([w.id, w.path, identity(side)])}
                      missing={t("missing")}
                    >
                      <Pane render={() => render(side, runtime)} />
                    </PaneBoundary>
                  ) : (
                    <div className="wb-home">
                      {t("missing")}
                      <button onClick={() => wb.activate(side)}>{t("back")}</button>
                    </div>
                  )}
                </div>
              </div>
              <Divider
                key={JSON.stringify([w.id, w.path, down])}
                wb={wb}
                width={width}
                down={down}
                label={t("resize")}
              />
            </>
          )}
        </div>
      </div>
    );
  }
  ctx.effect(
    () => ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: HOME }, Home)),
    "workbench home",
  );
  ctx.effect(
    () =>
      wb.registerProvider({
        kind: "session",
        renderPane: (r, runtime) => renderSessionPane(ctx, r, runtime),
        activate(r) {
          ctx.uiWorkspace.openSession(r.key as SessionId);
        },
      }),
    "session tabs",
  );
  ctx.effect(() => ctx.reflect.provide("workbench", wb), "workbench service");
  ctx.effect(() => setupTerminal(ctx, wb), "terminal tabs");
  ctx.effect(
    () =>
      ctx.slots.inject("shell.overlay", () =>
        ctx.slots.register(
          { name: "shell.overlay", id: "dsh-workbench", children: overlayChildren },
          Strip,
        ),
      ),
    "workspace tabs",
  );
  ctx.effect(() => setupSessionPane(ctx), "session pane");
}
