import { DEFAULT_MODEL, DEEPSEEK_ENDPOINT, TranslationClient, type TranslationRequest } from "../core/translation.js";
import { isTranslationTarget } from "../core/translation-targets.js";
import { decideParagraphTranslation } from "../core/paragraph-language.js";
import { readApiKey, readBrowserSettings, StorageProtectionError, type BrowserTranslationSettings } from "./api-key.js";
import { MAX_SOURCE_LENGTH } from "./limits.js";

const client = new TranslationClient({ deadlineMs: 25_000 });
const MAX_JOBS_PER_TAB = 4;
const jobsByTab = new Map<number, number>();

function settingsError(error: unknown): string {
  return error instanceof StorageProtectionError ? error.message : "无法读取翻译设置。";
}

async function isEnglish(text: string, assumeEnglish: boolean): Promise<boolean> {
  try {
    const result = await chrome.i18n.detectLanguage(text);
    const primary = result.languages[0];
    if (!result.isReliable || !primary || primary.language === "und" || primary.percentage < 80) return assumeEnglish;
    return primary.language === "en";
  } catch {
    return assumeEnglish;
  }
}

async function setAction(tabId: number, badge: string, title: string): Promise<void> {
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text: badge }),
    chrome.action.setTitle({ tabId, title }),
  ]).catch(() => {}); // The tab may have closed while a request was running.
}

function setTranslationActive(tabId: number): Promise<void> {
  return setAction(tabId, "译", "网页翻译已开启，点击恢复原文");
}

function pageTabId(sender: chrome.runtime.MessageSender | undefined): number | undefined {
  if (sender?.id !== chrome.runtime.id || sender.frameId !== 0 || !/^https?:\/\//.test(sender.url ?? "")) return undefined;
  return sender.tab?.id;
}

chrome.action.onClicked.addListener(async (tab) => {
  if (tab.id === undefined) return;
  const tabId = tab.id;
  if (!/^https?:\/\//.test(tab.url ?? "")) {
    await setAction(tabId, "!", "请在普通网页中开启翻译");
    return;
  }
  let settings: BrowserTranslationSettings;
  try {
    settings = await readBrowserSettings();
  } catch (error) {
    await setAction(tabId, "!", settingsError(error));
    return;
  }

  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId },
      files: ["browser/translation-cache.js", "browser/selection.js", "browser/content.js"],
    });
    // Fix the language for this page or selection so changing settings in
    // another tab cannot mix languages within an in-progress translation.
    const command: PageTranslationCommand = {
      type: "toggle-page",
      hasKey: Boolean(settings.key),
      maxSourceLength: MAX_SOURCE_LENGTH,
      targetLanguage: settings.targetLanguage,
    };
    const status: PageTranslationStatus = await chrome.tabs.sendMessage(tabId, command, {
      documentId: frame.documentId,
    });
    if (status === "on") {
      await setTranslationActive(tabId);
    } else if (status === "off" || status === "selection") {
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

chrome.runtime.onMessage.addListener((message: PageTranslationNotice, sender) => {
  if (message?.type !== "page-resumed" || sender.documentLifecycle !== "active") return;
  const tabId = pageTabId(sender);
  if (tabId !== undefined) void setTranslationActive(tabId);
});

chrome.runtime.onConnect.addListener((port) => {
  const senderTabId = pageTabId(port.sender);
  if (port.name !== "page-translation" || senderTabId === undefined) {
    port.disconnect();
    return;
  }

  const tabId = senderTabId;
  const pending = new Map<number, { request?: TranslationRequest }>();
  function reply(result: PageTranslationResult): void {
    try {
      port.postMessage(result);
    } catch {
      // The tab may have navigated before the disconnect event arrived.
    }
  }

  function removePending(id: number): { request?: TranslationRequest } | undefined {
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    const remaining = (jobsByTab.get(tabId) ?? 1) - 1;
    if (remaining > 0) jobsByTab.set(tabId, remaining);
    else jobsByTab.delete(tabId);
    return job;
  }

  function cancel(id: number): void {
    removePending(id)?.request?.cancel();
  }

  function finish(result: PageTranslationResult): void {
    if (removePending(result.id)) reply(result);
  }

  port.onDisconnect.addListener(() => {
    for (const id of pending.keys()) cancel(id);
  });

  port.onMessage.addListener(async (message: unknown) => {
    if (!message || typeof message !== "object") return;
    const job = message as PageTranslationJob;
    if (!Number.isSafeInteger(job.id) || job.id < 0) return;
    if (job.type === "cancel") {
      cancel(job.id);
      return;
    }
    // A reply frees the content script's slot. On collision, cancel the old
    // job too so both requests cannot publish a result for the same ID.
    if (pending.has(job.id)) {
      cancel(job.id);
      reply({ id: job.id, error: "收到重复的翻译请求，请重试。" });
      return;
    }
    if (job.type !== "translate" || typeof job.text !== "string" || !job.text.trim() ||
        job.text.length > MAX_SOURCE_LENGTH) {
      reply({ id: job.id, error: "段落无效或超出长度限制，请重试。" });
      return;
    }
    if (!isTranslationTarget(job.targetLanguage)) {
      reply({ id: job.id, error: "目标语种无效，请重新开启翻译。" });
      return;
    }
    const tabJobCount = jobsByTab.get(tabId) ?? 0;
    if (tabJobCount >= MAX_JOBS_PER_TAB) {
      reply({ id: job.id, error: "翻译任务较多，请重试。" });
      return;
    }

    const active: { request?: TranslationRequest } = {};
    pending.set(job.id, active);
    jobsByTab.set(tabId, tabJobCount + 1);
    // Page jobs provide DOM language metadata. Explicit selections request
    // a translation even when the source already matches the target.
    if (typeof job.sourceLanguage === "string") {
      const decision = decideParagraphTranslation(job.text, job.sourceLanguage, job.targetLanguage);
      const checkEnglish = decision === "detect-english" || decision === "verify-english-tag";
      const skipped = decision === "skip" || (checkEnglish && await isEnglish(job.text, decision === "verify-english-tag"));
      if (pending.get(job.id) !== active) return;
      if (skipped) {
        finish({ id: job.id, skipped: true });
        return;
      }
    }
    let key: string;
    try {
      key = await readApiKey();
    } catch (error) {
      if (pending.get(job.id) === active) finish({ id: job.id, error: settingsError(error) });
      return;
    }
    // A toggle or navigation can disconnect the page during the storage read.
    if (pending.get(job.id) !== active) return;
    if (!key) {
      finish({ id: job.id, error: "请在扩展设置中配置 DeepSeek API Key。" });
      return;
    }

    const request = client.start({
      endpoint: DEEPSEEK_ENDPOINT,
      model: DEFAULT_MODEL,
      key,
      targetLanguage: job.targetLanguage,
    }, job.text);
    active.request = request;
    let translation = "";
    request.onDelta = (delta) => {
      translation += delta;
    };
    request.onSucceeded = () => {
      const text = translation.trim();
      finish(text ? { id: job.id, translation: text } : { id: job.id, error: "模型没有返回译文，请重试。" });
    };
    request.onFailed = (error) => finish({ id: job.id, error });
  });
});
