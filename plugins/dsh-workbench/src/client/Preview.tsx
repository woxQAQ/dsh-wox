import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Context } from "@deepseek-ai/cordis";
import type { MainPanelId } from "@deepseek-ai/dsh-client-ui-layout/client";
import type { WorkbenchResource } from "../../../_shared/workbench.ts";
import type { WorkspaceTabs } from "./store.ts";
import { same } from "./directory.ts";
import { pageFor } from "./browser.ts";

export const browserEn = {
  browser: "Browser",
  devtools: "Toggle page developer tools",
  guestError: "Page unavailable. Reload or open the URL externally.",
  loadingPage: "Loading page…",
  address: "Preview URL",
  go: "Go",
  reload: "Reload the submitted URL",
  external: "Open the submitted URL externally",
  invalid: "Enter an HTTP or HTTPS address without credentials, outside this DSH origin.",
  start: "Enter a site or local port address above.",
  hint: "Only addresses entered here are tracked. If the preview is blank, open the URL externally.",
};
export const browserZh: typeof browserEn = {
  browser: "浏览器",
  devtools: "切换网页开发者工具",
  guestError: "网页加载失败，请刷新或在外部打开。",
  loadingPage: "正在加载网页…",
  address: "预览网址",
  go: "访问",
  reload: "重新加载已提交的网址",
  external: "在外部打开已提交的网址",
  invalid: "请输入不含账号密码的 HTTP 或 HTTPS 网址，且不能与当前 DSH 同源。",
  start: "在上方输入网站或本地服务地址。",
  hint: "仅记录地址栏提交的网址。若预览空白，可点 ↗ 在外部打开。",
};
type Translate = (key: keyof typeof browserEn | "previous" | "next") => string;
const panel = "workbench.browser" as MainPanelId;
const css = `
.wb-web{display:flex;flex:1;flex-direction:column;min-width:0;min-height:0;width:100%;height:100%;overflow:auto;container-type:inline-size;font-size:13px;color:var(--dsw-alias-label-primary,CanvasText);background:var(--dsw-alias-bg-base,Canvas)}
.wb-web form{display:flex;align-items:center;gap:3px;padding:5px 8px;border-bottom:1px solid var(--dsw-alias-border-l3);flex:none}
.wb-web button{background:none;color:inherit;border:0;border-radius:5px;cursor:pointer;font:inherit;font-size:17px;width:27px;height:28px;padding:0;flex:none}
.wb-web button:disabled{opacity:.35;cursor:default}
.wb-web button:enabled:hover,.wb-web input{background:color-mix(in srgb,currentColor 6%,transparent)}
.wb-web input{min-width:0;flex:1;color:inherit;border:1px solid transparent;border-radius:6px;padding:5px 8px;font:inherit}
.wb-web :is(input,button):focus-visible{outline:2px solid var(--dsw-alias-state-business-primary,Highlight)}
.wb-web :is(iframe,.wb-native,.wb-native webview){width:100%;flex:1;min-height:60px;border:none}
.wb-web .wb-native,.wb-web .wb-native webview{display:flex}
.wb-web p{margin:0;padding:6px 12px;font-size:12px;line-height:1.45}
.wb-web p[role=alert]{color:var(--dsw-alias-state-error-primary,inherit)}
.wb-web .wb-start{margin:auto;font-size:14px;text-align:center}
.wb-web small{display:block;margin-top:6px;opacity:.8}
@container(max-width:340px){.wb-web form{flex-wrap:wrap;justify-content:space-between}.wb-web input{order:-1;flex-basis:100%}}
`;
interface Guest extends HTMLElement {
  getURL(): string;
  loadURL(url: string): Promise<void>;
  reload(): void;
  isDevToolsOpened(): boolean;
  openDevTools(): void;
  closeDevTools(): void;
}
type Desktop = { __dshShellPreview?: { reserve: (url: string) => Promise<string | null> } };
function Preview({ tab, t }: { tab: WorkbenchResource; t: Translate }) {
  const page = pageFor(tab);
  const desktop = (window as Window & Desktop).__dshShellPreview;
  const host = useRef<HTMLDivElement>(null);
  const guest = useRef<Guest | null>(null);
  const submitted = useRef(true);
  const request = useRef(0);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [draft, setDraft] = useState(page.draft ?? page.current ?? "");
  const [invalid, setInvalid] = useState(false);
  const [revision, reload] = useState(0);
  function refresh(force = false) {
    page.draft = undefined;
    setDraft(page.current ?? "");
    setInvalid(false);
    const current = guest.current;
    const revision = ++request.current;
    if (current && page.current) {
      submitted.current = true;
      setStatus("loading");
      try {
        if (force || current.getURL() === page.current) current.reload();
        else
          void current.loadURL(page.current).catch(() => {
            if (guest.current === current && revision === request.current) setStatus("error");
          });
      } catch {
        setStatus("error");
      }
      return;
    }
    reload((n) => n + 1);
  }
  const url = page.current;
  useEffect(() => {
    const target = page.current;
    const container = host.current;
    if (!desktop || !container || !target) return;
    let dead = false;
    let view: Guest | undefined;
    submitted.current = true;
    setStatus("loading");
    const timeout = setTimeout(() => {
      if (!dead && !guest.current) setStatus("error");
    }, 30000);
    async function attach() {
      const partition = await desktop!.reserve(target!);
      if (dead) return;
      if (!partition) throw Error("Reservation refused");
      const webview = document.createElement("webview") as Guest;
      view = webview;
      webview.setAttribute("aria-label", tab.title);
      webview.setAttribute("partition", partition);
      webview.setAttribute("src", target!);
      const update = () => {
        if (dead || guest.current !== webview) return;
        const live = webview.getURL();
        if (!page.observe(live, window.location.origin, submitted.current)) return;
        submitted.current = false;
        setDraft(page.draft ?? page.current ?? "");
      };
      webview.addEventListener("dom-ready", () => {
        if (dead) return;
        guest.current = webview;
        update();
      });
      webview.addEventListener("did-navigate", update);
      webview.addEventListener("did-navigate-in-page", update);
      webview.addEventListener("did-start-loading", () => {
        if (!dead) setStatus("loading");
      });
      webview.addEventListener("did-stop-loading", () => {
        if (!dead) setStatus((s) => (s === "error" ? s : "ready"));
      });
      webview.addEventListener("did-fail-load", (event) => {
        const failure = event as Event & { isMainFrame: boolean; errorCode: number };
        if (!dead && failure.isMainFrame && failure.errorCode !== -3) setStatus("error");
      });
      webview.addEventListener("render-process-gone", () => {
        if (!dead) {
          guest.current = null;
          setStatus("error");
        }
      });
      container!.append(webview);
    }
    void attach().catch(() => {
      if (!dead) setStatus("error");
    });
    return () => {
      dead = true;
      clearTimeout(timeout);
      guest.current = null;
      view?.remove();
    };
  }, [desktop, page, revision, tab.title]);
  return (
    <div className="wb-web">
      <style>{css}</style>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (page.visit(draft, window.location.origin)) refresh();
          else setInvalid(true);
        }}
      >
        <button
          type="button"
          aria-label={t("previous")}
          title={t("previous")}
          disabled={!page.back}
          onClick={() => {
            page.move(-1);
            refresh();
          }}
        >
          ‹
        </button>
        <button
          type="button"
          aria-label={t("next")}
          title={t("next")}
          disabled={!page.forward}
          onClick={() => {
            page.move(1);
            refresh();
          }}
        >
          ›
        </button>
        <button
          type="button"
          aria-label={t("reload")}
          title={t("reload")}
          disabled={!url}
          onClick={() => refresh(true)}
        >
          ↻
        </button>
        <input
          aria-label={t("address")}
          aria-invalid={invalid}
          placeholder="localhost:5173"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          autoCapitalize="none"
          value={draft}
          onChange={(e) => {
            page.draft = e.currentTarget.value;
            setDraft(e.currentTarget.value);
            setInvalid(false);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              page.draft = undefined;
              setDraft(url ?? "");
              setInvalid(false);
            }
          }}
        />
        <button type="submit" aria-label={t("go")} title={t("go")}>
          →
        </button>
        {desktop && (
          <button
            type="button"
            aria-label={t("devtools")}
            title={t("devtools")}
            disabled={!url || status !== "ready"}
            onClick={() => {
              const view = guest.current;
              if (!view) return;
              try {
                if (view.isDevToolsOpened()) view.closeDevTools();
                else view.openDevTools();
              } catch {
                setStatus("error");
              }
            }}
          >
            <svg
              aria-hidden="true"
              width="16"
              height="16"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
            >
              <path d="m5 4-4 4 4 4m6-8 4 4-4 4M9.5 2l-3 12" />
            </svg>
          </button>
        )}
        <button
          type="button"
          aria-label={t("external")}
          title={t("external")}
          disabled={!url || draft !== url}
          onClick={() => url && window.open(url, "_blank", "noopener,noreferrer")}
        >
          ↗
        </button>
      </form>
      {invalid && <p role="alert">{t("invalid")}</p>}
      {url && desktop ? (
        <>
          {status === "error" && <p role="alert">{t("guestError")}</p>}
          {status === "loading" && <p role="status">{t("loadingPage")}</p>}
          <div className="wb-native" ref={host} />
        </>
      ) : url ? (
        <>
          <iframe
            key={revision}
            title={tab.title}
            sandbox="allow-scripts allow-forms"
            referrerPolicy="no-referrer"
            src={url}
          />
          <p>{t("hint")}</p>
        </>
      ) : (
        <p className="wb-start">
          {t("start")}
          <small>localhost:5173</small>
        </p>
      )}
    </div>
  );
}
export function setupBrowser(ctx: Context, wb: WorkspaceTabs, t: Translate) {
  let serial = 0;
  function renderPane(tab: WorkbenchResource) {
    const w = wb.getWorkspace();
    return <Preview key={JSON.stringify([w?.id, w?.path, tab.key])} tab={tab} t={t} />;
  }
  function Main() {
    const tab = useSyncExternalStore(wb.subscribe, wb.getActive);
    return tab?.kind === "browser" ? renderPane(tab) : null;
  }
  const slot = ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: panel }, Main),
  );
  const provider = wb.registerProvider({
    kind: "browser",
    activate() {
      ctx.layout.selectPanel(panel);
    },
    renderPane,
  });
  const launcher = wb.registerLauncher({
    id: "browser",
    group: "tools",
    get title() {
      return t("browser");
    },
    create(w) {
      if (!same(wb.getWorkspace(), w)) return;
      let title: string;
      do {
        title = `${t("browser")} ${++serial}`;
      } while (wb.hasTabTitle(title));
      wb.open({ kind: "browser", key: `${Date.now()}-${serial}`, title, params: {} });
    },
  });
  return () => {
    launcher();
    provider();
    slot();
  };
}
