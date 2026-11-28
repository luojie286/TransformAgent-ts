/**
 * Pure geometry for the capture pipeline and the floating translation window.
 *
 * Ported from the Python reference (`transformagent/windows.py` ScreenFrame
 * and `transformagent/ui.py` floating_geometry). Qt uses inclusive right and
 * bottom edges (`right() == x + width - 1`); the helpers below keep that
 * arithmetic explicit so the clamping math stays identical.
 */

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function rectRight(rect: Rect): number {
  return rect.x + rect.width - 1;
}

export function rectBottom(rect: Rect): number {
  return rect.y + rect.height - 1;
}

export function rectContains(outer: Rect, inner: Rect): boolean {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  );
}

export function rectsIntersect(left: Rect, right: Rect): boolean {
  return (
    left.x < right.x + right.width &&
    right.x < left.x + left.width &&
    left.y < right.y + right.height &&
    right.y < left.y + left.height
  );
}

export interface CroppedFrame {
  width: number;
  height: number;
  /** BGRA rows of the cropped rectangle, contiguous. */
  data: Uint8Array;
}

/**
 * A monitor capture in physical pixels (BGRA, like mss/Qt on Windows).
 * Selection rectangles arrive in logical (DIP) coordinates and are mapped
 * onto physical pixels here.
 */
export class ScreenFrame {
  readonly width: number;
  readonly height: number;
  readonly pixels: Uint8Array;

  constructor(width: number, height: number, pixels: Uint8Array) {
    if (pixels.length !== width * height * 4) {
      throw new Error("像素数据大小与帧尺寸不一致。");
    }
    this.width = width;
    this.height = height;
    this.pixels = pixels;
  }

  crop(rect: Rect, logicalWidth: number, logicalHeight: number): CroppedFrame {
    const sx = this.width / logicalWidth;
    const sy = this.height / logicalHeight;
    const left = Math.max(0, Math.floor(rect.x * sx));
    const top = Math.max(0, Math.floor(rect.y * sy));
    const right = Math.min(this.width, Math.ceil((rect.x + rect.width) * sx));
    const bottom = Math.min(this.height, Math.ceil((rect.y + rect.height) * sy));
    const width = right - left;
    const height = bottom - top;
    const data = new Uint8Array(width * height * 4);
    for (let row = top; row < bottom; row++) {
      const sourceStart = (row * this.width + left) * 4;
      data.set(this.pixels.subarray(sourceStart, sourceStart + width * 4), (row - top) * width * 4);
    }
    return { width, height, data };
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.max(minimum, Math.min(value, maximum));
}

/**
 * Place the floating window near the selection: below first, then right,
 * above and left. The first candidate fully inside the work area wins; when
 * none fits, clamp below-right of the anchor as a fallback.
 */
export function floatingGeometry(anchor: Rect, workArea: Rect, size: Size): Rect {
  const gap = 8;
  const width = Math.min(workArea.width, size.width);
  const height = Math.min(workArea.height, size.height);
  const positions: Point[] = [
    { x: anchor.x, y: rectBottom(anchor) + gap + 1 },
    { x: rectRight(anchor) + gap + 1, y: anchor.y },
    { x: anchor.x, y: anchor.y - height - gap },
    { x: anchor.x - width - gap, y: anchor.y },
  ];
  for (const [index, point] of positions.entries()) {
    const x = index === 0 || index === 2
      ? clamp(point.x, workArea.x, rectRight(workArea) - width + 1)
      : point.x;
    const y = index === 0 || index === 2
      ? point.y
      : clamp(point.y, workArea.y, rectBottom(workArea) - height + 1);
    const candidate: Rect = { x, y, width, height };
    if (rectContains(workArea, candidate)) {
      return candidate;
    }
  }
  return {
    x: clamp(anchor.x, workArea.x, rectRight(workArea) - width + 1),
    y: clamp(rectBottom(anchor) + gap + 1, workArea.y, rectBottom(workArea) - height + 1),
    width,
    height,
  };
}
