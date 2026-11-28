/**
 * Global capture shortcut registration.
 *
 * Mirrors the Python reference (`transformagent/hotkey.py` GlobalHotkey):
 * single-key combinations register through the OS hotkey table (Electron's
 * globalShortcut wraps RegisterHotKey), multi-key chords through the
 * WH_KEYBOARD_LL hook in `keyboard.ts`. A rejected candidate keeps the
 * previous binding live.
 */

import { globalShortcut } from "electron";
import { ChordState, KEY_NAMES, MODIFIERS, type Shortcut } from "../core/hotkey.js";
import { KeyboardHook } from "./keyboard.js";

const MODIFIER_ACCELERATORS: Array<[bit: number, accelerator: string]> = [
  [MODIFIERS["Ctrl"], "Ctrl"],
  [MODIFIERS["Alt"], "Alt"],
  [MODIFIERS["Shift"], "Shift"],
  [MODIFIERS["Win"], "Super"],
];

const KEY_ACCELERATOR_OVERRIDES: Record<string, string> = {
  Enter: "Return",
};

function toAccelerator(shortcut: Shortcut): string {
  const parts: string[] = [];
  for (const [bit, accelerator] of MODIFIER_ACCELERATORS) {
    if (shortcut.modifiers & bit) parts.push(accelerator);
  }
  const key = [...shortcut.keys][0];
  const name = KEY_NAMES[key];
  parts.push(KEY_ACCELERATOR_OVERRIDES[name] ?? name);
  return parts.join("+");
}

export class GlobalHotkey {
  private readonly callback: () => void;
  private current: Shortcut | null = null;
  private accelerator: string | null = null;
  private hook: KeyboardHook | null = null;

  constructor(callback: () => void) {
    this.callback = callback;
  }

  get active(): boolean {
    return this.current !== null;
  }

  get shortcut(): Shortcut | null {
    return this.current;
  }

  register(shortcut: Shortcut): boolean {
    if (this.current?.equals(shortcut)) return true;
    if (shortcut.keys.size === 1) {
      // Keep the previous binding live until Windows accepts the new
      // candidate: register first, release the old one afterwards.
      const accelerator = toAccelerator(shortcut);
      if (!globalShortcut.register(accelerator, () => this.callback())) return false;
      this.close();
      this.accelerator = accelerator;
    } else {
      if (this.hook === null) {
        const hook = new KeyboardHook();
        hook.arm(new ChordState(shortcut), () => this.dispatch(shortcut));
        if (!hook.install()) return false;
        this.close();
        this.hook = hook;
      } else {
        this.hook.arm(new ChordState(shortcut), () => this.dispatch(shortcut));
      }
    }
    this.current = shortcut;
    return true;
  }

  close(): void {
    if (this.accelerator !== null) {
      globalShortcut.unregister(this.accelerator);
      this.accelerator = null;
    }
    if (this.hook !== null) {
      this.hook.close();
      this.hook = null;
    }
    this.current = null;
  }

  private dispatch(shortcut: Shortcut): void {
    if (this.current?.equals(shortcut)) this.callback();
  }
}
