import { describe, expect, it } from "vitest";
import { inspectClipboardText } from "../src/core/clipboard-text.js";

describe("inspectClipboardText", () => {
  it("returns empty for empty and whitespace-only input", () => {
    expect(inspectClipboardText("")).toEqual({ kind: "empty" });
    expect(inspectClipboardText("   \n\t  ")).toEqual({ kind: "empty" });
  });

  it("counts CRLF as one logical newline", () => {
    const result = inspectClipboardText("a\r\nb");
    expect(result).toMatchObject({ kind: "text", characterCount: 3 });
  });

  it("accepts exactly 6000 code points and rejects 6001", () => {
    expect(inspectClipboardText("x".repeat(6000))).toMatchObject({
      kind: "text",
      characterCount: 6000,
    });
    expect(inspectClipboardText("x".repeat(6001))).toEqual({ kind: "too-long" });
  });

  it("counts a surrogate pair as one code point at the boundary", () => {
    // 5999 ASCII chars + one emoji (surrogate pair) = 6000 code points.
    const text = "x".repeat(5999) + "😀";
    expect(inspectClipboardText(text)).toMatchObject({
      kind: "text",
      characterCount: 6000,
    });
    // 6000 ASCII chars + one emoji = 6001 code points.
    expect(inspectClipboardText("x".repeat(6000) + "😀")).toEqual({
      kind: "too-long",
    });
  });

  it("uses larger size and longer timeout for longer text", () => {
    const short = inspectClipboardText("x".repeat(300));
    expect(short).toMatchObject({
      kind: "text",
      size: { width: 420, height: 180 },
      deadlineMs: 45_000,
    });

    const medium = inspectClipboardText("x".repeat(1500));
    expect(medium).toMatchObject({
      kind: "text",
      size: { width: 560, height: 260 },
      deadlineMs: 45_000,
    });

    expect(inspectClipboardText("x".repeat(1501))).toMatchObject({ size: { width: 700, height: 380 } });
    const long = inspectClipboardText("x".repeat(6000));
    expect(long).toMatchObject({
      kind: "text",
      size: { width: 700, height: 380 },
      deadlineMs: 90_000,
    });
  });
});
