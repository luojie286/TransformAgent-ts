/**
 * Windows in-memory monitor capture.
 *
 * Mirrors `transformagent/windows.py`: capture the monitor under the cursor
 * at physical resolution (BGRA pixels) before any overlay appears, and flush
 * the desktop compositor first so the previous floating window is gone.
 */

import { desktopCapturer, screen, type Display } from "electron";
import { ScreenFrame } from "../core/geometry.js";
import { dwmapi } from "./win32.js";

const DwmFlush = dwmapi.func("DwmFlush", "int32", []);

export interface CaptureResult {
  display: Display;
  frame: ScreenFrame;
}

export async function captureAtCursor(): Promise<CaptureResult> {
  const point = screen.getCursorScreenPoint();
  const display = screen.getDisplayNearestPoint(point);
  const { x, y, width, height } = display.bounds;
  if (point.x < x || point.x >= x + width || point.y < y || point.y >= y + height) {
    throw new Error("无法确定当前显示器。");
  }
  const physical = {
    width: Math.round(display.size.width * display.scaleFactor),
    height: Math.round(display.size.height * display.scaleFactor),
  };
  const sources = await desktopCapturer.getSources({
    types: ["screen"],
    thumbnailSize: physical,
  });
  const source = sources.find((candidate) => candidate.display_id === String(display.id));
  const thumbnail = source?.thumbnail;
  if (!thumbnail || thumbnail.isEmpty()) {
    throw new Error("无法截取当前显示器。");
  }
  const size = thumbnail.getSize();
  const bitmap = thumbnail.toBitmap();
  return {
    display,
    frame: new ScreenFrame(size.width, size.height, new Uint8Array(bitmap)),
  };
}

/** Ensure the previous floating window is no longer painted before capturing. */
export function flushDesktop(): void {
  DwmFlush();
}
