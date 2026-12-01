import { MAX_SOURCE_LENGTH } from "./translation-limits.js";
import type { Size } from "./geometry.js";

export type ClipboardText =
  | { kind: "empty" }
  | { kind: "too-long" }
  | { kind: "text"; characterCount: number; deadlineMs: number; size: Size };

/**
 * Counts Unicode code points (for..of yields full code points, so surrogate
 * pairs stay intact) and CRLF counts as a single logical newline.
 */
export function inspectClipboardText(text: string): ClipboardText {
  if (text.trim() === "") {
    return { kind: "empty" };
  }

  let characterCount = 0;
  let afterCarriageReturn = false;
  for (const character of text) {
    if (character !== "\n" || !afterCarriageReturn) characterCount += 1;
    afterCarriageReturn = character === "\r";
    if (characterCount > MAX_SOURCE_LENGTH) {
      return { kind: "too-long" };
    }
  }

  const size: Size =
    characterCount <= 300
      ? { width: 420, height: 180 }
      : characterCount <= 1500
        ? { width: 560, height: 260 }
        : { width: 700, height: 380 };

  // A long response may keep streaming past the ordinary total deadline.
  // The client's separate idle timeout still applies to stalled responses.
  const deadlineMs = Math.max(45_000, characterCount * 15);

  return { kind: "text", characterCount, deadlineMs, size };
}
