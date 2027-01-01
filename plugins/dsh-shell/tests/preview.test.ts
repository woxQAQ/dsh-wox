import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { permits, previewAccess } from "../app/src/preview.ts";

const origin = "http://127.0.0.1:3080";
const src = "http://localhost:5173/";
function fixture() {
  const owner = Object.assign(new EventEmitter(), {
    mainFrame: { url: origin },
    getURL: () => origin,
  });
  const sender = { sender: owner, senderFrame: owner.mainFrame };
  let request:
    | ((
        details: { url: string; resourceType: string },
        callback: (result: { cancel: boolean }) => void,
      ) => void)
    | undefined;
  let checks: (() => boolean) | undefined;
  let clean = 0;
  const session = Object.assign(new EventEmitter(), {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler(fn: typeof checks) {
      checks = fn;
    },
    webRequest: {
      onBeforeRequest(fn: typeof request) {
        request = fn;
      },
    },
    async clearStorageData() {
      clean++;
    },
    async clearCache() {
      clean++;
    },
  });
  const reserve = previewAccess(owner as never, origin, () => session as never);
  function attach(params: object, prefs: Record<string, unknown> = {}) {
    let prevented = false;
    owner.emit(
      "will-attach-webview",
      {
        preventDefault() {
          prevented = true;
        },
      },
      prefs,
      params,
    );
    return !prevented;
  }
  return {
    owner,
    session,
    reserve,
    sender,
    attach,
    get clean() {
      return clean;
    },
    get checks() {
      return checks;
    },
    get request() {
      return request;
    },
  };
}

test("only the shell main frame can reserve an ephemeral guest for the approved URL", () => {
  const { owner, reserve, sender, attach } = fixture();
  for (const url of [
    origin,
    "http://127.1:3080/test",
    "file:///etc/hosts",
    "javascript:x",
    "https://a:b@host.org",
    "data:text/html,foo",
    "ws://localhost:5173",
    null,
  ])
    expect(reserve(sender as never, url)).toBeNull();
  expect(reserve({ ...sender, senderFrame: { url: origin } } as never, src)).toBeNull();
  expect(reserve({ ...sender, sender: {} } as never, src)).toBeNull();
  const partition = reserve(sender as never, src);
  expect(partition).toStartWith("wb-");
  expect(attach({ partition, src: "https://example.com/" })).toBe(false);
  expect(attach({ partition: "persist:shared", src })).toBe(false);
  for (const key of [
    "allowpopups",
    "preload",
    "nodeintegration",
    "webpreferences",
    "disablewebsecurity",
  ])
    expect(attach({ partition, src, [key]: "on" })).toBe(false);
  const prefs = { preload: "x", nodeIntegration: true };
  expect(attach({ partition, src }, prefs)).toBe(true);
  expect(prefs).not.toHaveProperty("preload");
  expect(prefs).toMatchObject({
    nodeIntegration: false,
    contextIsolation: true,
    webviewTag: false,
    sandbox: true,
    webSecurity: true,
    devTools: true,
  });
  expect(attach({ partition, src })).toBe(false);
  const next = reserve(sender as never, src);
  expect(next).not.toBe(partition);
  owner.emit("did-navigate");
  expect(attach({ partition: next, src })).toBe(false);
});

test("guest denies shell requests, redirects, popups, permissions and downloads then clears storage", () => {
  const f = fixture();
  expect(f.attach({ partition: f.reserve(f.sender as never, src), src })).toBe(true);
  let popup: (() => unknown) | undefined;
  const guest = Object.assign(new EventEmitter(), {
    session: f.session,
    setWindowOpenHandler(fn: typeof popup) {
      popup = fn;
    },
  });
  f.owner.emit("did-attach-webview", {}, guest);
  expect(popup?.()).toEqual({ action: "deny" });
  expect(f.checks?.()).toBe(false);
  let prevented = 0;
  const event = {
    preventDefault() {
      prevented++;
    },
  };
  guest.emit("will-redirect", event, origin);
  guest.emit("will-navigate", event, "file:///tmp/x");
  guest.emit("will-attach-webview", event);
  f.session.emit("will-download", event);
  expect(prevented).toBe(4);
  const denied: string[] = [];
  for (const url of [origin, src, "ws://127.0.0.1:3080/stream", "ws://localhost:5173/hmr"])
    f.request?.({ url, resourceType: "other" }, ({ cancel }) => {
      if (cancel) denied.push(url);
    });
  expect(denied).toEqual([origin, "ws://127.0.0.1:3080/stream"]);
  expect(permits("wss://dsh.example/socket", "https://dsh.example", false)).toBe(false);
  guest.emit("destroyed");
  expect(f.clean).toBe(2);
});
