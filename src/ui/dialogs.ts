/**
 * Settings and capture-hotkey dialogs. Mirrors the Python reference:
 * invalid input shows a native warning and keeps the dialog open (the
 * QInputDialog/QMessageBox loop), a successful hotkey change closes it even
 * when persisting the value fails. The branch logic lives in
 * `dialog-actions.ts` where it is unit tested.
 */

import { BrowserWindow, dialog } from "electron";
import type { Shortcut } from "../core/hotkey.js";
import type { Settings } from "../core/settings.js";
import { applyHotkeySave, applySettingsSave, type DialogOutcome } from "./dialog-actions.js";
import { iconPath, preloadPath, rendererPage } from "./paths.js";

function dialogWindow(title: string, parent: BrowserWindow | null): BrowserWindow {
  return new BrowserWindow({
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
}

async function finish(window: BrowserWindow, outcome: DialogOutcome): Promise<{ close: boolean }> {
  if (outcome.warning) {
    await dialog.showMessageBox(window, {
      type: "warning",
      title: outcome.warning.title,
      message: outcome.warning.message,
    });
  }
  return { close: outcome.close };
}

export async function openSettingsDialog(
  settings: Settings,
  parent: BrowserWindow | null,
  onSaved?: () => void,
): Promise<BrowserWindow> {
  const window = dialogWindow("TransformAgent 设置", parent);
  window.webContents.ipc.handle("settings:save", async (_event, values) => {
    const input = (values ?? {}) as { address?: string; model?: string; key?: string };
    return finish(
      window,
      applySettingsSave(
        {
          save: (next) =>
            settings.save(String(next.address ?? ""), String(next.model ?? ""), String(next.key ?? "")),
          onSaved,
        },
        {
          address: String(input.address ?? ""),
          model: String(input.model ?? ""),
          key: String(input.key ?? ""),
        },
      ),
    );
  });
  await window.loadFile(rendererPage("settings"));
  window.webContents.send("settings:values", {
    endpoint: settings.endpoint(),
    model: settings.model(),
  });
  window.show();
  return window;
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
): Promise<BrowserWindow> {
  const window = dialogWindow("框选快捷键", parent);
  window.webContents.ipc.handle("hotkey:save", async (_event, payload) => {
    const text = String((payload as { text?: string } | undefined)?.text ?? "");
    return finish(window, applyHotkeySave(deps, text));
  });
  await window.loadFile(rendererPage("hotkey"));
  window.webContents.send("hotkey:value", { text: deps.currentText });
  window.show();
  return window;
}
