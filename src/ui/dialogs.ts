/**
 * Settings and capture-hotkey dialogs. Mirrors the Python reference:
 * invalid input shows a native warning and keeps the dialog open (the
 * QInputDialog/QMessageBox loop), a successful hotkey change closes it even
 * when persisting the value fails.
 */

import { BrowserWindow, dialog } from "electron";
import type { Shortcut } from "../core/hotkey.js";
import type { Settings } from "../core/settings.js";
import { iconPath, preloadPath, rendererPage } from "./paths.js";

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function dialogWindow(title: string, parent: BrowserWindow | null): BrowserWindow {
  const window = new BrowserWindow({
    title,
    icon: iconPath,
    width: 520,
    height: 220,
    resizable: false,
    minimizable: false,
    maximizable: false,
    autoHideMenuBar: true,
    alwaysOnTop: true,
    show: false,
    parent: parent ?? undefined,
    modal: parent !== null,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  return window;
}

export async function openSettingsDialog(
  settings: Settings,
  parent: BrowserWindow | null,
  onSaved?: () => void,
): Promise<void> {
  const window = dialogWindow("TransformAgent 设置", parent);
  window.webContents.ipc.handle("settings:save", async (_event, values) => {
    const input = (values ?? {}) as { address?: string; model?: string; key?: string };
    try {
      settings.save(String(input.address ?? ""), String(input.model ?? ""), String(input.key ?? ""));
    } catch (error) {
      await dialog.showMessageBox(window, {
        type: "warning",
        title: "设置未保存",
        message: messageOf(error),
      });
      return { close: false };
    }
    onSaved?.();
    return { close: true };
  });
  await window.loadFile(rendererPage("settings"));
  window.webContents.send("settings:values", {
    endpoint: settings.endpoint(),
    model: settings.model(),
  });
  window.show();
}

export interface HotkeyDialogDeps {
  currentText: string;
  parse(text: string): Shortcut;
  register(shortcut: Shortcut): boolean;
  updateLabel(): void;
  save(text: string): void;
}

export async function openHotkeyDialog(
  deps: HotkeyDialogDeps,
  parent: BrowserWindow | null,
): Promise<void> {
  const window = dialogWindow("框选快捷键", parent);
  window.webContents.ipc.handle("hotkey:save", async (_event, payload) => {
    const text = String((payload as { text?: string } | undefined)?.text ?? "");
    let shortcut: Shortcut;
    try {
      shortcut = deps.parse(text);
    } catch (error) {
      await dialog.showMessageBox(window, {
        type: "warning",
        title: "快捷键未更改",
        message: messageOf(error),
      });
      return { close: false };
    }
    if (!deps.register(shortcut)) {
      await dialog.showMessageBox(window, {
        type: "warning",
        title: "快捷键未更改",
        message: "无法启用这个组合键，可能已被占用。",
      });
      return { close: false };
    }
    deps.updateLabel();
    try {
      deps.save(String(shortcut));
    } catch (error) {
      await dialog.showMessageBox(window, {
        type: "warning",
        title: "快捷键保存失败",
        message: messageOf(error),
      });
    }
    return { close: true };
  });
  await window.loadFile(rendererPage("hotkey"));
  window.webContents.send("hotkey:value", { text: deps.currentText });
  window.show();
}
