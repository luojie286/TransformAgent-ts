/**
 * Shared Win32 bindings (koffi). Verified conventions:
 * - BOOL/LSTATUS are returned as int32; non-zero means success for BOOL.
 * - Out-parameters are allocated with koffi.alloc and read with koffi.decode
 *   (pointer-sized scalars) or koffi.view (raw byte buffers).
 */

import koffi from "koffi";

export const user32 = koffi.load("user32.dll");
export const kernel32 = koffi.load("kernel32.dll");
export const advapi32 = koffi.load("advapi32.dll");
export const dwmapi = koffi.load("dwmapi.dll");

export const GetLastError = kernel32.func("GetLastError", "uint32", []);

export const POINT = koffi.struct("POINT", { x: "int32", y: "int32" });

/** Read a NUL-terminated UTF-16LE buffer (registry values, credential blobs). */
export function decodeUtf16(bytes: Uint8Array): string {
  const end = bytes.length - (bytes.length % 2);
  for (let index = 0; index + 1 < end; index += 2) {
    if (bytes[index] === 0 && bytes[index + 1] === 0) {
      return Buffer.from(bytes.buffer, bytes.byteOffset, index).toString("utf16le");
    }
  }
  return Buffer.from(bytes.buffer, bytes.byteOffset, end).toString("utf16le");
}
