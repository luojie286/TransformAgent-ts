import { contextBridge, ipcRenderer } from "electron";

/**
 * Generic IPC bridge for our own renderer pages. Every window loads only
 * local files, so channels are not restricted further.
 */
contextBridge.exposeInMainWorld("bridge", {
  send(channel: string, payload?: unknown): void {
    ipcRenderer.send(channel, payload);
  },
  on(channel: string, listener: (payload: never) => void): void {
    ipcRenderer.on(channel, (_event, payload) => listener(payload as never));
  },
  invoke(channel: string, payload?: unknown): Promise<unknown> {
    return ipcRenderer.invoke(channel, payload);
  },
});
