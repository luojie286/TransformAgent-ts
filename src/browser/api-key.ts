export const API_KEY_STORAGE = "deepSeekApiKey";

// Both the options page and the worker can start first. Deny access from
// content scripts before either context reads or writes the stored key.
export const storageReady = chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
void storageReady.catch(() => {});

export async function readApiKey(): Promise<string> {
  await storageReady;
  const settings = await chrome.storage.local.get(API_KEY_STORAGE);
  const key = settings[API_KEY_STORAGE];
  return typeof key === "string" ? key.trim() : "";
}
