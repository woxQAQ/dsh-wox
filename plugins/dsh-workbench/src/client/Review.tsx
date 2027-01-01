import { useSyncExternalStore, useEffect } from "react";
import type { Context } from "@deepseek-ai/cordis";
import type { MainPanelId } from "@deepseek-ai/dsh-client-ui-layout/client";
import type { WorkbenchResource, WorkspaceRef } from "../../../_shared/workbench.ts";
import type { TreeStatus } from "../status.ts";
import type { TreeWorkspace } from "./catalog.ts";
import type { WorkspaceTabs } from "./store.ts";
import { same } from "./directory.ts";

export const reviewEn = {
  review: "Review",
  filesChanged: "Changed files",
  cleanTree: "Working tree clean",
  fetchPr: "Check GitHub PR",
  noPr: "No pull request found",
  refreshReview: "Refresh changes",
  refreshPr: "Refresh pull request",
  gitFailed: "Could not read Git status",
  ahead: "Ahead",
  behind: "Behind",
  prFailure: "Could not check the pull request",
  noGh: "GitHub CLI is unavailable",
  noRemote: "No supported GitHub remote",
  noBranch: "Detached HEAD",
  openPr: "Open on GitHub",
  readGit: "Reading changes…",
  emptyReview: "Select a Git worktree",
  openFile: "Open file",
  prOpen: "Open",
  prClosed: "Closed",
  prMerged: "Merged",
};
export const reviewZh: typeof reviewEn = {
  review: "审查",
  filesChanged: "变更文件",
  cleanTree: "工作树干净",
  fetchPr: "查询 GitHub PR",
  noPr: "未找到关联 PR",
  refreshReview: "刷新变更",
  refreshPr: "刷新 PR",
  gitFailed: "读取 Git 状态失败",
  ahead: "领先",
  behind: "落后",
  prFailure: "无法查询 PR",
  noGh: "GitHub CLI 不可用",
  noRemote: "没有支持的 GitHub 远端",
  noBranch: "当前处于分离头指针状态",
  openPr: "在 GitHub 打开",
  readGit: "正在读取变更…",
  emptyReview: "请选择 Git 工作树",
  openFile: "打开文件",
  prOpen: "开放",
  prClosed: "已关闭",
  prMerged: "已合并",
};
type Translate = (key: keyof typeof reviewEn) => string;
const panel = "workbench.review" as MainPanelId;
const key = (w: WorkspaceRef) => JSON.stringify([w.id, w.path]);
type Snapshot = { data?: TreeStatus; loading: boolean; failed: boolean; checked: boolean };

// The sidebar and every pane in the same checkout share a single request and PR snapshot.
export function statusSource({ id, path }: WorkspaceRef) {
  let state: Snapshot = { loading: false, failed: false, checked: false };
  const listeners = new Set<() => void>();
  let pending: AbortController | undefined;
  function publish(next: Snapshot) {
    state = next;
    for (const notify of listeners) notify();
  }
  async function refresh(pr = false) {
    if (pending && !pr) return;
    pending?.abort();
    const request = (pending = new AbortController());
    publish({ ...state, loading: true, failed: false });
    try {
      const response = await fetch("api/workbench.status", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: id, path, pr }),
        signal: request.signal,
      });
      if (!response.ok) throw Error();
      const data = (await response.json()) as TreeStatus;
      if (request.signal.aborted) return;
      if (!Array.isArray(data.changes)) throw Error();
      const keep = !pr && state.checked && state.data?.branch === data.branch;
      if (keep && state.data?.pr) data.pr = state.data.pr;
      if (keep && state.data?.prError) data.prError = state.data.prError;
      publish({ data, loading: false, failed: false, checked: pr || keep });
    } catch {
      if (!request.signal.aborted) publish({ ...state, loading: false, failed: true });
    } finally {
      if (request === pending) pending = undefined;
    }
  }
  return {
    refresh,
    snapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get visible() {
      return listeners.size > 0;
    },
    dispose() {
      pending?.abort();
      pending = undefined;
      listeners.clear();
    },
  };
}

