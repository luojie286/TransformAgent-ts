import { isTranslationTarget, TRANSLATION_TARGETS } from "../core/translation-targets.js";
import {
  API_KEY_STORAGE, readBrowserSettings, StorageProtectionError, storageReady, TARGET_LANGUAGE_STORAGE,
} from "./api-key.js";

const form = document.querySelector<HTMLFormElement>("#options-form")!;
const input = document.querySelector<HTMLInputElement>("#api-key")!;
const language = document.querySelector<HTMLSelectElement>("#target-language")!;
const save = document.querySelector<HTMLButtonElement>("#save-btn")!;
const remove = document.querySelector<HTMLButtonElement>("#delete-btn")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
const shortcutStatus = document.querySelector<HTMLParagraphElement>("#shortcut-status")!;
const manageShortcut = document.querySelector<HTMLButtonElement>("#manage-shortcut")!;
let hasKey = false;
let settingsLoaded = false;

for (const [code, { label }] of Object.entries(TRANSLATION_TARGETS)) {
  const option = new Option(label, code);
  option.lang = code;
  language.append(option);
}

function setStatus(message: string, kind: "ok" | "err" | "" = ""): void {
  status.textContent = message;
  status.classList.toggle("is-ok", kind === "ok");
  status.classList.toggle("is-err", kind === "err");
}

function setBusy(busy: boolean): void {
  save.disabled = busy || !settingsLoaded;
  remove.disabled = save.disabled || !hasKey;
  language.disabled = save.disabled;
  input.disabled = save.disabled;
}

async function initialize(): Promise<void> {
  try {
    const settings = await readBrowserSettings();
    hasKey = Boolean(settings.key);
    language.value = settings.targetLanguage;
    settingsLoaded = true;
    setStatus(hasKey ? "已保存 API 密钥。" : "请输入 DeepSeek API 密钥。");
  } catch (error) {
    if (error instanceof StorageProtectionError) {
      setStatus(error.message, "err");
    } else {
      setStatus("无法读取设置，请重新打开此页。", "err");
    }
  } finally {
    setBusy(false);
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (save.disabled) return;
  const key = input.value.trim();
  const target = language.value;
  if (!isTranslationTarget(target)) {
    setStatus("请选择可用的目标语种。", "err");
    return;
  }

  setBusy(true);
  try {
    await storageReady;
    const values: Record<string, string> = { [TARGET_LANGUAGE_STORAGE]: target };
    if (key) values[API_KEY_STORAGE] = key;
    await chrome.storage.local.set(values);
    if (key) hasKey = true;
    input.value = "";
    const message = key ? "已保存 API 密钥。" : "已保存翻译设置。";
    if (hasKey) setStatus(message, "ok");
    else setStatus("已保存目标语种。请配置 DeepSeek API 密钥。");
  } catch {
    setStatus("保存失败，请重新打开此页后重试。", "err");
  } finally {
    setBusy(false);
  }
});

remove.addEventListener("click", async () => {
  setBusy(true);
  try {
    await storageReady;
    await chrome.storage.local.remove(API_KEY_STORAGE);
    hasKey = false;
    input.value = "";
    setStatus("已删除 API 密钥。", "ok");
  } catch {
    setStatus("删除失败，请重新打开此页后重试。", "err");
  } finally {
    setBusy(false);
  }
});

void initialize();

async function refreshShortcut(): Promise<void> {
  try {
    const commands = await chrome.commands.getAll();
    const action = commands.find(({ name }) => name === "_execute_action");
    shortcutStatus.textContent = action?.shortcut || "当前未绑定快捷键。";
  } catch {
    shortcutStatus.textContent = "无法读取快捷键。";
  }
}

manageShortcut.addEventListener("click", async () => {
  const url = navigator.userAgent.includes("Edg/")
    ? "edge://extensions/shortcuts"
    : "chrome://extensions/shortcuts";
  try {
    await chrome.tabs.create({ url });
  } catch {
    shortcutStatus.textContent = `请在地址栏打开 ${url}。`;
  }
});
window.addEventListener("focus", refreshShortcut);
void refreshShortcut();
