/**
 * Minimal reader for the character dictionary that RapidAI embeds in their
 * recognition models as ONNX custom metadata (key "character", one glyph per
 * line). Keeping the dictionary inside the model file guarantees the CTC
 * class order matches the weights, so the app ships no separate dictionary.
 *
 * Only the top level of ModelProto is scanned; `metadata_props` is field 14,
 * a repeated StringStringEntryProto (key = 1, value = 2).
 */

const METADATA_PROPS_FIELD = 14;
const KEY_FIELD = 1;
const VALUE_FIELD = 2;

interface Field {
  fieldNumber: number;
  wireType: number;
  /** Start and end of a length-delimited payload, or of the raw varint. */
  start: number;
  end: number;
}

function readVarint(bytes: Uint8Array, position: number): { value: number; next: number } {
  let value = 0;
  let shift = 0;
  let cursor = position;
  for (;;) {
    if (cursor >= bytes.length) throw new Error("ONNX 元数据不完整。");
    const byte = bytes[cursor];
    cursor++;
    value += (byte & 0x7f) * 2 ** shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
    if (shift > 63) throw new Error("ONNX 元数据不完整。");
  }
  return { value, next: cursor };
}

function readField(bytes: Uint8Array, position: number): Field {
  const tag = readVarint(bytes, position);
  const fieldNumber = Math.floor(tag.value / 8);
  const wireType = tag.value % 8;
  switch (wireType) {
    case 0: {
      const payload = readVarint(bytes, tag.next);
      return { fieldNumber, wireType, start: tag.next, end: payload.next };
    }
    case 1:
      return { fieldNumber, wireType, start: tag.next, end: tag.next + 8 };
    case 2: {
      const length = readVarint(bytes, tag.next);
      return { fieldNumber, wireType, start: length.next, end: length.next + length.value };
    }
    case 5:
      return { fieldNumber, wireType, start: tag.next, end: tag.next + 4 };
    default:
      throw new Error("ONNX 元数据使用了不支持的编码。");
  }
}

function decodeString(bytes: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
}

/** Split like Python's str.splitlines(): CRLF counts once, no trailing empty. */
const LINE_BOUNDARY = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

function splitLines(value: string): string[] {
  const lines = value.split(LINE_BOUNDARY);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * Extract the embedded character list from a recognition model.
 * Returns null when the model carries no "character" metadata.
 */
export function extractModelCharacters(model: Uint8Array): string[] | null {
  let position = 0;
  while (position < model.length) {
    const field = readField(model, position);
    if (field.end > model.length) throw new Error("ONNX 元数据不完整。");
    if (field.fieldNumber === METADATA_PROPS_FIELD && field.wireType === 2) {
      const entry = parseStringEntry(model.subarray(field.start, field.end));
      if (entry?.key === "character") {
        return splitLines(entry.value);
      }
    }
    position = field.end;
  }
  return null;
}

function parseStringEntry(bytes: Uint8Array): { key: string; value: string } | null {
  let key: string | null = null;
  let value = "";
  let position = 0;
  while (position < bytes.length) {
    const field = readField(bytes, position);
    if (field.end > bytes.length) throw new Error("ONNX 元数据不完整。");
    if (field.wireType === 2 && field.fieldNumber === KEY_FIELD) {
      key = decodeString(bytes.subarray(field.start, field.end));
    } else if (field.wireType === 2 && field.fieldNumber === VALUE_FIELD) {
      value = decodeString(bytes.subarray(field.start, field.end));
    }
    position = field.end;
  }
  return key === null ? null : { key, value };
}