export function reviewFile(root: string, relative: string): WorkbenchResource | undefined {
  if (
    !relative ||
    relative.includes("\0") ||
    relative.includes("\\") ||
    /^[a-z]:/i.test(relative) ||
    relative.split("/").some((s) => !s || s === "." || s === "..")
  )
    return;
  const sep = root.includes("\\") ? "\\" : "/";
  const path = root.replace(/[\\/]$/, "") + sep + relative.replaceAll("/", sep);
  return {
    kind: "file",
    key: JSON.stringify([root, path]),
    title: relative.split("/").at(-1)!,
    params: { root, path, pinned: "1" },
  };
}
export function prLink(value: string) {
  try {
    const url = new URL(value);
    if (
      url.origin === "https://github.com" &&
      !url.username &&
      !url.password &&
      /^\/[^/]+\/[^/]+\/pull\/\d+\/?$/.test(url.pathname)
    )
      return url.href;
  } catch {
    return;
  }
}
function prLabel(data: TreeStatus, t: Translate) {
  const pr = data.pr;
  if (pr)
    return `#${pr.number} ${pr.state === "OPEN" ? t("prOpen") : pr.state === "MERGED" ? t("prMerged") : pr.state === "CLOSED" ? t("prClosed") : pr.state}`;
  switch (data.prError) {
    case "gh-unavailable":
      return t("noGh");
    case "unsupported-remote":
      return t("noRemote");
    case "no-branch":
      return t("noBranch");
    default:
      return t(data.prError ? "prFailure" : "noPr");
  }
}
function Stats({ data, t }: { data: TreeStatus; t: Translate }) {
  return (
    <>
      <span title={t("filesChanged")}>{data.files ? `◇ ${data.files}` : t("cleanTree")}</span>
      {data.files > 0 && (
        <>
          <span style={{ color: "var(--dsw-alias-state-success-primary,inherit)" }}>
            +{data.added}
          </span>
          <span style={{ color: "var(--dsw-alias-state-error-primary,inherit)" }}>
            −{data.deleted}
          </span>
        </>
      )}
      {data.ahead !== undefined && <span title={t("ahead")}>↑{data.ahead}</span>}
      {data.behind !== undefined && <span title={t("behind")}>↓{data.behind}</span>}
    </>
  );
}
const css = `
.wb-review{display:block;flex:1;min-width:0;min-height:0;overflow:auto;padding:14px 18px;box-sizing:border-box;height:100%;font-size:13px;color:var(--dsw-alias-label-primary,CanvasText);background:var(--dsw-alias-bg-base,Canvas);overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.wb-review header,.wb-review .wb-stats{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.wb-review header{margin:4px 0 8px}.wb-review header strong{margin-inline-end:auto}
.wb-review button,.wb-review .wb-change{color:inherit;font:inherit;background:none;border:0;padding:5px 7px;border-radius:5px;text-align:start}
.wb-review button{cursor:pointer}.wb-review button:disabled{opacity:.55;cursor:default}.wb-review button:enabled:hover{background:color-mix(in srgb,currentColor 7%,transparent)}
.wb-review .wb-change{display:grid;width:100%;grid-template-columns:3ch 1fr auto;gap:10px;align-items:baseline;box-sizing:border-box}
.wb-review code,.wb-review p{white-space:pre-wrap}.wb-review section{margin-top:14px;padding-block:10px;border-block-start:1px solid var(--dsw-alias-border-l3)}
.wb-review [role=alert]{color:var(--dsw-alias-state-error-primary,inherit)}
`;

