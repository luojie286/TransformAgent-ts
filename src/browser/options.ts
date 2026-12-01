import { API_KEY_STORAGE, readApiKey, StorageProtectionError, storageReady } from "./api-key.js";

const form = document.querySelector<HTMLFormElement>("#options-form")!;
const input = document.querySelector<HTMLInputElement>("#api-key")!;
const save = document.querySelector<HTMLButtonElement>("#save-btn")!;
const remove = document.querySelector<HTMLButtonElement>("#delete-btn")!;
const status = document.querySelector<HTMLParagraphElement>("#status")!;
let hasKey = false;
let storageBlocked = false;

function setStatus(message: string, kind: "ok" | "err" | "" = ""): void {
  status.textContent = message;
  status.classList.toggle("is-ok", kind === "ok");
  status.classList.toggle("is-err", kind === "err");
}

function setBusy(busy: boolean): void {
  save.disabled = busy || storageBlocked;
  remove.disabled = save.disabled || !hasKey;
}

async function initialize(): Promise<void> {
  try {
    hasKey = Boolean(await readApiKey());
    setStatus(hasKey ? "已保存 API 密钥。" : "请输入 DeepSeek API 密钥。");
  } catch (error) {
    if (error instanceof StorageProtectionError) {
      storageBlocked = true;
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
  if (!key) {
    setStatus("请输入 API 密钥。", "err");
    return;
  }

  setBusy(true);
  try {
    await storageReady;
    await chrome.storage.local.set({ [API_KEY_STORAGE]: key });
    hasKey = true;
    input.value = "";
    setStatus("已保存 API 密钥。", "ok");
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
