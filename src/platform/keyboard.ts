/**
 * WH_KEYBOARD_LL hook for multi-key chord shortcuts (like `Alt+A+S`).
 *
 * Electron's globalShortcut only handles single-key combinations, so chords
 * use a low-level keyboard hook like the Python reference does. The hook
 * swallows the completing key and its release so an existing `Alt+S` binding
 * does not see the final `S`; the trigger is dispatched off the hook via
 * setImmediate, mirroring the reference's QTimer.singleShot(0).
 */

import koffi from "koffi";
import type { ChordState } from "../core/hotkey.js";
import { kernel32, user32 } from "./win32.js";

const WH_KEYBOARD_LL = 13;
const KEY_DOWN_MESSAGES = new Set([0x0100, 0x0104]);
const KEY_UP_MESSAGES = new Set([0x0101, 0x0105]);

const KBDLLHOOKSTRUCT = koffi.struct("KBDLLHOOKSTRUCT", {
  vkCode: "uint32",
  scanCode: "uint32",
  flags: "uint32",
  time: "uint32",
  dwExtraInfo: "size_t",
});

const HOOKPROC = koffi.proto("int64 HOOKPROC(int32 nCode, size_t wParam, size_t lParam)");
const SetWindowsHookExW = user32.func("SetWindowsHookExW", "size_t", [
  "int32",
  "void *",
  "size_t",
  "uint32",
]);
const UnhookWindowsHookEx = user32.func("UnhookWindowsHookEx", "int32", ["size_t"]);
const CallNextHookEx = user32.func("CallNextHookEx", "int64", [
  "size_t",
  "int32",
  "size_t",
  "size_t",
]);
const GetModuleHandleW = kernel32.func("GetModuleHandleW", "size_t", ["str16"]);

export class KeyboardHook {
  private hookHandle = 0;
  private callbackPointer = 0n;
  private chord: ChordState | null = null;
  private onTrigger: (() => void) | null = null;

  /** Point the hook at a chord state machine and its trigger. */
  arm(chord: ChordState, onTrigger: () => void): void {
    this.chord = chord;
    this.onTrigger = onTrigger;
  }

  install(): boolean {
    if (this.hookHandle !== 0) return true;
    const handler = (nCode: number, wParam: number, lParam: number): number => {
      if (nCode === 0 && this.chord !== null && (KEY_DOWN_MESSAGES.has(wParam) || KEY_UP_MESSAGES.has(wParam))) {
        // The first field of KBDLLHOOKSTRUCT is the virtual-key code.
        const info = koffi.decode(lParam, KBDLLHOOKSTRUCT);
        const [triggered, swallowed] = this.chord.process(info.vkCode, KEY_DOWN_MESSAGES.has(wParam));
        if (triggered) {
          // Return from the OS hook before doing any UI or capture work.
          const dispatch = this.onTrigger;
          if (dispatch) setImmediate(dispatch);
        }
        if (swallowed) return 1;
      }
      return Number(CallNextHookEx(this.hookHandle, nCode, wParam, lParam));
    };
    this.callbackPointer = koffi.register(handler, koffi.pointer(HOOKPROC));
    const handle = SetWindowsHookExW(WH_KEYBOARD_LL, this.callbackPointer, GetModuleHandleW(null), 0);
    if (!handle) {
      koffi.unregister(this.callbackPointer);
      this.callbackPointer = 0n;
      return false;
    }
    this.hookHandle = Number(handle);
    return true;
  }

  close(): void {
    if (this.hookHandle !== 0) {
      UnhookWindowsHookEx(this.hookHandle);
      this.hookHandle = 0;
    }
    if (this.callbackPointer !== 0n) {
      koffi.unregister(this.callbackPointer);
      this.callbackPointer = 0n;
    }
    this.chord = null;
    this.onTrigger = null;
  }
}