export function setupReview(ctx: Context, wb: WorkspaceTabs, t: Translate) {
  const cache = new Map<string, ReturnType<typeof statusSource>>();
  function useStatus(w: WorkspaceRef, branch?: string) {
    const id = key(w);
    let entry = cache.get(id);
    if (!entry) {
      entry = statusSource(w);
      cache.set(id, entry);
    }
    const source = entry;
    const state = useSyncExternalStore(source.subscribe, source.snapshot);
    useEffect(() => {
      void source.refresh();
    }, [source, branch]);
    return { ...state, refresh: source.refresh };
  }
  function Row({ row, choose }: { row: TreeWorkspace; choose: (w: TreeWorkspace) => void }) {
    const { data, failed, checked } = useStatus(row, row.branch);
    const label = `${t("review")} · ${row.branch || row.path}`;
    return (
      <button
        type="button"
        style={{
          gap: 5,
          height: "auto",
          minHeight: 23,
          padding: "2px 5px 3px 22px",
          fontSize: 11,
          flexWrap: "wrap",
          fontVariantNumeric: "tabular-nums",
        }}
        title={label}
        aria-label={label}
        onClick={() => open(row, choose)}
      >
        {failed ? (
          t("gitFailed")
        ) : data ? (
          <>
            <Stats data={data} t={t} />
            {checked && <span>{prLabel(data, t)}</span>}
          </>
        ) : (
          t("readGit")
        )}
      </button>
    );
  }
  function Review({ workspace }: { workspace: WorkspaceRef }) {
    const { data, loading, failed, checked, refresh } = useStatus(workspace);
    const pr = data?.pr;
    const url = pr && prLink(pr.url);
    return (
      <article className="wb-review" aria-busy={loading}>
        <style>{css}</style>
        <header>
          <strong>⑂ {data?.branch || workspace.path}</strong>
          <button disabled={loading} onClick={() => void refresh()}>
            ↻ {t("refreshReview")}
          </button>
        </header>
        {data?.branch && <div dir="auto">{workspace.path}</div>}
        {failed && <p role="alert">{t("gitFailed")}</p>}
        {!data && loading && <p role="status">{t("readGit")}</p>}
        {data && (
          <>
            <section>
              <header>
                <strong>{checked ? prLabel(data, t) : "GitHub"}</strong>
                <button disabled={loading} onClick={() => void refresh(true)}>
                  {t(checked ? "refreshPr" : "fetchPr")}
                </button>
              </header>
              {pr && (
                <>
                  <strong>{pr.title}</strong>{" "}
                  {url && (
                    <button onClick={() => window.open(url, "_blank", "noopener,noreferrer")}>
                      {t("openPr")} ↗
                    </button>
                  )}
                  {pr.body && <p>{pr.body}</p>}
                </>
              )}
            </section>
            <section>
              <header>
                <strong>{t("filesChanged")}</strong>
                <div className="wb-stats">
                  <Stats data={data} t={t} />
                </div>
              </header>
              {data.changes.map((change) => {
                const file = reviewFile(workspace.path, change.path);
                const contents = (
                  <>
                    <code>{change.status}</code>
                    <span dir="auto">{change.path}</span>
                    <span>
                      +{change.added} −{change.deleted}
                    </span>
                  </>
                );
                return file &&
                  wb.rendererFor(file) &&
                  !["D ", " D", "DD"].includes(change.status) ? (
                  <button
                    key={change.path}
                    className="wb-change"
                    title={t("openFile")}
                    onClick={() => {
                      if (same(wb.getWorkspace(), workspace)) wb.open(file);
                    }}
                  >
                    {contents}
                  </button>
                ) : (
                  <div key={change.path} className="wb-change">
                    {contents}
                  </div>
                );
              })}
            </section>
          </>
        )}
      </article>
    );
  }
  function renderPane(tab: WorkbenchResource) {
    const w = wb.getWorkspace();
    return w && tab.key === key(w) ? (
      <Review key={tab.key} workspace={w} />
    ) : (
      <p>{t("emptyReview")}</p>
    );
  }
  function Main() {
    const tab = useSyncExternalStore(wb.subscribe, wb.getActive);
    return tab?.kind === "review" ? renderPane(tab) : null;
  }
  let stop: (() => void) | undefined;
  function open(row: TreeWorkspace, choose: (w: TreeWorkspace) => void) {
    stop?.();
    const origin = wb.getWorkspace();
    function show() {
      if (!same(wb.getWorkspace(), row)) return;
      const resource: WorkbenchResource = {
        kind: "review",
        key: key(row),
        title: t("review"),
        params: {},
      };
      const pane = wb
        .getSideIds()
        .find((id) =>
          wb.getSideTabs(id).some((r) => r.kind === "review" && r.key === resource.key),
        );
      if (pane) wb.openSide(resource, pane);
      else wb.open(resource);
    }
    if (same(origin, row)) return show();
    const unsubscribe = wb.subscribe(() => {
      const w = wb.getWorkspace();
      if (w === origin || (origin && same(w, origin))) return;
      if (!w || !same(w, row)) return cancel();
      // Wait until follow() has applied its restored selection before opening the review.
      unsubscribe();
      queueMicrotask(() => {
        if (stop !== cancel) return;
        cancel();
        show();
      });
    });
    const timer = setTimeout(cancel, 5000);
    function cancel() {
      unsubscribe();
      clearTimeout(timer);
      stop = undefined;
    }
    stop = cancel;
    choose(row);
  }
  ctx.effect(
    () => ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: panel }, Main)),
    "worktree review panel",
  );
  ctx.effect(
    () =>
      wb.registerProvider({
        kind: "review",
        activate() {
          ctx.layout.selectPanel(panel);
        },
        renderPane,
      }),
    "worktree review tabs",
  );
  ctx.effect(() => {
    function sync() {
      for (const [id, source] of cache) {
        if (source.visible) void source.refresh();
        else {
          source.dispose();
          cache.delete(id);
        }
      }
    }
    globalThis.window?.addEventListener?.("focus", sync);
    return () => {
      stop?.();
      globalThis.window?.removeEventListener?.("focus", sync);
      for (const source of cache.values()) source.dispose();
      cache.clear();
    };
  }, "worktree status");
  return {
    row: (row: TreeWorkspace, choose: (w: TreeWorkspace) => void) => (
      <Row key={key(row)} row={row} choose={choose} />
    ),
    refresh() {
      for (const source of cache.values()) if (source.visible) void source.refresh();
    },
    open,
  };
}
