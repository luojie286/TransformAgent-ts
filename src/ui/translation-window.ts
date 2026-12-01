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
  onCopy(format: CopyFormat): void;
}

export type CopyFormat = "translation" | "bilingual";

export interface StatusOptions {
  retry?: boolean;
  configure?: boolean;
  copy?: "ready" | "busy";
}

export class TranslationWindow {
  private readonly window: BrowserWindow;
  private display: Display | null = null;
  private anchor: Rect = { x: 0, y: 0, width: 0, height: 0 };
  private preferredSize: Size = { width: 0, height: 0 };
  private rendererReady = false;
  private queued: Array<[channel: string, payload: unknown]> = [];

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
    this.window.webContents.ipc.on("translation:copy", (_event, format: unknown) => {
      if (format === "translation" || format === "bilingual") handlers.onCopy(format);
    });
    this.window.on("close", (event) => {
      event.preventDefault();
      handlers.onDismiss();
    });
    void this.window.loadFile(rendererPage("translation")).then(() => {
      this.rendererReady = true;
      for (const [channel, payload] of this.queued) {
        this.window.webContents.send(channel, payload);
      }
      this.queued = [];
    });
  }

  /** Send immediately once the renderer loaded, else keep order in a queue. */
  private send(channel: string, payload: unknown): void {
    if (this.rendererReady) {
      this.window.webContents.send(channel, payload);
    } else {
      this.queued.push([channel, payload]);
    }
  }

  get visible(): boolean {
    return this.window.isVisible();
  }

  get browserWindow(): BrowserWindow {
    return this.window;
  }

  open(display: Display, anchor: Rect, size: Size, initialStatus = "正在识别…"): void {
    this.display = display;
    this.anchor = anchor;
    this.preferredSize = size;
    this.send("translation:open", undefined);
    this.setStatus(initialStatus);
    this.fitToScreen();
    // WA_ShowWithoutActivating: show without stealing focus.
    this.window.showInactive();
    this.window.moveTop();
  }

  setOriginal(text: string): void {
    this.send("translation:original", text);
  }

  setPreferredSize(size: Size): void {
    this.preferredSize = size;
    if (this.visible) this.fitToScreen();
  }

  clearTranslation(): void {
    this.send("translation:clear", undefined);
  }

  appendTranslation(fragment: string): void {
    this.send("translation:delta", fragment);
  }

  setStatus(text: string, options: StatusOptions = {}): void {
    this.send("translation:status", {
      text,
      retry: options.retry ?? false,
      configure: options.configure ?? false,
      copy: options.copy ?? "hidden",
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
      width: Math.max(this.preferredSize.width, 420),
      height: Math.max(this.preferredSize.height, 180),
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
