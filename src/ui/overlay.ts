/**
 * Selection overlay window: shows the frozen screenshot of the target
 * display and reports the dragged selection in window-relative DIPs.
 * Mirrors SelectionOverlay from the Python reference (`ui.py`).
 */

import { BrowserWindow, type Display } from "electron";
import type { Rect, ScreenFrame } from "../core/geometry.js";
import { iconPath, preloadPath, rendererPage } from "./paths.js";

export interface OverlayHandlers {
  onSelected(rect: Rect): void;
  onCancelled(): void;
}

export class SelectionOverlay {
  private window: BrowserWindow | null = null;

  get visible(): boolean {
    return this.window !== null;
  }

  async open(frame: ScreenFrame, display: Display, handlers: OverlayHandlers): Promise<void> {
    const window = new BrowserWindow({
      title: "TransformAgent 框选",
      icon: iconPath,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      show: false,
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    this.window = window;
    window.setBounds(display.bounds);
    window.setAlwaysOnTop(true, "screen-saver");
    window.webContents.ipc.on("overlay:selected", (_event, rect: Rect) => {
      if (this.window !== window) return;
      this.close();
      handlers.onSelected(rect);
    });
    window.webContents.ipc.on("overlay:cancel", () => {
      if (this.window !== window) return;
      this.close();
      handlers.onCancelled();
    });
    window.on("closed", () => {
      if (this.window === window) this.window = null;
    });
    try {
      await window.loadFile(rendererPage("overlay"));
    } catch (error) {
      if (this.window !== window) return;
      this.close();
      throw error;
    }
    if (this.window !== window) return;
    window.webContents.send("overlay:init", {
      width: frame.width,
      height: frame.height,
      pixels: frame.pixels,
    });
    window.show();
    window.focus();
  }

  close(): void {
    const window = this.window;
    this.window = null;
    window?.destroy();
  }
}
