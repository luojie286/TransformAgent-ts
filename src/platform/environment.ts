/**
 * Environment lookup: the process environment first, then the user-scoped
 * variables Windows persists under HKCU\Environment (an already open launcher
 * may have inherited its environment before the user set the variable).
 * Mirrors `transformagent/settings.py` environment_key().
 */

import koffi from "koffi";
import type { Environment } from "../core/settings.js";
import { advapi32, decodeUtf16 } from "./win32.js";

const HKEY_CURRENT_USER = 0x80000001;
const KEY_READ = 0x20019;
const REG_SZ = 1;
const REG_EXPAND_SZ = 2;

const RegOpenKeyExW = advapi32.func("RegOpenKeyExW", "int32", [
  "size_t",
  "str16",
  "uint32",
  "uint32",
  "void *",
]);
const RegQueryValueExW = advapi32.func("RegQueryValueExW", "int32", [
  "size_t",
  "str16",
  "void *",
  "void *",
  "void *",
  "void *",
]);
const RegCloseKey = advapi32.func("RegCloseKey", "int32", ["size_t"]);

export class WindowsEnvironment implements Environment {
  get(name: string): string | undefined {
    return process.env[name];
  }

  /** User-scoped variable from the registry; "" when absent or unreadable. */
  userGet(name: string): string {
    const keyOut = koffi.alloc("size_t", 1);
    if (RegOpenKeyExW(HKEY_CURRENT_USER, "Environment", 0, KEY_READ, keyOut) !== 0) {
      return "";
    }
    const key = koffi.decode(keyOut, "size_t");
    try {
      const typeOut = koffi.alloc("uint32", 1);
      const sizeOut = koffi.alloc("uint32", 1);
      koffi.encode(sizeOut, "uint32", 0);
      if (RegQueryValueExW(key, name, 0, typeOut, null, sizeOut) !== 0) {
        return "";
      }
      const type = koffi.decode(typeOut, "uint32");
      if (type !== REG_SZ && type !== REG_EXPAND_SZ) {
        return "";
      }
      const size = koffi.decode(sizeOut, "uint32");
      const buffer = koffi.alloc("uint8", size);
      if (RegQueryValueExW(key, name, 0, 0, buffer, sizeOut) !== 0) {
        return "";
      }
      return decodeUtf16(new Uint8Array(koffi.view(buffer, size)));
    } finally {
      RegCloseKey(key);
    }
  }
}
