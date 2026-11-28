import { describe, expect, it } from "vitest";
import { ChordState, Shortcut } from "../src/core/hotkey.js";

describe("Shortcut.parse", () => {
  it.each([
    ["a+s+alt", "Alt+A+S"],
    [" shift +cTrl+k ", "Ctrl+Shift+K"],
    ["win+5", "Win+5"],
    ["alt+f5", "Alt+F5"],
    ["ctrl+space", "Ctrl+Space"],
  ])("canonicalizes %j to %s", (text, expected) => {
    expect(String(Shortcut.parse(text))).toBe(expected);
  });

  it.each(["", "A+S", "Alt", "Alt++S", "Ctrl+Ctrl+A", "Alt+A+A", "Alt+F13"])(
    "rejects %j",
    (text) => {
      expect(() => Shortcut.parse(text)).toThrow();
    },
  );
});

describe("ChordState", () => {
  it("triggers once and swallows the completing key", () => {
    const chord = new ChordState(Shortcut.parse("Alt+A+S"));
    expect(chord.process(0xa4, true)).toEqual([false, false]);
    expect(chord.process("A".charCodeAt(0), true)).toEqual([false, false]);
    expect(chord.process("S".charCodeAt(0), true)).toEqual([true, true]);
    expect(chord.process("S".charCodeAt(0), true)).toEqual([false, true]);
    expect(chord.process("S".charCodeAt(0), false)).toEqual([false, true]);
    expect(chord.process("S".charCodeAt(0), true)).toEqual([true, true]);
    expect(chord.process("S".charCodeAt(0), false)).toEqual([false, true]);
    expect(chord.process("A".charCodeAt(0), false)).toEqual([false, false]);
    expect(chord.process(0xa4, false)).toEqual([false, false]);
  });

  it("passes incomplete or extended sequences through", () => {
    const chord = new ChordState(Shortcut.parse("Alt+A+S"));
    expect(chord.process(0xa4, true)).toEqual([false, false]);
    expect(chord.process("S".charCodeAt(0), true)).toEqual([false, false]);
    expect(chord.process(0x11, true)).toEqual([false, false]);
    expect(chord.process("A".charCodeAt(0), true)).toEqual([false, false]);
    expect(chord.process(0x11, false)).toEqual([false, false]);
  });
});
