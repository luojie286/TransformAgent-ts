/**
 * Parse shortcuts and track chord key state.
 *
 * Ported from the Python reference (`transformagent/hotkey.py`). The Win32
 * registration side (RegisterHotKey / WH_KEYBOARD_LL) lives in the platform
 * layer; this module stays pure so the parsing and chord state machine can be
 * tested without Windows.
 */

export const DEFAULT_HOTKEY = "Ctrl+Alt+Shift+Y";

export const MODIFIERS: Record<string, number> = {
  Ctrl: 0x0002,
  Alt: 0x0001,
  Shift: 0x0004,
  Win: 0x0008,
};

/** Virtual-key codes that count as modifiers, mapped to their MOD_ bit. */
export const MODIFIER_KEYS: Record<number, number> = {
  0x11: MODIFIERS["Ctrl"], 0xa2: MODIFIERS["Ctrl"], 0xa3: MODIFIERS["Ctrl"],
  0x12: MODIFIERS["Alt"], 0xa4: MODIFIERS["Alt"], 0xa5: MODIFIERS["Alt"],
  0x10: MODIFIERS["Shift"], 0xa0: MODIFIERS["Shift"], 0xa1: MODIFIERS["Shift"],
  0x5b: MODIFIERS["Win"], 0x5c: MODIFIERS["Win"],
};

function buildKeys(): Record<string, number> {
  const keys: Record<string, number> = {};
  for (const character of "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789") {
    keys[character] = character.charCodeAt(0);
  }
  for (let index = 1; index <= 12; index++) {
    keys[`F${index}`] = 0x6f + index;
  }
  keys["Space"] = 0x20;
  keys["Tab"] = 0x09;
  keys["Enter"] = 0x0d;
  return keys;
}

export const KEYS: Record<string, number> = buildKeys();

export const KEY_NAMES: Record<number, string> = Object.fromEntries(
  Object.entries(KEYS).map(([name, code]) => [code, name]),
);

const MODIFIER_INPUT: Record<string, number> = Object.fromEntries(
  Object.entries(MODIFIERS).map(([name, bit]) => [name.toUpperCase(), bit]),
);

const KEY_INPUT: Record<string, number> = Object.fromEntries(
  Object.entries(KEYS).map(([name, code]) => [name.toUpperCase(), code]),
);

export class Shortcut {
  readonly modifiers: number;
  readonly keys: ReadonlySet<number>;

  private constructor(modifiers: number, keys: ReadonlySet<number>) {
    this.modifiers = modifiers;
    this.keys = keys;
  }

  static parse(text: string): Shortcut {
    const parts = text.split("+").map((part) => part.trim().toUpperCase());
    if (new Set(parts).size !== parts.length || parts.some((part) => !part)) {
      throw new Error("请用 + 分隔按键，每个按键只填写一次。");
    }

    let modifiers = 0;
    const keys = new Set<number>();
    for (const part of parts) {
      if (part in MODIFIER_INPUT) {
        modifiers |= MODIFIER_INPUT[part];
      } else if (part in KEY_INPUT) {
        keys.add(KEY_INPUT[part]);
      } else {
        throw new Error(`无法识别按键 ${part}。`);
      }
    }
    if (!modifiers || keys.size === 0) {
      throw new Error("请填写修饰键和普通键，比如 Ctrl+Shift+S 或 Alt+A+S。");
    }
    return new Shortcut(modifiers, keys);
  }

  hasKey(key: number): boolean {
    return this.keys.has(key);
  }

  equals(other: Shortcut): boolean {
    if (this.modifiers !== other.modifiers || this.keys.size !== other.keys.size) return false;
    for (const key of this.keys) {
      if (!other.keys.has(key)) return false;
    }
    return true;
  }

  toString(): string {
    const names: string[] = [];
    for (const [name, bit] of Object.entries(MODIFIERS)) {
      if (this.modifiers & bit) names.push(name);
    }
    for (const key of [...this.keys].sort((left, right) => left - right)) {
      names.push(KEY_NAMES[key]);
    }
    return names.join("+");
  }
}

/**
 * Track only keys relevant to the configured combination.
 *
 * `process` returns whether the chord triggered and whether the key event
 * must be swallowed. The completing key (and its release) is suppressed so an
 * existing `Alt+S` binding does not see the final `S` of `Alt+A+S`.
 */
export class ChordState {
  readonly shortcut: Shortcut;
  private readonly pressed = new Set<number>();
  private readonly suppressed = new Set<number>();
  private matched = false;
  readonly relevant: ReadonlySet<number>;

  constructor(shortcut: Shortcut) {
    this.shortcut = shortcut;
    this.relevant = new Set([...shortcut.keys, ...Object.keys(MODIFIER_KEYS).map(Number)]);
  }

  process(key: number, pressed: boolean): [triggered: boolean, swallowed: boolean] {
    if (!this.relevant.has(key)) return [false, false];
    if (pressed && this.pressed.has(key)) return [false, this.suppressed.has(key)];

    const swallowed = this.suppressed.has(key);
    if (pressed) {
      this.pressed.add(key);
    } else {
      this.pressed.delete(key);
      this.suppressed.delete(key);
    }

    let modifiers = 0;
    for (const down of this.pressed) {
      modifiers |= MODIFIER_KEYS[down] ?? 0;
    }
    const matched = modifiers === this.shortcut.modifiers && isSubset(this.shortcut.keys, this.pressed);
    const triggered = pressed && matched && !this.matched;
    this.matched = matched;
    if (triggered) {
      this.suppressed.add(key);
    }
    return [triggered, swallowed || triggered];
  }
}

function isSubset(needed: ReadonlySet<number>, present: ReadonlySet<number>): boolean {
  for (const key of needed) {
    if (!present.has(key)) return false;
  }
  return true;
}
