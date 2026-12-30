/**
 * Sandboxed preload script for the Electron viewer.
 *
 * Exposes no IPC surface to the loaded DSH web origin; only internal `data:`
 * error/recovery views receive a single `retry()` callback.
 */

import { contextBridge, ipcRenderer } from "electron";
import { RETRY_IPC_CHANNEL } from "./contract.ts";

if (globalThis.location?.protocol === "data:") {
  contextBridge.exposeInMainWorld("__dshShellStatus", {
    retry: () => ipcRenderer.send(RETRY_IPC_CHANNEL),
  });
}
