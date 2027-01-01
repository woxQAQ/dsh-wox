/**
 * Sandboxed preload script for the Electron viewer.
 *
 * The main process authenticates the requesting DSH frame before reserving a guest.
 * Recovery pages receive only a retry callback. Guests have no preload.
 */

import { contextBridge, ipcRenderer } from "electron";
import { RETRY_IPC_CHANNEL, PREVIEW_IPC_CHANNEL } from "./contract.ts";

if (globalThis.location?.protocol === "data:") {
  contextBridge.exposeInMainWorld("__dshShellStatus", {
    retry: () => ipcRenderer.send(RETRY_IPC_CHANNEL),
  });
} else if (
  globalThis.top === globalThis.window &&
  /^https?:$/.test(globalThis.location?.protocol)
) {
  contextBridge.exposeInMainWorld("__dshShellPreview", {
    reserve: (url: string) => ipcRenderer.invoke(PREVIEW_IPC_CHANNEL, url),
  });
}
