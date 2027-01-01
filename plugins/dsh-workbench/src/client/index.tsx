import { useLayoutEffect, useRef, useState, useSyncExternalStore, useMemo, useEffect } from "react";
import type { ReactNode } from "react";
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
import { Layout, Pane, PaneBoundary } from "./Split.tsx";
import { catalog, type TreeWorkspace } from "./catalog.ts";
import { directory, same } from "./directory.ts";
import { Project, archives, projectEn, projectZh } from "./Project.tsx";
import { setupTerminal } from "./terminal.ts";
import { browserEn, browserZh, setupBrowser } from "./Preview.tsx";
import { reviewEn, reviewZh, setupReview } from "./Review.tsx";
import { setupEn, setupZh, Setup } from "./Setup.tsx";
import { TERMINAL_PANEL } from "./terminal-panel.tsx";
import { overlayChildren, renderSessionPane, setupSessionPane } from "./session-pane.tsx";

declare module "@deepseek-ai/dsh-client-ui-slots/client" {
  interface SlotMap {
    "layout.center": { kind: "single"; scope: "root"; owner: { main: ReactNode } };
    "sidebar.workspaces.content": { kind: "single"; scope: "root" };
  }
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
function revealTab(button: HTMLButtonElement | null) {
  button?.scrollIntoView({ block: "nearest", inline: "nearest" });
}
const projectCss = `
.wb-projects{overflow:auto;min-height:0;flex:1;padding:4px 10px 16px;font-size:13px;color:var(--dsw-alias-label-primary)}
.wb-projects button{display:flex;align-items:center;gap:7px;width:100%;height:31px;padding:4px 7px;font:inherit;color:inherit;cursor:pointer;border:0;border-radius:7px;background:none;text-align:start;white-space:nowrap;overflow:hidden}
.wb-projects button:hover{background:color-mix(in srgb,currentColor 5%,transparent)}
.wb-projects button[aria-current=true]{background:color-mix(in srgb,currentColor 9%,transparent);font-weight:500}
.wb-projects button span:nth-child(2){text-overflow:ellipsis;overflow:hidden}
.wb-projects small{margin-inline-start:auto;opacity:.65}
.wb-projects .wb-chat{padding-inline-start:22px}
.wb-projects .wb-project{font-weight:600;margin-top:8px}
.wb-checkout{margin-inline-start:9px;border-inline-start:1px solid var(--dsw-alias-border-l3);padding-inline-start:5px}
.wb-actions{display:flex;gap:4px}.wb-actions button:first-child{border:1px solid var(--dsw-alias-border-l3);justify-content:center}.wb-actions button:last-child{width:auto;font-size:17px}
.wb-bar button:disabled{opacity:.35;cursor:default}`;
const en = {
  ...browserEn,
  ...reviewEn,
  ...setupEn,
  ...projectEn,
  tabs: "Workspace tabs",
  previous: "Go back",
  next: "Go forward",
  refresh: "Refresh worktrees",
  retry: "Could not refresh worktrees. Retry",
  empty: "Add a project in Manage projects",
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
  merge: "Merge this pane into main",
  back: "Move to main",
  resize: "Resize panes",
  rotate: "Right-click or press Enter to switch split direction",
  side: "Secondary tabs",
};
const zh = {
  ...browserZh,
  ...reviewZh,
  ...setupZh,
  ...projectZh,
  tabs: "工作区标签页",
  previous: "后退",
  next: "前进",
  refresh: "刷新工作树",
  retry: "工作树刷新失败，点击重试",
  empty: "请在“管理项目”中添加项目",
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
  merge: "将此栏合并到主栏",
  back: "移回主栏",
  resize: "调整分屏大小",
  rotate: "右键或按回车切换分屏方向",
  side: "副栏标签页",
};
const icons: Record<string, string> = {
  browser: "◎",
  review: "⑂",
  session: "◉",
  file: "◇",
  diff: "±",
  terminal: "›_",
};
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
  const review = setupReview(ctx, wb, t);
  function refreshAll() {
    review.refresh();
    void roots.refresh();
  }
  const archive = archives(storage);
  const roots = directory(async (path) => (await ctx.workspaces.create({ path })).workspaceId);
  wb.resolveWorkspaceId = roots.resolve;
  ctx.effect(() => () => roots.dispose());
  const current = ctx.uiSession.adapter.current;
  let restoreTarget: string | undefined;
  const native: LauncherItem = {
    id: "native",
    group: "agents",
    title: "DeepSeek Harness",
    async create(w) {
      const workspaceId = (await roots.resolve(w)) as WorkspaceId;
      if (!same(wb.getWorkspace(), w)) return;
      const session = await ctx.sessions.create({ workspaceId });
      if (same(wb.getWorkspace(), w)) ctx.uiWorkspace.openSession(session);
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
                        if (same(wb.getWorkspace(), workspace)) wb.fail(e);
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
  function useProjects({ useWorkspaces, useSessions }: PropsRuntime<"shell.overlay">) {
    const { items, archivedSessionIds } = useWorkspaces((s) => s);
    const sessions = useSessions((s) => s.byId);
    const trees = useSyncExternalStore(roots.subscribe, roots.snapshot);
    const projects = useMemo(
      () => (trees ? catalog(items, sessions, archivedSessionIds, trees) : []),
      [items, sessions, archivedSessionIds, trees],
    );
    return { projects, sessions, items, loading: !trees };
  }
  function choose(w: TreeWorkspace) {
    if (same(wb.getWorkspace(), w)) return;
    const saved = wb.savedTarget(w);
    const target = saved && w.sessionIds.includes(saved) ? saved : w.sessionIds[0];
    if (!target) {
      restoreTarget = undefined;
      wb.browse(w);
      return;
    }
    restoreTarget = target;
    ctx.uiWorkspace.openSession(target as SessionId);
  }
  function Sidebar(runtime: PropsRuntime<"sidebar.workspaces.content">) {
    const { projects, sessions, loading } = useProjects(runtime);
    useSyncExternalStore(wb.subscribe, wb.snapshot);
    const selected = projects.find((p) => same(wb.getWorkspace(), p));
    const failed = useSyncExternalStore(roots.subscribe, roots.failed);
    const groups = new Map<string, TreeWorkspace[]>();
    for (const project of projects) {
      const rows = groups.get(project.root) ?? [];
      rows.push(project);
      groups.set(project.root, rows);
    }
    return (
      <div className="wb-projects">
        <style>{projectCss}</style>
        <div className="wb-actions">
          <button
            disabled={!selected}
            onClick={() => {
              if (selected) void Promise.resolve(native.create(selected)).catch((e) => wb.fail(e));
            }}
          >
            ＋ {t("session")}
          </button>
          <button title={t("refresh")} aria-label={t("refresh")} onClick={refreshAll}>
            ↻
          </button>
        </div>
        {failed && <button onClick={() => void roots.refresh()}>{t("retry")}</button>}
        {!projects.length && <p>{loading ? "…" : t("empty")}</p>}
        {[...groups].map(([root, rows]) => (
          <Project
            key={root}
            rows={rows}
            selected={selected}
            choose={choose}
            review={(row) => review.row(row, choose)}
            setup={(row) => (
              <Setup
                key={JSON.stringify([row.id, row.path, row.branch])}
                row={row}
                t={t}
                onFinish={refreshAll}
              />
            )}
            archive={archive}
            refresh={roots.refresh}
            t={t}
            render={(row) =>
              row.sessionIds.map((id) => {
                const session = sessions[id as SessionId];
                const title = session?.displayTitle || wb.label(id) || t("session");
                return (
                  <button
                    key={id}
                    className="wb-chat"
                    aria-current={
                      (wb.getActive()?.kind === "session" && wb.getActive()?.key === id) ||
                      undefined
                    }
                    title={title}
                    onClick={() => {
                      restoreTarget = undefined;
                      ctx.uiWorkspace.openSession(id as SessionId);
                    }}
                  >
                    <span>{session?.running ? "●" : wb.label(id) ? "✦" : "◦"}</span>
                    <span>{title}</span>
                  </button>
                );
              })
            }
          />
        ))}
      </div>
    );
  }
  const direct = !!ctx.slots.spec?.("layout.center");
  function Strip(
    runtime: PropsRuntime<"shell.overlay"> &
      PropsRenderSlots<"workbench.session"> & { main?: ReactNode },
  ) {
    const { usePanelInfo, useSessionStatus } = runtime;
    useSyncExternalStore(wb.subscribe, wb.snapshot);
    const key = useSyncExternalStore(current.subscribe, current.getSnapshot).key as
      | SessionId
      | undefined;
    const { items, projects, sessions, loading } = useProjects(runtime);
    const signature = JSON.stringify(items.map((item) => [item.workspaceId, item.path]));
    useEffect(() => {
      void roots.refresh();
      window.addEventListener("focus", roots.refresh);
      return () => window.removeEventListener("focus", roots.refresh);
    }, [signature]);
    const panel = usePanelInfo((s) => s.activePanelId);
    const statuses = useSessionStatus((s) => s);
    const owner = projects.find((w) => key && w.sessionIds.includes(key));
    const w = wb.getWorkspace();
    const shown = projects.find((item) => same(w, item));
    const last = useRef("");
    const previousPanel = useRef<MainPanelId | null>(null);
    const [menu, setMenu] = useState<false | string>(false);
    const controls = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      if (loading) return;
      if (w && !shown) {
        last.current = "";
        restoreTarget = undefined;
        wb.detach();
        const next = owner ?? projects[0];
        if (next) {
          if (owner && key && sessions[key])
            wb.follow(
              owner,
              {
                kind: "session",
                key,
                title: sessions[key].displayTitle,
                params: { sessionId: key },
              },
              true,
              new Set(owner.sessionIds),
            );
          else choose(next);
        }
        return;
      }
      if (shown) {
        wb.updateWorkspace(shown);
        wb.reconcile(new Set(shown.sessionIds), panel === null && !!owner);
      }
      if (!owner || !key || !sessions[key]) {
        if (!shown && !key && projects.length) choose(projects[0]!);
        return;
      }
      const signature = JSON.stringify([owner.id, owner.path, key, panel]);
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
        same(wb.getWorkspace(), owner)
      )
        return;
      const members = new Set(owner.sessionIds);
      if (!members.has(key)) return;
      wb.follow(
        owner,
        { kind: "session", key, title: sessions[key].displayTitle, params: { sessionId: key } },
        restore,
        members,
      );
    }, [owner, key, panel, sessions, shown, projects, loading, w]);
    const active = wb.getActive();
    useLayoutEffect(() => setMenu(false), [w?.id, w?.path]);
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
    if (!direct && (!w || !shown)) return null;
    const main = wb.getMainTabs();
    const renderGroup = (pane: string, width: number, parentWidth: number) => {
      if (!w || !shown) return null;
      const primary = pane === "main";
      const side = primary ? null : wb.getSideActive(pane);
      const candidates = [
        ...(main.length > 1 ? main : []),
        ...(!primary && wb.getSideTabs(pane).length > 1 ? wb.getSideTabs(pane) : []),
      ].filter((r) => wb.rendererFor(r));
      const tabs = (isSide: boolean) => (
        <div className="wb-tabs">
          {(isSide ? wb.getSideTabs(pane) : main).map((r) => {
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
                  ref={isActive ? revealTab : null}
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
      const parent = wb.parent(pane);
      const down = parentWidth < 720 || parent?.direction === "down";
      const direction = down ? "right" : "down";
      const opened = menu === pane || (primary && menu === "new");
      return (
        <>
          <div className="wb-bar" aria-label={t(primary ? "tabs" : "side")}>
            {primary &&
              ([-1, 1] as const).map((delta) => {
                const target = wb.navigate(delta, false),
                  label = t(delta === -1 ? "previous" : "next");
                return (
                  <button
                    key={delta}
                    aria-label={label}
                    title={target ? `${label} · ${target.title}` : label}
                    disabled={!target}
                    onClick={() => wb.navigate(delta)}
                  >
                    {delta === -1 ? "‹" : "›"}
                  </button>
                );
              })}
            {tabs(!primary)}
            <div
              ref={opened ? controls : null}
              style={{ marginInlineStart: "auto", display: "flex" }}
            >
              {!!candidates.length && (
                <button
                  title={t("split")}
                  aria-label={t("split")}
                  aria-expanded={menu === pane}
                  onClick={() => setMenu(menu === pane ? false : pane)}
                >
                  ◫
                </button>
              )}
              {primary && (
                <button
                  className="wb-new"
                  aria-label={t("new")}
                  aria-expanded={menu === "new"}
                  onClick={() => setMenu(menu === "new" ? false : "new")}
                >
                  +
                </button>
              )}
              {primary && menu === "new" && <Launcher dismiss={() => setMenu(false)} />}
              {menu === pane && !!candidates.length && (
                <div className="wb-launcher">
                  {(["right", "down"] as const)
                    .filter((d) => d === "down" || width >= 720)
                    .map((d) => (
                      <section key={d}>
                        <strong>{t(d)}</strong>
                        {candidates.map((r) => (
                          <button
                            key={identity(r)}
                            title={r.params.path ?? r.title}
                            onClick={() => {
                              setMenu(false);
                              wb.split(r, d, pane);
                            }}
                          >
                            {icons[r.kind]} {r.title}
                          </button>
                        ))}
                      </section>
                    ))}
                </div>
              )}
            </div>
            {primary && wb.error && (
              <button role="alert" className="wb-error" onClick={() => wb.fail("")}>
                {wb.error} ×
              </button>
            )}
            {side && (
              <>
                <button
                  style={{ marginInlineStart: "auto" }}
                  title={t("back")}
                  aria-label={t("back")}
                  onClick={() => wb.activate(side)}
                >
                  {down ? "↑" : "←"}
                </button>
                {parent && parentWidth >= 720 && (
                  <button
                    title={t(direction)}
                    aria-label={t(direction)}
                    onClick={() => wb.resizeNode(parent.id, parent.ratio, direction)}
                  >
                    {down ? "◫" : "⊟"}
                  </button>
                )}
                <button title={t("merge")} aria-label={t("merge")} onClick={() => wb.merge(pane)}>
                  ⊞
                </button>
              </>
            )}
          </div>
          {side && (
            <div className="wb-body">
              {render ? (
                <PaneBoundary
                  key={JSON.stringify([w.id, w.path, identity(side)])}
                  missing={t("missing")}
                >
                  <Pane render={() => render(side, runtime, pane)} />
                </PaneBoundary>
              ) : (
                <div className="wb-home">
                  {t("missing")}
                  <button onClick={() => wb.activate(side)}>{t("back")}</button>
                </div>
              )}
            </div>
          )}
        </>
      );
    };
    return (
      <div className="wb-grid" data-integrated={direct || undefined}>
        <style>{css}</style>
        <Layout
          integrated={direct}
          rotateLabel={t("rotate")}
          native={runtime.main}
          ready={!!shown}
          wb={wb}
          label={t("resize")}
          render={renderGroup}
        />
      </div>
    );
  }
  ctx.effect(
    () =>
      ctx.slots.inject("sidebar.workspaces.content", () =>
        ctx.slots.register({ name: "sidebar.workspaces.content" }, Sidebar),
      ),
    "worktree sidebar",
  );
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
  ctx.effect(() => setupBrowser(ctx, wb, t), "browser tabs");
  ctx.effect(
    () =>
      direct
        ? ctx.slots.inject("layout.center", () =>
            ctx.slots.register({ name: "layout.center", children: overlayChildren }, Strip),
          )
        : ctx.slots.inject("shell.overlay", () =>
            ctx.slots.register(
              { name: "shell.overlay", id: "dsh-workbench", children: overlayChildren },
              Strip,
            ),
          ),
    "workspace tabs",
  );
  ctx.effect(() => setupSessionPane(ctx), "session pane");
}
