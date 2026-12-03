export type ClipboardImage =
  | { kind: "missing" }
  | { kind: "invalid" }
  | { kind: "too-large" }
  | { kind: "image"; png: Uint8Array };

export interface ClipboardImageItem {
  readonly types: readonly string[];
  getType(type: "image/png"): Promise<unknown>;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const PNG_TYPE = "image/png";
const IHDR = 0x49484452;
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
const MAX_PIXELS = 16_000_000;
const MIN_HEADER_BYTES = 33;

export async function inspectClipboardImage(items: readonly ClipboardImageItem[]): Promise<ClipboardImage> {
  const item = items.find(({ types }) => types.includes(PNG_TYPE));
  if (!item) return { kind: "missing" };

  const blob = await item.getType(PNG_TYPE);
  if (!(blob instanceof Blob)) return { kind: "invalid" };
  if (blob.size > MAX_IMAGE_BYTES) return { kind: "too-large" };
  if (blob.size < MIN_HEADER_BYTES) return { kind: "invalid" };

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // Read the big-endian IHDR dimensions before the OCR worker decodes the PNG.
  if (!PNG_SIGNATURE.every((byte, index) => bytes[index] === byte) ||
      view.getUint32(8) !== 13 || view.getUint32(12) !== IHDR) {
    return { kind: "invalid" };
  }

  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0) return { kind: "invalid" };
  if (width * height > MAX_PIXELS) return { kind: "too-large" };

  return { kind: "image", png: bytes };
}
