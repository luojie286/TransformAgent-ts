import { expect, it, vi } from "vitest";
import { inspectClipboardImage } from "../src/core/clipboard-image.js";

function pngHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(33);
  const view = new DataView(bytes.buffer);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  view.setUint32(8, 13);
  view.setUint32(12, 0x49484452);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

function pngItem(bytes: Uint8Array<ArrayBuffer>) {
  return { types: ["image/png"], getType: vi.fn(async () => new Blob([bytes], { type: "image/png" })) };
}

it("does not read entries without PNG data", async () => {
  const getType = vi.fn(async () => new Blob());
  expect(await inspectClipboardImage([{ types: ["text/plain"], getType }])).toEqual({ kind: "missing" });
  expect(getType).not.toHaveBeenCalled();
});

it("rejects oversized blobs before allocating their bytes", async () => {
  const blob = new Blob();
  Object.defineProperty(blob, "size", { value: 16 * 1024 * 1024 + 1 });
  const arrayBuffer = vi.spyOn(blob, "arrayBuffer");
  expect(await inspectClipboardImage([{ types: ["image/png"], getType: async () => blob }]))
    .toEqual({ kind: "too-large" });
  expect(arrayBuffer).not.toHaveBeenCalled();
});

it("rejects a non-Blob payload reported as PNG", async () => {
  expect(await inspectClipboardImage([{
    types: ["image/png"], getType: async () => ({ title: "Fixture", url: "https://example.invalid/" }),
  }])).toEqual({ kind: "invalid" });
});

it.each([[4001, 4000], [1, 16_000_001]])("rejects PNG dimensions %d × %d over the pixel budget", async (width, height) => {
  expect(await inspectClipboardImage([pngItem(pngHeader(width, height))])).toEqual({ kind: "too-large" });
});

it("rejects truncated or malformed headers", async () => {
  const badSignature = pngHeader(1, 1);
  badSignature[0] = 0;
  const badChunk = pngHeader(1, 1);
  new DataView(badChunk.buffer).setUint32(12, 0x49444154);
  const badLength = pngHeader(1, 1);
  new DataView(badLength.buffer).setUint32(8, 12);
  for (const bytes of [new Uint8Array(10), badSignature, badChunk, badLength, pngHeader(0, 1), pngHeader(1, 0)]) {
    expect(await inspectClipboardImage([pngItem(bytes)])).toEqual({ kind: "invalid" });
  }
});

it("preserves bytes from the first PNG item at the pixel limit", async () => {
  const bytes = pngHeader(4000, 4000);
  const first = pngItem(bytes);
  const other = pngItem(pngHeader(2, 2));
  expect(await inspectClipboardImage([first, other])).toEqual({ kind: "image", png: bytes });
  expect(first.getType).toHaveBeenCalledWith("image/png");
  expect(other.getType).not.toHaveBeenCalled();
});
