import { randomUUID } from "node:crypto";
import type { WebContents, Session } from "electron";

function parse(value: unknown) {
  if (typeof value !== "string" || value.length > 16384) return;
  try {
    return new URL(value);
  } catch {
    return;
  }
}

// WebSocket connections to the shell are forbidden for the same reason as fetch.
export function permits(value: unknown, origin: string, document = true) {
  const target = parse(value);
  if (!target || target.username || target.password) return false;
  if (!document && (target.protocol === "ws:" || target.protocol === "wss:"))
    target.protocol = target.protocol === "ws:" ? "http:" : "https:";
  if (target.protocol !== "http:" && target.protocol !== "https:") return false;
  return target.origin !== origin;
}

function lockSession(storage: Session, origin: string) {
  storage.setPermissionRequestHandler((_guest, _permission, reply) => reply(false));
  storage.setPermissionCheckHandler(() => false);
  storage.on("will-download", (event) => event.preventDefault());
  storage.webRequest.onBeforeRequest(({ url, resourceType }, reply) => {
    reply({
      cancel: !permits(url, origin, resourceType === "mainFrame" || resourceType === "subFrame"),
    });
  });
}

export function previewAccess(
  owner: WebContents,
  origin: string,
  partition: (key: string) => Session,
) {
  const pending = new Map<string, { url: string; expires: number }>();
  let attaching = new WeakSet<Session>();
  const reset = () => {
    pending.clear();
    attaching = new WeakSet<Session>();
  };
  owner.on("did-navigate", reset);
  owner.on("render-process-gone", reset);
  owner.on("destroyed", reset);
  owner.on("will-attach-webview", (event, prefs, params) => {
    const id = params.partition;
    const entry = typeof id === "string" ? pending.get(id) : undefined;
    if (
      typeof id !== "string" ||
      !entry ||
      entry.expires < Date.now() ||
      entry.url !== params.src ||
      parse(owner.getURL())?.origin !== origin ||
      params.webpreferences ||
      params.preload ||
      params.allowpopups ||
      params.nodeintegration ||
      params.disablewebsecurity ||
      params.blinkfeatures ||
      params.disableblinkfeatures ||
      (prefs.partition !== undefined && prefs.partition !== id)
    ) {
      event.preventDefault();
      return;
    }
    pending.delete(id);
    delete prefs.preload;
    Object.assign(prefs, {
      partition: id,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      contextIsolation: true,
      webviewTag: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      disableDialogs: true,
      plugins: false,
      devTools: true,
    });
    const storage = partition(id);
    lockSession(storage, origin);
    attaching.add(storage);
  });
  owner.on("did-attach-webview", (_event, guest) => {
    const storage = guest.session;
    if (!attaching.delete(storage)) {
      guest.close();
      return;
    }
    guest.setWindowOpenHandler(() => ({ action: "deny" }));
    guest.on("will-attach-webview", (event) => event.preventDefault());
    const check = (event: { preventDefault(): void }, url: string) => {
      if (!permits(url, origin)) event.preventDefault();
    };
    guest.on("will-navigate", check);
    guest.on("will-redirect", check);
    guest.on("destroyed", () => {
      void Promise.allSettled([storage.clearStorageData(), storage.clearCache()]);
    });
  });
  return (
    event: { sender: WebContents; senderFrame: WebContents["mainFrame"] | null },
    value: unknown,
  ) => {
    if (
      event.sender !== owner ||
      !event.senderFrame ||
      event.senderFrame !== owner.mainFrame ||
      parse(event.senderFrame.url)?.origin !== origin ||
      parse(owner.getURL())?.origin !== origin ||
      typeof value !== "string" ||
      !permits(value, origin)
    )
      return null;
    const now = Date.now();
    for (const [id, item] of pending) if (item.expires < now) pending.delete(id);
    if (pending.size >= 32) return null;
    const id = `wb-${randomUUID()}`;
    pending.set(id, { url: new URL(value).href, expires: now + 15000 });
    return id;
  };
}
