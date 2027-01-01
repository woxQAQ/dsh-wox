import { useEffect, useRef, useState } from "react";
import {
  setupPreferences,
  validScript,
  variables,
  type SetupPreview,
  type SetupResult,
} from "../setup.ts";
import type { TreeWorkspace } from "./catalog.ts";

export const setupEn = {
  setup: "Set up workspace",
  setupScript: "Shell script relative to this checkout",
  setupEnv: "Environment for this run · KEY=value per line",
  setupRemember: "Remember script path and variable names on this device",
  setupNote: "Values are literal and discarded when closed. Avoid secrets in scripts and output.",
  setupPreview: "Review script",
  setupRun: "Run once",
  setupClose: "Close",
  setupEdit: "Edit",
  setupBusy: "Running…",
  setupCancel: "Stop",
  setupReading: "Reading…",
  setupTrust:
    "I trust this checkout and the code it calls. Run this script on the host with my permissions for up to two minutes.",
  setupExit: "Exit code",
  setupSignal: "Process terminated",
  setupTimeout: "Stopped after two minutes.",
  setupTruncated: "Output truncated.",
  setupStorage: "Could not save preferences. Uncheck Remember to continue.",
  setupNetwork: "Request failed. Check the host before retrying.",
  "setup.invalid":
    "Enter a relative .sh path and up to 32 unique environment names. Shell control variables are reserved.",
  "setup.forbidden": "Use an owner connection on the same origin.",
  "setup.unsupported": "This action requires a POSIX host.",
  "setup.expired": "Review again. The script or settings changed, or confirmation expired.",
  "setup.stale": "The checkout changed. Refresh worktrees.",
  "setup.locked": "Another operation is running for this repository.",
  "setup.interrupted": "Stop requested. Verify the checkout before retrying.",
  "setup.launch": "Could not start the shell. Check that it is installed.",
  "setup.unreadable": "Choose a regular UTF-8 sh or bash script up to 32 KiB, without symlinks.",
};
export const setupZh: typeof setupEn = {
  setup: "初始化工作区",
  setupScript: "脚本路径（相对于工作树根目录）",
  setupEnv: "本次环境变量，每行 KEY=value",
  setupRemember: "在本机记住脚本路径和变量名",
  setupNote: "变量值按原样传入，关闭后丢弃。请避免在脚本和输出中包含密钥。",
  setupPreview: "预览脚本",
  setupRun: "运行一次",
  setupClose: "关闭",
  setupEdit: "编辑",
  setupBusy: "正在运行…",
  setupCancel: "停止",
  setupReading: "正在读取…",
  setupTrust: "我信任此工作树及其调用的代码，确认以我的权限在宿主上执行，最长两分钟。",
  setupExit: "退出码",
  setupSignal: "进程已终止",
  setupTimeout: "运行超过两分钟，已停止。",
  setupTruncated: "输出已截断。",
  setupStorage: "无法保存设置。取消勾选记住后可继续。",
  setupNetwork: "请求失败，请先核对宿主状态再重试。",
  "setup.invalid": "请输入相对 .sh 路径和最多 32 个不重复的环境变量，不能覆盖 Shell 控制变量。",
  "setup.forbidden": "请使用同源的所有者连接。",
  "setup.unsupported": "此操作需要 POSIX 宿主。",
  "setup.expired": "脚本、配置已变化或确认已过期，请重新预览。",
  "setup.stale": "工作树已变化，请刷新列表。",
  "setup.locked": "该仓库有其他操作正在进行。",
  "setup.interrupted": "已请求停止，请先检查工作树再重试。",
  "setup.launch": "无法启动 Shell，请确认宿主已安装。",
  "setup.unreadable": "请选择不超过 32 KiB 的 UTF-8 sh 或 bash 脚本，不支持符号链接。",
};
type Props = { row: TreeWorkspace; t: (key: keyof typeof setupEn) => string; onFinish: () => void };
const css = `
.wb-projects .wb-setup-open{font-size:12px;padding-inline-start:22px;height:26px}
.wb-projects .wb-setup{padding:0;width:min(560px,92vw);max-height:88vh;overflow:auto;color:inherit;background:var(--dsw-alias-bg-base,Canvas);border:1px solid var(--dsw-alias-border-l3);border-radius:10px;margin:auto}
.wb-projects .wb-setup::backdrop{background:color-mix(in srgb,CanvasText 25%,transparent)}
.wb-projects .wb-setup .wb-tree-form{border:none;margin:0;padding:18px;gap:12px;grid-template-columns:minmax(0,1fr)}
.wb-setup .wb-tree-form strong{font-size:15px}
.wb-setup .wb-tree-form textarea,.wb-setup pre{box-sizing:border-box;display:block;width:100%;min-width:0;padding:8px;border:1px solid var(--dsw-alias-border-l1);border-radius:5px;background:var(--dsw-alias-bg-base,Canvas);color:inherit;font:12px/1.5 monospace;resize:vertical;overflow:auto;max-height:35vh;white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
.wb-setup .wb-tree-form label.wb-setup-check{display:flex;gap:7px;align-items:flex-start}
.wb-setup .wb-setup-check input{width:auto;flex:none;margin:2px 0}
.wb-setup footer{justify-content:flex-end}
`;
function initial(key: string) {
  try {
    const data = JSON.parse(window.localStorage.getItem(key) ?? "null");
    if (
      validScript(data?.script) &&
      Array.isArray(data.names) &&
      data.names.every((name: unknown) => typeof name === "string" && /^\w+$/.test(name))
    ) {
      const env = data.names.map((name: string) => `${name}=`).join("\n");
      if (variables(env)) return { script: data.script as string, env, remember: true };
    }
  } catch {
    /* Allow one-off runs in private windows. */
  }
  return { script: "", env: "", remember: false };
}
export function Setup({ row, t, onFinish }: Props) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <style>{css}</style>
      <button
        type="button"
        className="wb-setup-open"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        ⚙ {t("setup")}
      </button>
      {open && (
        <SetupDialog
          key={JSON.stringify([row.id, row.path, row.branch])}
          row={row}
          onFinish={onFinish}
          t={t}
          close={() => setOpen(false)}
        />
      )}
    </>
  );
}
function SetupDialog({ row, t, close, onFinish }: Props & { close: () => void }) {
  const storageKey =
    "dsh-workbench:setup:v1:" + JSON.stringify([row.id, row.root, row.path, row.branch]);
  const [saved] = useState(() => initial(storageKey));
  const persisted = useRef(saved.remember);
  const [script, setScript] = useState(saved.script);
  const [env, setEnv] = useState(saved.env);
  const [remember, setRemember] = useState(saved.remember);
  const [preview, setPreview] = useState<SetupPreview>();
  const [result, setResult] = useState<SetupResult>();
  const [trusted, setTrusted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef<AbortController | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => {
      request.current?.abort();
      el.close();
    };
  }, []);
  const submit = async () => {
    if (request.current || result || (preview && !trusted)) return;
    const prefs = setupPreferences(script, env);
    if (!prefs) {
      setError(t("setup.invalid"));
      return;
    }
    if (!preview) {
      try {
        if (remember) window.localStorage.setItem(storageKey, JSON.stringify(prefs));
        else if (persisted.current) window.localStorage.removeItem(storageKey);
        persisted.current = remember;
      } catch {
        setError(t("setupStorage"));
        return;
      }
    }
    const controller = (request.current = new AbortController());
    setBusy(true);
    setError("");
    try {
      const response = await fetch("api/workbench.setup", {
        method: "POST",
        headers: { "content-type": "application/json", "x-workbench-setup": "1" },
        signal: controller.signal,
        body: JSON.stringify({
          workspaceId: row.id,
          path: row.path,
          root: row.root,
          branch: row.branch,
          script,
          env,
          ...(preview
            ? { action: "run", token: preview.token, confirm: true }
            : { action: "preview" }),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(
          typeof data.error === "string" && Object.hasOwn(setupEn, `setup.${data.error}`)
            ? t(`setup.${data.error}` as keyof typeof setupEn)
            : t("setupNetwork"),
        );
        setPreview(undefined);
        return;
      }
      if (preview) {
        setResult(data as SetupResult);
        setPreview(undefined);
      } else setPreview(data as SetupPreview);
    } catch {
      setError(t(controller.signal.aborted ? "setup.interrupted" : "setupNetwork"));
      setPreview(undefined);
    } finally {
      setBusy(false);
      setTrusted(false);
      request.current = null;
      if (preview) onFinish();
    }
  };
  return (
    <dialog
      ref={dialog}
      className="wb-setup"
      aria-label={t("setup")}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <form
        className="wb-tree-form"
        autoComplete="off"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <strong>{t("setup")}</strong>
        <div dir="ltr">
          {row.path}
          {row.branch && ` · ${row.branch}`}
        </div>
        {!result && !preview && (
          <>
            <label>
              {t("setupScript")}
              <input
                placeholder="scripts/setup.sh"
                dir="ltr"
                autoComplete="off"
                disabled={busy}
                required
                maxLength={512}
                spellCheck={false}
                value={script}
                onChange={(e) => setScript(e.currentTarget.value)}
              />
            </label>
            <label>
              {t("setupEnv")}
              <textarea
                dir="ltr"
                placeholder="NODE_ENV=development"
                rows={4}
                maxLength={8192}
                disabled={busy}
                autoComplete="off"
                spellCheck={false}
                value={env}
                onChange={(e) => setEnv(e.currentTarget.value)}
              />
            </label>
            <label className="wb-setup-check">
              <input
                type="checkbox"
                disabled={busy}
                checked={remember}
                onChange={(e) => {
                  const checked = e.currentTarget.checked;
                  if (!checked && persisted.current) {
                    try {
                      window.localStorage.removeItem(storageKey);
                      persisted.current = false;
                    } catch {
                      setError(t("setupStorage"));
                      return;
                    }
                  }
                  setRemember(checked);
                  setError("");
                }}
              />
              {t("setupRemember")}
            </label>
            <small>{t("setupNote")}</small>
          </>
        )}
        {preview && (
          <>
            <div dir="ltr">
              {script} · {preview.shell}
              {env && ` · ${Object.keys(variables(env)!).join(", ")}`}
            </div>
            <pre tabIndex={0} dir="ltr">
              {preview.source}
            </pre>
            <label className="wb-setup-check">
              <input
                type="checkbox"
                checked={trusted}
                disabled={busy}
                onChange={(e) => setTrusted(e.currentTarget.checked)}
              />
              {t("setupTrust")}
            </label>
          </>
        )}
        {result && (
          <>
            <div role={result.exit === 0 && !result.timedOut ? "status" : "alert"}>
              {result.timedOut
                ? t("setupTimeout")
                : result.exit === null
                  ? t("setupSignal")
                  : `${t("setupExit")} ${result.exit}`}
            </div>
            {result.output && (
              <pre dir="ltr" tabIndex={0}>
                {result.output}
              </pre>
            )}
            {result.truncated && <small>{t("setupTruncated")}</small>}
          </>
        )}
        {error && <div role="alert">{error}</div>}
        <footer>
          {busy ? (
            <button type="button" onClick={() => request.current?.abort()}>
              {t("setupCancel")}
            </button>
          ) : (
            <button type="button" onClick={close}>
              {t("setupClose")}
            </button>
          )}
          {(preview || result) && !busy && (
            <button
              type="button"
              onClick={() => {
                setTrusted(false);
                setPreview(undefined);
                setResult(undefined);
              }}
            >
              {t("setupEdit")}
            </button>
          )}
          {!result && (
            <button type="submit" disabled={busy || (!!preview && !trusted)}>
              {busy
                ? t(preview ? "setupBusy" : "setupReading")
                : t(preview ? "setupRun" : "setupPreview")}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
