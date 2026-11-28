/**
 * Windows Credential Manager storage for provider keys.
 *
 * Mirrors the layout python-keyring uses so credentials written by either the
 * Python reference or this port stay readable by the other: passwords live
 * under the service name, and on a username collision the existing entry is
 * moved to `{username}@{service}`. The blob is UTF-16LE like keyring writes it.
 */

import koffi from "koffi";
import { CredentialError, type CredentialStore } from "../core/settings.js";
import { advapi32, GetLastError, decodeUtf16 } from "./win32.js";

const CRED_TYPE_GENERIC = 1;
const CRED_PERSIST_LOCAL_MACHINE = 2;
const ERROR_NOT_FOUND = 1168;

const FILETIME = koffi.struct("FILETIME", {
  dwLowDateTime: "uint32",
  dwHighDateTime: "uint32",
});
const CREDENTIAL = koffi.struct("CREDENTIALW", {
  Flags: "uint32",
  Type: "uint32",
  TargetName: "str16",
  Comment: "str16",
  LastWritten: FILETIME,
  CredentialBlobSize: "uint32",
  CredentialBlob: "uint8 *",
  Persist: "uint32",
  AttributeCount: "uint32",
  Attributes: "void *",
  TargetAlias: "str16",
  UserName: "str16",
});
const PCREDENTIAL = koffi.pointer(CREDENTIAL);

const CredWriteW = advapi32.func("CredWriteW", "int32", [PCREDENTIAL, "uint32"]);
const CredReadW = advapi32.func("CredReadW", "int32", [
  "str16",
  "uint32",
  "uint32",
  koffi.pointer(PCREDENTIAL),
]);
const CredDeleteW = advapi32.func("CredDeleteW", "int32", ["str16", "uint32", "uint32"]);
const CredFree = advapi32.func("CredFree", "void", ["void *"]);

interface StoredCredential {
  userName: string;
  password: string;
}

function compoundName(account: string, service: string): string {
  return `${account}@${service}`;
}

export class WindowsCredentialStore implements CredentialStore {
  get(service: string, account: string): string | null {
    // First attempt the service name, then the compound name keyring uses
    // when several accounts share one service.
    let found = this.read(service);
    if (!found || (account && found.userName !== account)) {
      found = this.read(compoundName(account, service));
    }
    return found ? found.password : null;
  }

  set(service: string, account: string, password: string): void {
    const existing = this.read(service);
    if (existing) {
      this.write(compoundName(existing.userName, service), existing.userName, existing.password);
    }
    this.write(service, account, password);
  }

  delete(service: string, account: string): void {
    let deleted = false;
    for (const target of [service, compoundName(account, service)]) {
      const found = this.read(target);
      if (found && found.userName === account) {
        this.deleteTarget(target);
        deleted = true;
      }
    }
    if (!deleted) {
      throw new CredentialError("未找到要删除的凭据。");
    }
  }

  private read(target: string): StoredCredential | null {
    const pointer = koffi.alloc(PCREDENTIAL, 1);
    const ok = CredReadW(target, CRED_TYPE_GENERIC, 0, pointer);
    if (!ok) {
      if (GetLastError() === ERROR_NOT_FOUND) return null;
      throw new CredentialError("无法读取 Windows 凭据管理器。");
    }
    const address = koffi.decode(pointer, PCREDENTIAL);
    try {
      const credential = koffi.decode(address, CREDENTIAL);
      const size = credential.CredentialBlobSize;
      return {
        userName: credential.UserName ?? "",
        password:
          size > 0
            ? decodeCredentialBlob(
                new Uint8Array(koffi.view(credential.CredentialBlob, size)),
              )
            : "",
      };
    } finally {
      CredFree(address);
    }
  }

  private write(target: string, account: string, password: string): void {
    const blob = Buffer.from(password, "utf16le");
    const credential = koffi.alloc(CREDENTIAL, 1);
    koffi.encode(credential, CREDENTIAL, {
      Flags: 0,
      Type: CRED_TYPE_GENERIC,
      TargetName: target,
      Comment: "Stored using TransformAgent",
      LastWritten: { dwLowDateTime: 0, dwHighDateTime: 0 },
      CredentialBlobSize: blob.length,
      CredentialBlob: blob,
      Persist: CRED_PERSIST_LOCAL_MACHINE,
      AttributeCount: 0,
      Attributes: null,
      TargetAlias: null,
      UserName: account,
    });
    if (!CredWriteW(credential, 0)) {
      throw new CredentialError("无法写入 Windows 凭据管理器。");
    }
  }

  private deleteTarget(target: string): void {
    if (!CredDeleteW(target, CRED_TYPE_GENERIC, 0)) {
      throw new CredentialError("无法删除 Windows 凭据管理器中的条目。");
    }
  }
}

function decodeCredentialBlob(blob: Uint8Array): string {
  try {
    return decodeUtf16(blob).replace(/\0+$/, "");
  } catch {
    // keyring falls back to UTF-8 for credentials written by older tools.
    return Buffer.from(blob).toString("utf-8");
  }
}
