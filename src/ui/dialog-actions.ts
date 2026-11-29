/**
 * Dialog save flows, kept free of Electron so every branch can be unit
 * tested. Each branch returns a definite outcome: either the dialog closes
 * or a warning explains why nothing changed. Unexpected failures (a
 * throwing register, for example) surface as warnings too — a silent dead
 * click is never acceptable.
 */

import type { Shortcut } from "../core/hotkey.js";

export interface DialogWarning {
  title: string;
  message: string;
}

export interface DialogOutcome {
  close: boolean;
  warning?: DialogWarning;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export interface HotkeySaveDeps {
  parse(text: string): Shortcut;
  register(shortcut: Shortcut): boolean;
  updateLabel(): void;
  save(text: string): void;
}

export function applyHotkeySave(deps: HotkeySaveDeps, text: string): DialogOutcome {
  let shortcut: Shortcut;
  try {
    shortcut = deps.parse(text);
  } catch (error) {
    return {
      close: false,
      warning: { title: "快捷键未更改", message: messageOf(error) },
    };
  }
  try {
    if (!deps.register(shortcut)) {
      return {
        close: false,
        warning: { title: "快捷键未更改", message: "无法启用这个组合键，可能已被占用。" },
      };
    }
    deps.updateLabel();
  } catch (error) {
    return {
      close: false,
      warning: { title: "快捷键未更改", message: messageOf(error) },
    };
  }
  try {
    deps.save(String(shortcut));
  } catch (error) {
    return {
      close: true,
      warning: { title: "快捷键保存失败", message: messageOf(error) },
    };
  }
  return { close: true };
}

export interface SettingsSaveDeps {
  save(values: { address: string; model: string; key: string }): void;
  onSaved?: () => void;
}

export function applySettingsSave(
  deps: SettingsSaveDeps,
  values: { address: string; model: string; key: string },
): DialogOutcome {
  try {
    deps.save(values);
  } catch (error) {
    return {
      close: false,
      warning: { title: "设置未保存", message: messageOf(error) },
    };
  }
  deps.onSaved?.();
  return { close: true };
}
