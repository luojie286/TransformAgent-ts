export const API_KEY_STORAGE = "deepSeekApiKey";
export class StorageProtectionError extends Error {
  constructor() {
    super("无法启用密钥保护。请更新至 Chrome 或 Edge 140 及以上版本后重试。");
  }
}

// Both the options page and the worker can start first. Deny access from
// content scripts before either context reads or writes the stored key.
async function protectStorage(): Promise<void> {
  try {
    await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  } catch {
    throw new StorageProtectionError();
  }
}

export const storageReady = protectStorage();
void storageReady.catch(() => {});

export async function readApiKey(): Promise<string> {
  await storageReady;
  const settings = await chrome.storage.local.get(API_KEY_STORAGE);
  const key = settings[API_KEY_STORAGE];
  return typeof key === "string" ? key.trim() : "";
}
