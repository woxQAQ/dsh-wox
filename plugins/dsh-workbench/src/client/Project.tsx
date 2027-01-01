import { useState, useEffect, useRef, type ReactNode } from "react";
import type { TreeWorkspace } from "./catalog.ts";
import { same } from "./directory.ts";

export const projectEn = {
  addTree: "New worktree",
  branch: "New branch",
  base: "Start from",
  create: "Create",
  cancel: "Cancel",
  archive: "Archive in this sidebar",
  archived: "Archived",
  restore: "Restore",
  remove: "Remove checkout",
  confirm: "Type the branch name to delete the checkout. The branch will remain.",
  busy: "Working…",
  newPath: "Creates a linked checkout beside the primary worktree.",
  protectedTree: "Only unused, unregistered worktrees created here can be removed.",
  failedTree: "Could not complete Git operation",
  refreshTree: "Worktree created. Refresh to see it.",
};
export const projectZh: typeof projectEn = {
  addTree: "新建工作树",
  branch: "新分支",
  base: "基础分支",
  create: "创建",
  cancel: "取消",
  archive: "在此侧栏归档",
  archived: "已归档",
  restore: "恢复",
  remove: "移除工作树",
  confirm: "输入完整分支名以删除工作树目录。Git 分支会保留。",
  busy: "处理中…",
  newPath: "新工作树将创建在主工作树的同级目录。",
  protectedTree: "仅可清理在这里创建、未登记且未使用的工作树。",
  failedTree: "Git 操作失败",
  refreshTree: "工作树已创建，请刷新列表查看。",
};
const css = `
.wb-projects .wb-heading{display:flex;align-items:center;gap:2px;margin-top:6px}
.wb-projects .wb-heading .wb-project{margin:0}
.wb-projects .wb-heading>button:first-child,.wb-projects .wb-tree-line>button:first-child{min-width:0}
.wb-projects button.wb-mini{flex:none;width:26px;justify-content:center;opacity:.8}
.wb-tree-line{display:flex;align-items:center;gap:2px}
.wb-projects .wb-tree-form{display:grid;gap:8px;padding:9px;margin:4px 0 8px;border:1px solid var(--dsw-alias-border-l3);border-radius:8px;overflow-wrap:anywhere;font-size:12px}
.wb-tree-form label{display:grid;gap:4px;min-width:0}
.wb-tree-form input,.wb-tree-form select{width:100%;box-sizing:border-box;min-width:0;font:inherit;border:1px solid var(--dsw-alias-border-l1);color:inherit;background:var(--dsw-alias-bg-base,Canvas);border-radius:5px;padding:5px}
.wb-tree-form footer{display:flex;gap:4px;flex-wrap:wrap}
.wb-tree-form footer button{width:auto;height:27px}
.wb-tree-form footer button[type=submit]{background:var(--dsw-alias-state-business-primary,Highlight);color:white}
.wb-tree-form footer button.wb-danger{background:var(--dsw-alias-state-error-primary,Firebrick)}
.wb-projects button:disabled{opacity:.45;cursor:default}
.wb-projects [role=alert]{color:var(--dsw-alias-state-error-primary,Firebrick);overflow-wrap:anywhere}
.wb-projects .wb-archived{opacity:.8;font-size:12px;margin-inline-start:7px}
.wb-projects .wb-archived summary{padding:6px;cursor:pointer}
.wb-tree-form small{white-space:normal;font-size:12px;margin:0}
`;
export const archiveKey = (w: TreeWorkspace) => JSON.stringify([w.root, w.path]);
export function removable(w: TreeWorkspace) {
  return !!w.managed && !w.main && !!w.branch && !w.registrationId && !w.sessionIds.length;
}
export function archives(storage?: Pick<Storage, "getItem" | "setItem">) {
  const key = "dsh-workbench:archived:v1";
  const read = () => {
    try {
      const data = JSON.parse(storage?.getItem(key) ?? "[]");
      return new Set<string>(Array.isArray(data) ? data.filter((x) => typeof x === "string") : []);
    } catch {
      return new Set<string>();
    }
  };
  let values = read();
  return {
    has: (w: TreeWorkspace) => values.has(archiveKey(w)),
    set(w: TreeWorkspace, flag: boolean) {
      if (w.main || !w.git) return;
      const id = archiveKey(w);
      if (flag) values.add(id);
      else values.delete(id);
      try {
        storage?.setItem(key, JSON.stringify([...values]));
      } catch {
        /* Private windows keep the in-memory selection. */
      }
    },
  };
}
async function action(row: TreeWorkspace, fields: Record<string, string>, signal?: AbortSignal) {
  const response = await fetch("api/workbench.worktrees.action", {
    method: "POST",
    headers: { "content-type": "application/json" },
    signal: signal ?? null,
    body: JSON.stringify({ workspaceId: row.id, root: row.root, ...fields }),
  });
  const result = (await response.json()) as { error?: string; path?: string; branches?: string[] };
  if (!response.ok) throw Error(result.error || `HTTP ${response.status}`);
  return result;
}
type Props = {
  rows: TreeWorkspace[];
  selected: TreeWorkspace | undefined;
  t: (key: keyof typeof projectEn) => string;
  archive: ReturnType<typeof archives>;
  choose: (w: TreeWorkspace) => void;
  refresh: () => Promise<void>;
  render: (w: TreeWorkspace) => ReactNode;
  review?: (row: TreeWorkspace) => ReactNode;
  setup?: (row: TreeWorkspace) => ReactNode;
};
export function Project({
  rows,
  selected,
  t,
  archive,
  choose,
  refresh,
  render,
  review,
  setup,
}: Props) {
  const project = rows[0]!;
  const [closed, collapse] = useState(false);
  const [form, setForm] = useState<"create" | TreeWorkspace | null>(null);
  const [bases, setBases] = useState<string[]>([]);
  const [base, setBase] = useState("HEAD");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [value, setValue] = useState("");
  const [, redraw] = useState(0);
  const pending = useRef<{ path: string; origin: string | undefined } | null>(null);
  const origin = selected && archiveKey(selected);
  const [created, showCreated] = useState("");
  const hidden = (row: TreeWorkspace) => archive.has(row) && !same(selected, row);
  const archived = rows.filter(hidden);
  function edit(next: typeof form) {
    setValue("");
    setError("");
    setBases([]);
    setBase("HEAD");
    setForm(next);
    collapse(false);
  }
  function mark(row: TreeWorkspace, flag: boolean) {
    archive.set(row, flag);
    redraw((n) => n + 1);
    edit(null);
  }
  useEffect(() => {
    if (!created || !pending.current) return;
    const row = rows.find((r) => r.path === created);
    if (!row) return;
    const select = pending.current.origin === origin;
    pending.current = null;
    showCreated("");
    if (select) choose(row);
  }, [created, rows, origin, choose]);
  useEffect(() => {
    if (form !== "create") return;
    const request = new AbortController();
    void action(project, { action: "branches" }, request.signal).then(
      (result) => {
        if (!request.signal.aborted) setBases(result.branches ?? []);
      },
      (e) => {
        if (!request.signal.aborted) setError(String(e));
      },
    );
    return () => request.abort();
  }, [form, project.id, project.root]);
  const target =
    form && form !== "create"
      ? rows.find(
          (r) => r.path === form.path && r.branch === form.branch && hidden(r) && removable(r),
        )
      : undefined;
  const create = form === "create";
  const submit = async () => {
    if (busy || (create ? !bases.includes(base) : !target || value !== target.branch)) return;
    setBusy(true);
    setError("");
    try {
      if (create) {
        const result = await action(project, { action: "create", branch: value, base });
        if (!result.path) throw Error(t("failedTree"));
        pending.current = { path: result.path, origin };
        showCreated(result.path);
      } else if (target) {
        await action(target, {
          action: "remove",
          path: target.path,
          branch: target.branch,
          confirm: value,
        });
        archive.set(target, false);
      }
      edit(null);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : t("failedTree"));
    } finally {
      setBusy(false);
    }
  };
  const menu = (row: TreeWorkspace) => (
    <div key={row.path} className="wb-checkout">
      <div className="wb-tree-line">
        <button
          title={row.path}
          aria-current={same(selected, row) || undefined}
          onClick={() => {
            if (!busy && archive.has(row)) mark(row, false);
            choose(row);
          }}
        >
          <span aria-hidden>⑂</span>
          <span>{row.branch || row.path.split(/[\\/]/).pop() || row.path}</span>
          <small>{row.sessionIds.length}</small>
        </button>
        {!row.main && row.git && (
          <button
            disabled={busy}
            className="wb-mini"
            title={t("archive")}
            aria-label={`${t("archive")} · ${row.branch || row.path}`}
            onClick={() => {
              mark(row, true);
              if (same(selected, row)) choose(project);
            }}
          >
            ↧
          </button>
        )}
      </div>
      {row.git && review?.(row)}
      {same(selected, row) && setup?.(row)}
      {same(selected, row) && render(row)}
    </div>
  );
  return (
    <section>
      <style>{css}</style>
      <div className="wb-heading">
        <button
          className="wb-project"
          title={project.root}
          aria-expanded={!closed}
          onClick={() => collapse(!closed)}
        >
          {closed ? "▸" : "▾"} <span>{project.projectTitle}</span>
        </button>
        {project.git && (
          <button
            className="wb-mini"
            disabled={busy}
            title={t("addTree")}
            aria-label={`${t("addTree")} · ${project.projectTitle}`}
            aria-expanded={create && !closed}
            onClick={() => (create && closed ? collapse(false) : edit(create ? null : "create"))}
          >
            ＋
          </button>
        )}
      </div>
      {!closed && (
        <>
          {created && (
            <p role="status">
              {t("refreshTree")} {created}
            </p>
          )}
          {(create || target) && (
            <form
              className="wb-tree-form"
              onSubmit={(e) => {
                e.preventDefault();
                void submit();
              }}
            >
              <strong>{t(create ? "addTree" : "remove")}</strong>
              {create ? (
                <>
                  <label>
                    {t("base")}
                    <select
                      disabled={busy || !bases.length}
                      value={base}
                      onChange={(e) => setBase(e.currentTarget.value)}
                      name="base"
                      required
                    >
                      {bases.map((b) => (
                        <option key={b}>{b}</option>
                      ))}
                    </select>
                  </label>
                  <small>{t("newPath")}</small>
                </>
              ) : (
                <>
                  <strong>{target?.branch}</strong>
                  <small>{target?.path}</small>
                </>
              )}
              <label>
                {t(create ? "branch" : "confirm")}
                <input
                  required
                  disabled={busy}
                  autoComplete="off"
                  spellCheck={false}
                  value={value}
                  placeholder={create ? "feature/name" : target?.branch}
                  onChange={(e) => setValue(e.currentTarget.value)}
                />
              </label>
              {error && <div role="alert">{error}</div>}
              <footer>
                <button
                  type="submit"
                  className={create ? "" : "wb-danger"}
                  disabled={
                    busy || (create ? !bases.length || !value.trim() : value !== target?.branch)
                  }
                >
                  {busy ? t("busy") : t(create ? "create" : "remove")}
                </button>
                <button type="button" disabled={busy} onClick={() => edit(null)}>
                  {t("cancel")}
                </button>
              </footer>
            </form>
          )}
          {rows.filter((row) => !hidden(row)).map(menu)}
          {!!archived.length && (
            <details className="wb-archived">
              <summary>
                {t("archived")} · {archived.length}
              </summary>
              {archived.map((row) => (
                <div key={row.path} className="wb-tree-line">
                  <button
                    disabled={busy}
                    title={`${t("restore")} · ${row.path}`}
                    onClick={() => mark(row, false)}
                  >
                    ↶ <span>{row.branch || row.path}</span>
                  </button>
                  <button
                    type="button"
                    className="wb-mini"
                    disabled={busy || !removable(row)}
                    title={t(removable(row) ? "remove" : "protectedTree")}
                    aria-label={`${t("remove")} · ${row.branch}`}
                    onClick={() => edit(row)}
                  >
                    ×
                  </button>
                </div>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  );
}
