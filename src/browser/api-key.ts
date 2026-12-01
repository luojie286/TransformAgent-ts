import { DEFAULT_TRANSLATION_TARGET, isTranslationTarget, type TranslationTarget } from "../core/translation-targets.js";

export const API_KEY_STORAGE = "deepSeekApiKey";
export const TARGET_LANGUAGE_STORAGE = "targetLanguage";

export interface BrowserTranslationSettings {
  key: string;
  targetLanguage: TranslationTarget;
}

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

function configuredKey(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export async function readApiKey(): Promise<string> {
  await storageReady;
  const settings = await chrome.storage.local.get(API_KEY_STORAGE);
  return configuredKey(settings[API_KEY_STORAGE]);
}

export async function readBrowserSettings(): Promise<BrowserTranslationSettings> {
  await storageReady;
  const settings = await chrome.storage.local.get([API_KEY_STORAGE, TARGET_LANGUAGE_STORAGE]);
  const storedTarget = settings[TARGET_LANGUAGE_STORAGE];
  return {
    key: configuredKey(settings[API_KEY_STORAGE]),
    targetLanguage: isTranslationTarget(storedTarget) ? storedTarget : DEFAULT_TRANSLATION_TARGET,
  };
}
