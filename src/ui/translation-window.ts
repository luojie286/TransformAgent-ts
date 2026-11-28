/**
 * The bilingual floating window near the selection. Mirrors
 * TranslationWindow from the Python reference (`ui.py`): same status
 * messages, same button visibility rules, same 牧濑红莉栖红 theme.
 */

import { BrowserWindow, type Display } from "electron";
import { floatingGeometry, type Rect, type Size } from "../core/geometry.js";
import { iconPath, preloadPath, rendererPage } from "./paths.js";

export interface TranslationWindowHandlers {
  onDismiss(): void;
  onRetry(): void;
  onConfigure(): void;
}

export interface StatusOptions {
  retry?: boolean;
  configure?: boolean;
}

export class TranslationWindow {
  private readonly window: BrowserWindow;
  private display: Display | null = null;
  private anchor: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private selectionSize: Size = { width: 0, height: 0 };

  constructor(handlers: TranslationWindowHandlers) {
    this.window = new BrowserWindow({
      title: "TransformAgent 翻译",
      icon: iconPath,
      frame: false,
      resizable: false,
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
    this.window.setAlwaysOnTop(true, "screen-saver");
    this.window.webContents.ipc.on("translation:close", () => handlers.onDismiss());
    this.window.webContents.ipc.on("translation:retry", () => handlers.onRetry());
    this.window.webContents.ipc.on("translation:settings", () => handlers.onConfigure());
    this.window.on("close", (event) => {
      event.preventDefault();
      handlers.onDismiss();
    });
    void this.window.loadFile(rendererPage("translation"));
  }

  get visible(): boolean {
    return this.window.isVisible();
  }

  open(display: Display, anchor: Rect, selectionSize: Size): void {
    this.display = display;
    this.anchor = anchor;
    this.selectionSize = selectionSize;
    this.window.webContents.send("translation:open");
    this.setStatus("正在识别…");
    this.fitToScreen();
    // WA_ShowWithoutActivating: show without stealing focus.
    this.window.showInactive();
    this.window.moveTop();
  }

  setOriginal(text: string): void {
    this.window.webContents.send("translation:original", text);
  }

  appendTranslation(fragment: string): void {
    this.window.webContents.send("translation:delta", fragment);
  }

  setStatus(text: string, options: StatusOptions = {}): void {
    this.window.webContents.send("translation:status", {
      text,
      retry: options.retry ?? false,
      configure: options.configure ?? false,
    });
    if (this.visible) this.fitToScreen();
  }

  hide(): void {
    this.window.hide();
  }

  close(): void {
    this.window.removeAllListeners("close");
    this.window.destroy();
  }

  private fitToScreen(): void {
    if (!this.display) return;
    // The side-by-side panes need room even for a one-line capture.
    const size: Size = {
      width: Math.max(this.selectionSize.width, 420),
      height: Math.max(this.selectionSize.height, 180),
    };
    const bounds = floatingGeometry(this.anchor, this.display.workArea, size);
    this.window.setBounds({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
    });
  }
}
