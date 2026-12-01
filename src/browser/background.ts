import { DEFAULT_MODEL, DEEPSEEK_ENDPOINT, TranslationClient, type TranslationRequest } from "../core/translation.js";
import { readApiKey } from "./api-key.js";

const MAX_SOURCE_LENGTH = 6000;
const client = new TranslationClient({ deadlineMs: 25_000 });

async function setAction(tabId: number, badge: string, title: string): Promise<void> {
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text: badge }),
    chrome.action.setTitle({ tabId, title }),
  ]).catch(() => {}); // The tab may have closed while a request was running.
}

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id === undefined) return;
  const tabId = tab.id;
  if (!/^https?:\/\//.test(tab.url ?? "")) {
    await setAction(tabId, "!", "请在普通网页中开启翻译");
    return;
  }
  let hasKey: boolean;
  try {
    hasKey = Boolean(await readApiKey());
  } catch {
    await setAction(tabId, "!", "无法读取翻译设置");
    return;
  }

  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId },
      files: ["browser/content.js"],
    });
    const command: PageTranslationCommand = { type: "toggle-page", hasKey };
    const status: PageTranslationStatus = await chrome.tabs.sendMessage(tabId, command, {
      documentId: frame.documentId,
    });
    if (status === "on") {
      await setAction(tabId, "译", "网页翻译已开启，点击恢复原文");
    } else if (status === "off") {
      await setAction(tabId, "", "TransformAgent 网页翻译");
    } else if (status === "needs-key") {
      await chrome.runtime.openOptionsPage();
      await setAction(tabId, "", "配置 DeepSeek API Key 后点击翻译");
    }
  } catch {
    await setAction(tabId, "!", "此页面无法翻译，请在普通网页中重试");
  }
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") void setAction(tabId, "", "TransformAgent 网页翻译");
});

chrome.runtime.onConnect.addListener((port) => {
  const sender = port.sender;
  if (port.name !== "page-translation" || sender?.id !== chrome.runtime.id ||
      sender.frameId !== 0 || sender.tab?.id === undefined || !/^https?:\/\//.test(sender.url ?? "")) {
    port.disconnect();
    return;
  }

  const pending = new Map<number, { request?: TranslationRequest }>();
  function finish(result: PageTranslationResult): void {
    if (!pending.delete(result.id)) return;
    try {
      port.postMessage(result);
    } catch {
      // The tab may have navigated before the disconnect event arrived.
    }
  }

  port.onDisconnect.addListener(() => {
    for (const job of pending.values()) job.request?.cancel();
    pending.clear();
  });

  port.onMessage.addListener(async (message: unknown) => {
    if (!message || typeof message !== "object") return;
    const job = message as PageTranslationJob;
    if (!Number.isSafeInteger(job.id) || job.id < 0) return;
    if (job.type === "cancel") {
      pending.get(job.id)?.request?.cancel();
      pending.delete(job.id);
      return;
    }
    if (job.type !== "translate" || typeof job.text !== "string" || !job.text.trim() ||
        job.text.length > MAX_SOURCE_LENGTH || pending.has(job.id)) return;
    if (pending.size >= 4) {
      port.postMessage({ id: job.id, error: "翻译任务较多，请重试。" } satisfies PageTranslationResult);
      return;
    }

    const active: { request?: TranslationRequest } = {};
    pending.set(job.id, active);
    let key: string;
    try {
      key = await readApiKey();
    } catch {
      if (pending.get(job.id) === active) finish({ id: job.id, error: "无法读取翻译设置。" });
      return;
    }
    // A toggle or navigation can disconnect the page during the storage read.
    if (pending.get(job.id) !== active) return;
    if (!key) {
      finish({ id: job.id, error: "请在扩展设置中配置 DeepSeek API Key。" });
      return;
    }

    const request = client.start({ endpoint: DEEPSEEK_ENDPOINT, model: DEFAULT_MODEL, key }, job.text);
    active.request = request;
    let translation = "";
    request.onDelta = (delta) => {
      translation += delta;
    };
    request.onSucceeded = () => finish({ id: job.id, translation: translation.trim() });
    request.onFailed = (error) => finish({ id: job.id, error });
  });
});
