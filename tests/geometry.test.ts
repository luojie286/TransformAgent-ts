import { describe, expect, it } from "vitest";
import {
  ScreenFrame,
  floatingGeometry,
  rectBottom,
  rectContains,
  rectsIntersect,
  type Rect,
} from "../src/core/geometry.js";

function syntheticFrame(): { pixels: Uint8Array; frame: ScreenFrame } {
  const pixels = new Uint8Array(12 * 8 * 4);
  for (let index = 0; index < pixels.length; index++) pixels[index] = index % 256;
  return { pixels, frame: new ScreenFrame(12, 8, pixels) };
}

it("maps a logical rectangle to physical pixels at mixed DPI", () => {
  const { pixels, frame } = syntheticFrame();
  const selection = frame.crop({ x: 1, y: 1, width: 2, height: 2 }, 6, 4);
  expect(selection.width).toBe(4);
  expect(selection.height).toBe(4);
  const expected = new Uint8Array(4 * 4 * 4);
  for (let row = 2; row < 6; row++) {
    expected.set(pixels.subarray((row * 12 + 2) * 4, (row * 12 + 6) * 4), (row - 2) * 4 * 4);
  }
  expect(selection.data).toEqual(expected);
});

it("keeps clipped selections inside the captured frame", () => {
  const { frame } = syntheticFrame();
  const selection = frame.crop({ x: -3, y: -2, width: 4, height: 3 }, 6, 4);
  // sx = sy = 2 → physical box clamps to (0,0)-(2,2).
  expect(selection.width).toBe(2);
  expect(selection.height).toBe(2);
});

describe("floatingGeometry", () => {
  it("chooses below when it fits and keeps the window inside the work area", () => {
    const workArea: Rect = { x: -1920, y: 0, width: 1920, height: 1040 };
    const size = { width: 600, height: 238 };
    const selection: Rect = { x: -120, y: 100, width: 100, height: 80 };
    const below = floatingGeometry(selection, workArea, size);
    expect(below.y).toBeGreaterThan(rectBottom(selection));
    expect(rectContains(workArea, below)).toBe(true);

    const nearBottom: Rect = { x: -250, y: 950, width: 240, height: 80 };
    const fallback = floatingGeometry(nearBottom, workArea, size);
    expect(rectContains(workArea, fallback)).toBe(true);
    expect(rectsIntersect(fallback, nearBottom)).toBe(false);
  });

  it("prefers the right side when the window does not fit below", () => {
    const workArea: Rect = { x: 0, y: 0, width: 1280, height: 720 };
    const size = { width: 400, height: 200 };
    const selection: Rect = { x: 100, y: 600, width: 120, height: 100 };
    const placed = floatingGeometry(selection, workArea, size);
    expect(rectContains(workArea, placed)).toBe(true);
    expect(rectsIntersect(placed, selection)).toBe(false);
  });
});
