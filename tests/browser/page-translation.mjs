import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { selectionPanel } from "./selection-panel.mjs";
import {
  focusTransparentInput,
  selectAcrossVisibleInput,
  selectAcrossWidgetEditor,
  selectBesideNativeControls,
  selectReadOnlyWidget,
  selectWithinWidgetEditor,
} from "./selection-fixtures.mjs";

const extension = fileURLToPath(new URL("../../dist/browser-extension", import.meta.url));
const translated = "[data-transformagent-translation]";
const selectedWord = "paragraph";
const sharedSource = "A delayed translation shared by two visible paragraphs.";
const chineseSource = "这段文字已经是简体中文。";
const inputTypes = ["text", "password", "email", "number", "date"];
const editableMessage = "输入框中的文字不能用划词翻译。";
const capacityPrefix = "Capacity fixture paragraph ";
const messages = {
  lead: "Read the original release notes.",
  failure: "This paragraph can be retried.",
  whitespace: "This empty response can be retried.",
  below: "This paragraph starts below the viewport.",
  changed: "This paragraph was updated.",
  appended: "This paragraph was added.",
};
const html = [
  "<!doctype html>",
  '<meta charset="utf-8">',
  "<nav><p>Navigation tools</p></nav>",
  '<main lang="en">',
  '<p id="lead">Read the original <a href="/notes">release notes</a>.<span style="display:none">Hidden text</span></p>',
  '<p id="lead-copy">' + messages.lead + "</p>",
  '<p id="chinese" lang="zh-CN">' + chineseSource + "</p>",
  '<form><p id="form-help">Account preferences</p>' +
    inputTypes.map((type) => '<input id="field-' + type + '" type="' + type + '">').join("") + "</form>",
  '<div id="editable" contenteditable>Draft text in an editable area.</div>',
  '<div id="role-editor" role="textbox" tabindex="0">Text in an ARIA editor.</div>',
  '<div id="search-editor" role="searchbox" tabindex="0">Text in a search editor.</div>',
  '<p id="failure">' + messages.failure + "</p>",
  '<p id="whitespace">' + messages.whitespace + "</p>",
  '<div style="height:1800px"></div>',
  '<p id="below">' + messages.below + "</p>",
  "</main>",
].join("\n");

function serveFixture(_request, response) {
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(html);
}
const server = createServer(serveFixture);
const historyDestination = createServer(serveFixture);
async function waitForText(locator, text) {
  await locator.filter({ hasText: text }).waitFor({ timeout: 12_000 });
  assert.equal(await locator.textContent(), text);
}

const selectText = (page, selector, text) => page.locator(selector).evaluate((element, value) => {
  if (element.isContentEditable || element.matches("[role~='textbox'],[role~='searchbox']")) element.focus();
  else document.activeElement?.blur();
  const node = element.firstChild;
  const start = node.textContent.indexOf(value);
  const range = new Range();
  range.setStart(node, start);
  range.setEnd(node, start + value.length);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}, text);

let context;
const capacityRequests = Promise.withResolvers();
const sharedRequested = Promise.withResolvers();
const sharedResponse = Promise.withResolvers();
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    ignoreDefaultArgs: ["--disable-back-forward-cache"],
    args: [
      "--enable-unsafe-extension-debugging",
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  });
  const worker = context.serviceWorkers()[0] ??
    await context.waitForEvent("serviceworker", { timeout: 10_000 });
  const extensionId = new URL(worker.url()).host;
  const optionsUrl = "chrome-extension://" + extensionId + "/browser/options.html";

  const calls = [];
  await context.route("https://api.deepseek.com/**", async (route) => {
    const request = route.request();
    const body = request.postDataJSON();
    const source = body.messages.find(({ role }) => role === "user").content;
    if (source.startsWith(capacityPrefix)) {
      await capacityRequests.promise;
      await route.abort().catch(() => {});
      return;
    }
    const instruction = body.messages.find(({ role }) => role === "system").content;
    calls.push({
      source,
      model: body.model,
      method: request.method(),
      target: /^Translate the source into natural ([^.]+)\./.exec(instruction)?.[1],
      // Record only a boolean so the fixture key is never exposed by logs.
      hasAuthorization: request.headers()["authorization"] === "Bearer browser-fixture-key",
    });
    const attempt = calls.filter((item) => item.source === source).length;
    if (source === sharedSource) {
      sharedRequested.resolve();
      await sharedResponse.promise;
    }
    if ((source === messages.failure || source === selectedWord) && attempt === 1) {
      await route.fulfill({ status: 429 });
      return;
    }
    if (source === messages.whitespace && attempt === 1) {
      const blank = { choices: [{ delta: { content: "  \t" } }] };
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: "data: " + JSON.stringify(blank) + "\n\ndata: [DONE]\n\n",
      });
      return;
    }
    // Markup in a model output must appear as text.
    const payload = { choices: [{ delta: { content: "译文 <b>" + source + "</b>" } }] };
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body: "data: " + JSON.stringify(payload) + "\n\ndata: [DONE]\n\n",
    });
  });
  const page = await context.newPage();
  await page.goto("http://127.0.0.1:" + server.address().port);
  const browserSession = await context.browser().newBrowserCDPSession();
  const { targetInfos } = await browserSession.send("Target.getTargets", { filter: [{ type: "tab" }] });
  const tab = targetInfos.find(({ url }) => url === page.url());
  assert.ok(tab, "the synthetic page has a browser tab target");
  const toggle = () => browserSession.send("Extensions.triggerAction", { id: extensionId, targetId: tab.targetId });

  const settingsOpened = context.waitForEvent("page", { timeout: 10_000 });
  await toggle();
  const options = await settingsOpened;
  await options.waitForURL(optionsUrl);
  assert.equal(calls.length, 0);
  const binding = await worker.evaluate(async () =>
    (await chrome.commands.getAll()).find(({ name }) => name === "_execute_action")?.shortcut);
  assert.equal(binding, process.platform === "darwin" ? "Command+Shift+Y" : "Ctrl+Shift+Y");
  await waitForText(options.locator("#shortcut-status"), binding);
  const shortcutSettingsOpened = context.waitForEvent("page", { timeout: 10_000 });
  await options.getByRole("button", { name: "管理快捷键" }).click();
  const shortcutSettings = await shortcutSettingsOpened;
  await shortcutSettings.waitForURL((url) => url.protocol === "chrome:" && url.hostname === "extensions" &&
    url.pathname.replace(/\/$/, "") === "/shortcuts");
  await shortcutSettings.close();
  await options.getByLabel("目标语种").selectOption("ko");
  await options.locator("#save-btn").click();
  await waitForText(options.locator("#status"), "已保存目标语种。请配置 DeepSeek API 密钥。");
  assert.equal(await options.locator("#status.is-ok").count(), 0);
  await options.getByLabel("目标语种").selectOption("zh-CN");
  await options.locator("#api-key").fill("browser-fixture-key");
  await options.locator("#save-btn").click();
  await waitForText(options.locator("#status"), "已保存 API 密钥。");
  assert.equal(await options.locator("#api-key").inputValue(), "");
  await options.close();

  const unassignedOptions = await context.newPage();
  await unassignedOptions.addInitScript(() => {
    if (location.protocol === "chrome-extension:") {
      chrome.commands.getAll = async () => [{ name: "_execute_action", shortcut: "" }];
    }
  });
  await unassignedOptions.goto(optionsUrl);
  await waitForText(unassignedOptions.locator("#shortcut-status"), "当前未绑定快捷键。");
  await unassignedOptions.close();

  await toggle();
  const translationAt = (id) => page.locator("#" + id + " > " + translated);
  const resultFor = (source) => "译文 <b>" + source + "</b>";
  await waitForText(translationAt("lead"), resultFor(messages.lead));
  await waitForText(translationAt("lead-copy"), resultFor(messages.lead));
  assert.equal(calls.filter(({ source }) => source === messages.lead).length, 1);
  assert.equal(await translationAt("lead").locator("b").count(), 0);
  assert.equal(await page.locator("#lead a").getAttribute("href"), "/notes");

  // Exercise both the trusted worker and the extension's actual isolated
  // content world. Return a boolean so the saved value never leaves either.
  assert.equal(await worker.evaluate(async () => {
    const settings = await chrome.storage.local.get("deepSeekApiKey");
    return typeof settings.deepSeekApiKey === "string";
  }), true, "trusted worker can read the saved key");
  const tabId = await worker.evaluate(async (url) =>
    (await chrome.tabs.query({})).find((candidate) => candidate.url === url)?.id, page.url());
  assert.ok(Number.isInteger(tabId), "the extension has access to the synthetic tab");
  const readableInIsolatedWorld = await worker.evaluate(async (tabId) => {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: async () => {
        try {
          const settings = await chrome.storage.local.get("deepSeekApiKey");
          return typeof settings.deepSeekApiKey === "string";
        } catch {
          return false;
        }
      },
    });
    return result.result;
  }, tabId);
  assert.equal(readableInIsolatedWorld, false, "content script cannot read the saved key");

  const retry = translationAt("failure").getByRole("button", { name: "翻译失败 · 重试" });
  const whitespaceRetry = translationAt("whitespace").getByRole("button", { name: "翻译失败 · 重试" });
  await retry.waitFor({ timeout: 12_000 });
  await whitespaceRetry.waitFor({ timeout: 12_000 });
  assert.match(await whitespaceRetry.getAttribute("title"), /没有返回译文/);
  assert.deepEqual(calls.map(({ source }) => source).sort(),
    [messages.failure, messages.lead, messages.whitespace].sort());
  await retry.evaluate((button) => button.click());
  assert.equal(await retry.count(), 1, "a script-generated click cannot consume the retry button");
  assert.equal(calls.filter(({ source }) => source === messages.failure).length, 1);
  await retry.click();
  await waitForText(translationAt("failure"), resultFor(messages.failure));
  await whitespaceRetry.click();
  await waitForText(translationAt("whitespace"), resultFor(messages.whitespace));

  const invalidJobReplies = await worker.evaluate(async (tabId) => {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: async () => {
        const port = chrome.runtime.connect({ name: "page-translation" });
        const replies = [];
        try {
          return await new Promise((resolve) => {
            const timeout = setTimeout(() => resolve(replies), 3000);
            port.onMessage.addListener(({ id, error }) => {
              if (typeof error !== "string" || !error) return;
              replies.push(id);
              if (replies.length !== 3) return;
              clearTimeout(timeout);
              resolve(replies.sort());
            });
            port.postMessage({ type: "translate", id: 1, text: "   ", targetLanguage: "zh-CN" });
            port.postMessage({ type: "translate", id: 2, text: "x".repeat(6001), targetLanguage: "zh-CN" });
            port.postMessage({ type: "translate", id: 3, text: "Unexpected target", targetLanguage: "unknown" });
          });
        } finally {
          port.disconnect();
        }
      },
    });
    return result.result;
  }, tabId);
  assert.deepEqual(invalidJobReplies, [1, 2, 3], "invalid jobs with IDs must receive clear failures");

  await page.locator("#below").scrollIntoViewIfNeeded();
  await waitForText(translationAt("below"), resultFor(messages.below));
  await page.evaluate(({ changed, appended }) => {
    document.querySelector("#lead").textContent = changed;
    const paragraph = document.createElement("p");
    paragraph.id = "appended";
    paragraph.textContent = appended;
    document.querySelector("main").prepend(paragraph);
    window.scrollTo(0, 0);
  }, messages);
  await waitForText(translationAt("lead"), resultFor(messages.changed));
  await waitForText(translationAt("appended"), resultFor(messages.appended));
  assert.equal(await page.locator("nav " + translated + ", form " + translated + ", #chinese " + translated).count(), 0);

  await page.evaluate(() => document.body.append(document.querySelector("#below")));
  await translationAt("below").waitFor({ state: "detached", timeout: 12_000 });

  await selectText(page, "#lead", selectedWord);
  await toggle();
  await page.locator(translated).first().waitFor({ state: "detached", timeout: 12_000 });
  assert.equal(await page.locator("[data-transformagent-selection]").count(), 0);
  assert.equal(await page.locator("#lead").textContent(), messages.changed);
  assert.equal(await page.locator("#below").textContent(), messages.below);

  // Hold the mock provider's responses while five separate client ports
  // ask for a slot from the same tab. The extra job must be rejected.
  const capacityError = await worker.evaluate(async ({ tabId, prefix }) => {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [prefix],
      func: async (prefix) => {
        const ports = Array.from({ length: 5 }, () => chrome.runtime.connect({ name: "page-translation" }));
        try {
          return await new Promise((resolve) => {
            const timeout = setTimeout(() => resolve(null), 3000);
            for (const [index, port] of ports.entries()) {
              port.onMessage.addListener(({ error }) => {
                clearTimeout(timeout);
                resolve(error);
              });
              port.postMessage({ type: "translate", id: 0, text: prefix + index, targetLanguage: "zh-CN" });
            }
          });
        } finally {
          for (const port of ports) port.disconnect();
        }
      },
    });
    return result.result;
  }, { tabId, prefix: capacityPrefix });
  capacityRequests.resolve();
  assert.equal(capacityError, "翻译任务较多，请重试。");

  const panel = selectionPanel(page, worker, tabId);
  const beforeSelection = calls.length;
  await selectText(page, "#lead", selectedWord);
  await toggle();
  const initial = await panel.waitForText("翻译服务限流或额度不足，请稍后重试。");
  assert.equal(initial.title, "划词翻译");
  assert.equal(initial.original, selectedWord);
  assert.equal(await page.locator("[data-transformagent-selection]").evaluate((host) => host.shadowRoot), null);
  await panel.click("retry");
  const success = await panel.waitForText(resultFor(selectedWord));
  assert.equal(success.hasHtml, false);
  assert.deepEqual(calls.slice(beforeSelection).map(({ source }) => source), [selectedWord, selectedWord]);
  await page.keyboard.press("Escape");
  await panel.waitForClosed();

  const beforeCachedSelection = calls.length;
  await selectText(page, "#lead", selectedWord);
  await toggle();
  await panel.waitForText(resultFor(selectedWord));
  assert.equal(calls.length, beforeCachedSelection);
  await page.keyboard.press("Escape");
  await panel.waitForClosed();

  const beforeEditable = calls.length;
  async function expectEditableBlocked() {
    await toggle();
    assert.equal((await panel.waitForText(editableMessage)).original, "");
    await page.keyboard.press("Escape");
    await panel.waitForClosed();
  }

  for (const type of inputTypes) {
    const field = page.locator("#field-" + type);
    const value = { email: "fixture@example.com", number: "17", date: "2026-01-02" }[type] ?? "private fixture";
    await field.fill(value);
    await field.focus();
    if (type === "text" || type === "password") await field.evaluate((input) => input.select());
    await expectEditableBlocked();
  }
  for (const mode of ["open", "closed"]) {
    await page.evaluate((mode) => {
      const host = document.createElement("div");
      const root = host.attachShadow({ mode });
      const field = document.createElement("input");
      field.value = "Private content in a component";
      root.append(field);
      document.body.append(host);
      field.focus();
      field.select();
    }, mode);
    await expectEditableBlocked();
  }

  await selectText(page, "#editable", "Draft text");
  await expectEditableBlocked();
  await selectText(page, "#role-editor", "Text in");
  await expectEditableBlocked();
  await selectText(page, "#search-editor", "Text in");
  await expectEditableBlocked();
  await page.evaluate(() => { document.designMode = "on"; });
  await expectEditableBlocked();
  await page.evaluate(() => { document.designMode = "off"; });

  async function expectRangeEditorBlocked() {
    const state = await page.evaluate(() => ({
      designMode: document.designMode,
      focusedEditor: Boolean(document.activeElement?.matches("input,textarea,select,[role~='textbox'],[role~='searchbox']")),
      hasText: Boolean(window.getSelection()?.toString().trim()),
    }));
    // Neither of the earlier editor checks should explain these outcomes.
    assert.deepEqual(state, { designMode: "off", focusedEditor: false, hasText: true });
    await expectEditableBlocked();
  }

  for (const select of [selectAcrossWidgetEditor, selectWithinWidgetEditor, selectAcrossVisibleInput]) {
    await select(page);
    await expectRangeEditorBlocked();
  }

  const crossesRoots = await page.evaluate(() => {
    document.activeElement?.blur();
    const start = document.createTextNode("Text outside the component. ");
    const host = document.createElement("span");
    const shadow = host.attachShadow({ mode: "closed" });
    const field = document.createElement("input");
    const end = document.createTextNode("Text inside the component.");
    shadow.append(field, end);
    document.body.append(start, host);
    const selection = window.getSelection();
    selection.setBaseAndExtent(start, 0, end, end.length);
    const [range] = selection.getComposedRanges({ shadowRoots: [shadow] });
    return range.startContainer.getRootNode() === document && range.endContainer.getRootNode() === shadow;
  });
  assert.equal(crossesRoots, true, "the fixture really selects across DOM roots");
  await expectRangeEditorBlocked();

  assert.equal(await focusTransparentInput(page), true);
  await expectEditableBlocked();

  await page.evaluate(() => {
    document.activeElement?.blur();
    const range = new Range();
    range.setStart(document.querySelector("#lead").firstChild, 0);
    range.setEnd(document.querySelector("#editable").firstChild, 5);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await expectEditableBlocked();

  const oversized = "x".repeat(6001);
  await page.evaluate((text) => {
    const long = document.createElement("p");
    long.id = "long-selection";
    long.textContent = text;
    document.body.prepend(long);
  }, oversized);
  await selectText(page, "#long-selection", oversized);
  await toggle();
  await panel.waitForText("选区超过 6000 字符，请分段选择。");
  await panel.click("close");
  await panel.waitForClosed();
  await page.locator("#long-selection").evaluate((element) => element.remove());
  assert.equal(calls.length, beforeEditable);

  async function expectSelectedTranslation(text) {
    const before = calls.length;
    await toggle();
    assert.equal((await panel.waitForText(resultFor(text))).original, text);
    assert.deepEqual(calls.slice(before).map(({ source }) => source), [text]);
    await page.keyboard.press("Escape");
    await panel.waitForClosed();
  }

  const checkboxText = "Read the checkbox instructions.";
  await selectBesideNativeControls(page, checkboxText);
  await expectSelectedTranslation(checkboxText);
  for (const mode of ["open", "closed"]) {
    const text = "Read-only text inside an " + mode + " component.";
    await selectReadOnlyWidget(page, mode, text);
    await expectSelectedTranslation(text);
  }

  const formText = "Account preferences";
  await selectText(page, "#form-help", formText);
  await toggle();
  assert.equal((await panel.waitForText(resultFor(formText))).original, formText);
  await toggle();
  await panel.waitForClosed();
  assert.equal(await page.locator(translated).count(), 0);

  await page.locator("#lead").scrollIntoViewIfNeeded();
  await selectText(page, "#lead", " ");
  await toggle();
  await waitForText(translationAt("lead"), resultFor(messages.changed));
  assert.equal(await page.locator("[data-transformagent-selection]").count(), 0);
  await toggle();
  await page.locator(translated).first().waitFor({ state: "detached", timeout: 12_000 });

  assert.ok(calls.every(({ target }) => target === "Simplified Chinese"));

  async function saveLanguage(code) {
    const preferences = await context.newPage();
    await preferences.goto(optionsUrl);
    const picker = preferences.getByLabel("目标语种");
    await picker.selectOption(code);
    assert.equal(await preferences.locator("#api-key").inputValue(), "");
    await preferences.locator("#save-btn").click();
    await waitForText(preferences.locator("#status"), "已保存翻译设置。");
    await preferences.reload();
    await waitForText(preferences.locator("#status"), "已保存 API 密钥。");
    assert.equal(await picker.inputValue(), code);
    await preferences.close();
  }

  await page.evaluate(() => {
    window.getSelection()?.removeAllRanges();
    document.activeElement?.blur();
  });
  await saveLanguage("ja");
  const beforeJapanese = calls.length;
  await toggle();
  await waitForText(translationAt("chinese"), resultFor(chineseSource));
  assert.equal(await translationAt("chinese").getAttribute("lang"), "ja");

  await saveLanguage("en");
  const laterSource = "A paragraph loaded after the language setting was changed.";
  await page.evaluate((source) => {
    const element = document.createElement("p");
    element.id = "language-later";
    element.textContent = source;
    document.querySelector("main").prepend(element);
    window.scrollTo(0, 0);
  }, laterSource);
  await waitForText(translationAt("language-later"), resultFor(laterSource));
  assert.ok(calls.slice(beforeJapanese).every(({ target }) => target === "Japanese"));
  await toggle();
  await page.locator(translated).first().waitFor({ state: "detached", timeout: 12_000 });

  const beforeEnglish = calls.length;
  await toggle();
  await waitForText(translationAt("chinese"), resultFor(chineseSource));
  assert.equal(await translationAt("chinese").getAttribute("lang"), "en");
  assert.deepEqual(calls.slice(beforeEnglish).map(({ target, source }) => [target, source]), [["English", chineseSource]]);
  await toggle();
  await page.locator(translated).first().waitFor({ state: "detached", timeout: 12_000 });

  const chineseSelection = "简体中文";
  await selectText(page, "#chinese", chineseSelection);
  await toggle();
  assert.equal((await panel.waitForText(resultFor(chineseSelection))).lang, "en");
  assert.equal(calls.at(-1).target, "English");
  assert.equal(calls.at(-1).source, chineseSelection);
  await page.keyboard.press("Escape");
  await panel.waitForClosed();

  const unreadableSettings = await context.newPage();
  await unreadableSettings.addInitScript(() => {
    if (location.protocol === "chrome-extension:") {
      chrome.storage.local.get = async () => { throw new Error("Synthetic settings read error"); };
    }
  });
  await unreadableSettings.goto(optionsUrl);
  await waitForText(unreadableSettings.locator("#status"), "无法读取设置，请重新打开此页。");
  assert.ok(await unreadableSettings.locator("#save-btn").isDisabled());
  assert.ok(await unreadableSettings.getByLabel("目标语种").isDisabled());
  await unreadableSettings.locator("form").evaluate((form) => form.requestSubmit());
  await unreadableSettings.close();
  assert.equal(await worker.evaluate(async () => (await chrome.storage.local.get("targetLanguage")).targetLanguage), "en");

  const replaceParagraphs = (paragraphs) => page.evaluate((paragraphs) => {
    document.documentElement.removeAttribute("lang");
    window.getSelection()?.removeAllRanges();
    const main = document.createElement("main");
    for (const { id, text, lang } of paragraphs) {
      const paragraph = document.createElement("p");
      paragraph.id = id;
      paragraph.textContent = text;
      if (lang) paragraph.lang = lang;
      main.append(paragraph);
    }
    document.body.replaceChildren(main);
  }, paragraphs);
  const stopPageTranslation = async () => {
    await toggle();
    await page.locator(translated).first().waitFor({ state: "detached", timeout: 12_000 });
  };

  // A mounted route can be hidden while another main landmark is visible.
  const previousSource = "阅读原来的帮助页。";
  const currentSource = "请在导入前检查格式。";
  const fallbackSource = "这段文章在窄屏显示。";
  const routeStyle = await page.addStyleTag({ content: `
    #current-route { display: contents; }
    @media (max-width: 800px) {
      #current-route { display: none; }
    }
  ` });
  await page.evaluate(({ previous, current, fallback }) => {
    document.body.innerHTML = [
      '<main id="previous-route" lang="zh-CN" hidden><p id="previous-copy">' + previous + "</p></main>",
      '<main id="current-route" lang="zh-CN"><p id="current-copy">' + current + "</p></main>",
      '<article lang="zh-CN"><p id="outside-copy">' + fallback + "</p></article>",
    ].join("");
    window.getSelection()?.removeAllRanges();
    document.activeElement?.blur();
  }, { previous: previousSource, current: currentSource, fallback: fallbackSource });
  const showRoute = (id) => page.evaluate((visibleId) => {
    for (const landmark of document.querySelectorAll("body > main")) {
      landmark.hidden = landmark.id !== visibleId;
    }
  }, id);
  const beforeHiddenRoutes = calls.length;
  await toggle();
  await translationAt("current-copy").waitFor({ timeout: 12_000 });
  await waitForText(translationAt("current-copy"), resultFor(currentSource));
  assert.equal(await translationAt("previous-copy").count(), 0);
  await showRoute("previous-route");
  await translationAt("current-copy").waitFor({ state: "detached", timeout: 12_000 });
  await waitForText(translationAt("previous-copy"), resultFor(previousSource));
  await showRoute("current-route");
  await translationAt("previous-copy").waitFor({ state: "detached", timeout: 12_000 });
  await waitForText(translationAt("current-copy"), resultFor(currentSource));
  assert.equal(await translationAt("outside-copy").count(), 0);
  const viewport = page.viewportSize();
  assert.ok(viewport && viewport.width > 800);
  await page.setViewportSize({ ...viewport, width: 800 });
  await waitForText(translationAt("outside-copy"), resultFor(fallbackSource));
  await translationAt("current-copy").waitFor({ state: "detached", timeout: 12_000 });
  await page.setViewportSize(viewport);
  await translationAt("outside-copy").waitFor({ state: "detached", timeout: 12_000 });
  await waitForText(translationAt("current-copy"), resultFor(currentSource));
  await stopPageTranslation();
  await routeStyle.evaluate((style) => style.remove());
  assert.deepEqual(calls.slice(beforeHiddenRoutes).map(({ target, source }) => [target, source]),
    [["English", currentSource], ["English", previousSource], ["English", fallbackSource]]);

  const english = "The town library opens at eight every morning. Readers can borrow books, reserve a quiet table, and ask the librarians for research help.";
  const spanish = "La biblioteca del barrio abre temprano cada mañana. Los lectores pueden pedir libros prestados, reservar una mesa y hablar con los bibliotecarios.";
  await replaceParagraphs([{ id: "untagged-en", text: english }, { id: "untagged-es", text: spanish }]);
  const beforeUntagged = calls.length;
  await toggle();
  await waitForText(translationAt("untagged-es"), resultFor(spanish));
  assert.equal(await translationAt("untagged-en").count(), 0);
  await stopPageTranslation();
  assert.deepEqual(calls.slice(beforeUntagged).map(({ source }) => source), [spanish]);

  // The same Spanish text must translate when it inherits an English page tag.
  await saveLanguage("en");
  await replaceParagraphs([
    { id: "inherited-en", text: english },
    { id: "inherited-es", text: spanish },
    { id: "inherited-short", text: "OK" },
  ]);
  await page.evaluate(() => { document.querySelector("main").lang = "en"; });
  const beforeInherited = calls.length;
  await toggle();
  await translationAt("inherited-es").waitFor({ timeout: 12_000 });
  await waitForText(translationAt("inherited-es"), resultFor(spanish));
  assert.equal(await translationAt("inherited-en").count(), 0);
  assert.equal(await translationAt("inherited-short").count(), 0);
  await stopPageTranslation();
  assert.deepEqual(calls.slice(beforeInherited).map(({ target, source }) => [target, source]),
    [["English", spanish]]);

  for (const [target, source, already] of [
    ["ja", "An English paragraph mentions あ and 字 as examples in this sentence.", "React コンポーネントの useState hook の使い方"],
    ["ko", "The character 한 appears once in this otherwise English sentence.", "React 컴포넌트에서 useState hook 사용법"],
  ]) {
    await saveLanguage(target);
    await replaceParagraphs([{ id: "mixed", text: source, lang: target }, { id: "already", text: already, lang: target }]);
    const beforeMixed = calls.length;
    await toggle();
    await waitForText(translationAt("mixed"), resultFor(source));
    assert.equal(await translationAt("already").count(), 0);
    await stopPageTranslation();
    assert.deepEqual(calls.slice(beforeMixed).map(({ source }) => source), [source]);
  }

  const chineseParagraphs = [
    { id: "simplified", text: "这一段文字使用简体中文。", lang: "zh-Hans" },
    { id: "traditional", text: "這一段文字使用繁體中文。", lang: "zh-Hant" },
    { id: "untagged-han", text: "这段汉字正文没有标注语种。" },
    { id: "untagged-ja-news", text: "日本銀行が金融政策決定会合で利上げを決定" },
    { id: "untagged-ja-title", text: "東京都知事選挙の結果発表" },
  ];
  for (const [target, chineseIds] of [["zh-CN", ["traditional"]], ["zh-TW", ["simplified", "untagged-han"]]]) {
    const wantedIds = [...chineseIds, "untagged-ja-news", "untagged-ja-title"];
    await saveLanguage(target);
    await replaceParagraphs(chineseParagraphs);
    const beforeChinese = calls.length;
    await toggle();
    for (const { id, text } of chineseParagraphs.filter(({ id }) => wantedIds.includes(id))) {
      await waitForText(translationAt(id), resultFor(text));
    }
    await stopPageTranslation();
    assert.deepEqual(calls.slice(beforeChinese).map(({ source }) => source).sort(),
      chineseParagraphs.filter(({ id }) => wantedIds.includes(id)).map(({ text }) => text).sort());
  }

  await replaceParagraphs([{ id: "shared-first", text: sharedSource }, { id: "shared-second", text: sharedSource }]);
  await toggle();
  const sharedTimeout = setTimeout(() => sharedRequested.reject(new Error("The shared fixture was not requested")), 12_000);
  try {
    await sharedRequested.promise;
  } finally {
    clearTimeout(sharedTimeout);
  }
  const duringShared = "Another paragraph appears while the shared request is in flight.";
  await page.evaluate((text) => {
    document.querySelector("#shared-first").remove();
    const marker = document.createElement("p");
    marker.id = "shared-marker";
    marker.textContent = text;
    document.querySelector("main").append(marker);
  }, duringShared);
  await waitForText(translationAt("shared-marker"), resultFor(duringShared));
  sharedResponse.resolve();
  await waitForText(translationAt("shared-second"), resultFor(sharedSource));
  assert.equal(calls.filter(({ source }) => source === sharedSource).length, 1);
  await stopPageTranslation();
  const beforeCachedPage = calls.length;
  await toggle();
  await waitForText(translationAt("shared-second"), resultFor(sharedSource));
  await waitForText(translationAt("shared-marker"), resultFor(duringShared));
  assert.equal(calls.length, beforeCachedPage);
  await stopPageTranslation();

  await saveLanguage("en");
  const beforeReload = calls.length;
  await page.reload();
  await selectText(page, "#chinese", chineseSelection);
  await toggle();
  await panel.waitForText(resultFor(chineseSelection));
  assert.deepEqual(calls.slice(beforeReload).map(({ target, source }) => [target, source]), [["English", chineseSelection]]);
  await page.keyboard.press("Escape");
  await panel.waitForClosed();

  const limits = await worker.evaluate(async (tabId) => {
    const [probe] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        const cache = globalThis.transformAgentTranslationCache;
        for (let index = 0; index < 96; index++) cache.set("fixture-" + index, "small");
        cache.get("fixture-0");
        cache.set("new-entry", "small");
        const lru = cache.get("fixture-1") === undefined && cache.get("fixture-0") === "small";
        cache.set("large-first", "x".repeat(64_000));
        cache.set("large-second", "y".repeat(64_000));
        const unitBudget = cache.get("large-first") === undefined && cache.get("large-second")?.length === 64_000;
        cache.set("oversized", "z".repeat(128_000));
        return { lru, unitBudget, oversizedDropped: cache.get("oversized") === undefined };
      },
    });
    return probe.result;
  }, tabId);
  assert.deepEqual(limits, { lru: true, unitBudget: true, oversizedDropped: true });

  await saveLanguage("zh-CN");
  const listSources = {
    "nested-parent": "Read the setup guide.",
    "nested-child": "Install the package.",
    "nested-leaf": "Choose a local directory.",
    "wrapped-paragraph": "Review the defaults.",
    "wrapped-child": "Keep the current setting.",
    "wrapped-list-label": "Read the deployment guide.",
    "wrapped-list-child": "Keep the installer handy.",
    "trailing-parent": "Complete the check. Then restart the application.",
    "trailing-child": "Verify the port is open.",
  };
  await page.evaluate(() => {
    window.getSelection()?.removeAllRanges();
    document.activeElement?.blur();
    document.body.innerHTML = [
      '<main lang="en"><ol>',
      '<li id="nested-parent"><a href="/setup">Read the setup guide</a>.<span hidden>Hidden list draft</span>',
      '<ul id="nested-list"><li id="nested-child">Install the package.',
      '<ol id="deep-list"><li id="nested-leaf">Choose a local directory.</li></ol></li></ul></li>',
      '<li id="wrapped-parent"><p id="wrapped-paragraph">Review the defaults.</p>',
      '<ul><li id="wrapped-child">Keep the current setting.</li></ul></li>',
      '<li><div id="wrapped-list-label">Read the deployment guide.',
      '<ul id="wrapped-list"><li id="wrapped-list-child">Keep the installer handy.</li></ul></div></li>',
      '<li id="trailing-parent">Complete the check.<ul><li id="trailing-child">Verify the port is open.</li></ul>',
      'Then restart the application.</li></ol></main>',
    ].join("");
  });
  const beforeNested = calls.length;
  await toggle();
  await translationAt("nested-parent").waitFor({ timeout: 12_000 });
  for (const [id, source] of Object.entries(listSources)) {
    await waitForText(translationAt(id), resultFor(source));
  }
  assert.equal(await translationAt("nested-parent").evaluate((output) => output.nextSibling?.id), "nested-list");
  assert.equal(await translationAt("nested-child").evaluate((output) => output.nextSibling?.id), "deep-list");
  assert.equal(await translationAt("wrapped-parent").count(), 0);
  assert.equal(await translationAt("wrapped-list-label").evaluate((output) => output.nextSibling?.id), "wrapped-list");
  assert.equal(await translationAt("trailing-parent").evaluate((output) => output.previousSibling?.nodeValue),
    "Then restart the application.");

  const addedItem = "Download the latest archive.";
  await page.locator("#nested-list").evaluate((list, source) => {
    const additional = document.createElement("ol");
    additional.id = "added-list";
    const item = document.createElement("li");
    item.id = "added-list-item";
    item.textContent = source;
    additional.append(item);
    list.before(additional);
  }, addedItem);
  await waitForText(translationAt("added-list-item"), resultFor(addedItem));
  assert.equal(await translationAt("nested-parent").evaluate((output) => output.nextSibling?.id), "added-list");
  await stopPageTranslation();
  assert.equal(await page.locator("#nested-parent > a").getAttribute("href"), "/setup");
  assert.equal(await page.locator("#nested-parent > #nested-list > #nested-child > #deep-list > #nested-leaf").count(), 1);
  assert.deepEqual(calls.slice(beforeNested).map(({ source }) => source).sort(),
    [...Object.values(listSources), addedItem].sort());

  const beforeCachedList = calls.length;
  await toggle();
  await waitForText(translationAt("nested-parent"), resultFor(listSources["nested-parent"]));
  await waitForText(translationAt("added-list-item"), resultFor(addedItem));
  assert.equal(await translationAt("nested-parent").evaluate((output) => output.nextSibling?.id), "added-list");
  await stopPageTranslation();
  assert.equal(calls.length, beforeCachedList);

  assert.ok(calls.every(({ method, model, hasAuthorization }) =>
    method === "POST" && model === "deepseek-flash" && hasAuthorization));

  // BFCache restore must preserve the enabled state and its translations.
  await saveLanguage("en");
  const beforeBackForward = calls.length;
  const backForwardSource = "返回本页后继续阅读这段正文。";
  const waitForHistoryRestore = (count) => page.waitForFunction((expected) =>
    window.__backForwardRestores === expected, count, { timeout: 12_000 });
  const translationBadge = (expected) => worker.evaluate(async ({ tabId, expected }) => {
    const deadline = Date.now() + 5_000;
    let badge = await chrome.action.getBadgeText({ tabId });
    while (badge !== expected && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      badge = await chrome.action.getBadgeText({ tabId });
    }
    return badge;
  }, { tabId, expected });
  await replaceParagraphs([{ id: "back-forward", text: backForwardSource, lang: "zh-CN" }]);
  await page.evaluate(() => {
    const spacer = document.createElement("div");
    spacer.style.height = "1800px";
    document.querySelector("main").prepend(spacer);
    window.__backForwardRestores = 0;
    window.addEventListener("pageshow", (event) => {
      if (event.isTrusted && event.persisted) window.__backForwardRestores++;
    });
  });
  await toggle();
  await page.locator("#back-forward").scrollIntoViewIfNeeded();
  await waitForText(translationAt("back-forward"), resultFor(backForwardSource));
  assert.equal(await translationAt("back-forward").getAttribute("lang"), "en");
  const evicted = await worker.evaluate(async ({ tabId, source }) => {
    const [probe] = await chrome.scripting.executeScript({
      target: { tabId },
      args: [source],
      func: (source) => {
        const cache = globalThis.transformAgentTranslationCache;
        const key = cache.key("en", source, "zh-cn");
        const wasCached = cache.get(key) !== undefined;
        // Simulate subsequent translations filling the cache on a long page.
        cache.set("newer-first", "x".repeat(64_000));
        cache.set("newer-second", "y".repeat(64_000));
        return wasCached && cache.get(key) === undefined;
      },
    });
    return probe.result;
  }, { tabId, source: backForwardSource });
  assert.equal(evicted, true, "the displayed translation has been evicted from the reuse cache");
  const readingPosition = await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight);
    return window.scrollY;
  });
  assert.ok(readingPosition > 0);
  historyDestination.listen(0, "127.0.0.1");
  await once(historyDestination, "listening");
  const nextHistoryUrl = "http://127.0.0.1:" + historyDestination.address().port;
  await page.goto(nextHistoryUrl);
  assert.equal(await page.locator(translated).count(), 0);
  assert.equal(await translationBadge(""), "");
  await page.goBack({ waitUntil: "commit" });
  await waitForHistoryRestore(1);
  await translationAt("back-forward").waitFor({ timeout: 12_000 });
  await waitForText(translationAt("back-forward"), resultFor(backForwardSource));
  assert.equal(calls.length, beforeBackForward + 1, "history restore keeps the displayed translation without requesting it again");
  assert.equal(await page.evaluate(() => window.scrollY), readingPosition, "restoring translation preserves the reading position");
  assert.equal(await translationBadge("译"), "译");

  const outputSurvived = await translationAt("back-forward").evaluate((output) => {
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    return output.isConnected;
  });
  assert.equal(outputSurvived, true, "page scripts cannot suspend translation");

  const afterHistorySource = "恢复后新增的内容也可以继续翻译。";
  await page.evaluate((source) => {
    const paragraph = document.createElement("p");
    paragraph.id = "after-history";
    paragraph.lang = "zh-CN";
    paragraph.textContent = source;
    document.querySelector("main").append(paragraph);
  }, afterHistorySource);
  await waitForText(translationAt("after-history"), resultFor(afterHistorySource));

  await stopPageTranslation();
  await page.goForward({ waitUntil: "commit" });
  assert.equal(await page.locator(translated).count(), 0);
  await page.goBack({ waitUntil: "commit" });
  await waitForHistoryRestore(2);
  assert.equal(await page.locator(translated).count(), 0);
  assert.equal(await translationBadge(""), "");
  await toggle();
  await waitForText(translationAt("after-history"), resultFor(afterHistorySource));
  await waitForText(translationAt("back-forward"), resultFor(backForwardSource));
  await stopPageTranslation();
  assert.deepEqual(calls.slice(beforeBackForward).map(({ target, source }) => [target, source]),
    [["English", backForwardSource], ["English", afterHistorySource], ["English", backForwardSource]]);

  // GitHub-style Markdown tables keep their native cells and original markup.
  await saveLanguage("zh-CN");
  await page.evaluate(() => {
    window.getSelection()?.removeAllRanges();
    document.activeElement?.blur();
    document.body.innerHTML = [
      '<main lang="en"><article id="issue-table-fixture" class="markdown-body">',
      '<h2 id="issue-table-title">Installation resources</h2>',
      '<table id="issue-readme-table"><caption id="issue-table-caption">Deployment matrix</caption>',
      '<thead><tr><th id="issue-table-header" scope="col">Feature</th><th scope="col">#</th></tr></thead>',
      '<tbody><tr><td id="issue-table-cell" style="text-align:right">',
      '<a href="/guide"><strong>Read the install guide</strong></a> before <em>setup</em>.',
      '<span hidden>Hidden note</span></td><td id="issue-table-number" rowspan="2">42</td></tr>',
      '<tr><th id="issue-table-row-header" scope="row">Additional guides</th></tr>',
      '<tr><td id="issue-rich-cell" colspan="2">Package notes',
      '<p id="issue-cell-paragraph">Works offline after setup.</p></td></tr></tbody></table>',
      '<ul><li>Supported configurations<div id="issue-list-table-wrap"><table><tbody>',
      '<tr><td id="issue-list-cell">Choose local installation.</td></tr>',
      '</tbody></table></div></li></ul></article></main>',
    ].join("");
    window.scrollTo(0, 0);
  });
  const tableArticle = page.locator("#issue-table-fixture");
  const originalTableMarkup = await tableArticle.innerHTML();
  const beforeTable = calls.length;
  await toggle();
  await waitForText(translationAt("issue-table-title"), resultFor("Installation resources"));
  await translationAt("issue-table-header").waitFor({ timeout: 12_000 });
  const tableSources = {
    "issue-table-caption": "Deployment matrix",
    "issue-table-header": "Feature",
    "issue-table-cell": "Read the install guide before setup.",
    "issue-table-row-header": "Additional guides",
    "issue-rich-cell": "Package notes",
    "issue-cell-paragraph": "Works offline after setup.",
    "issue-list-cell": "Choose local installation.",
  };
  for (const [id, source] of Object.entries(tableSources)) {
    await waitForText(translationAt(id), resultFor(source));
  }
  const listOutput = page.locator("#issue-list-table-wrap > " + translated);
  await waitForText(listOutput, resultFor("Supported configurations"));
  assert.equal(await listOutput.evaluate((output) => output.nextElementSibling?.localName), "table");
  assert.equal(await translationAt("issue-table-number").count(), 0);
  assert.equal(await translationAt("issue-table-cell").locator("b").count(), 0);
  const preservedTableMarkup = await tableArticle.evaluate((article, selector) => {
    const copy = article.cloneNode(true);
    for (const output of copy.querySelectorAll(selector)) output.remove();
    return copy.innerHTML;
  }, translated);
  assert.equal(preservedTableMarkup, originalTableMarkup);

  const newCellText = "Keep the existing configuration.";
  await page.locator("#issue-readme-table > tbody").evaluate((body, text) => {
    const cell = body.insertRow().insertCell();
    cell.id = "issue-added-cell";
    cell.colSpan = 2;
    cell.textContent = text;
  }, newCellText);
  await waitForText(translationAt("issue-added-cell"), resultFor(newCellText));
  await stopPageTranslation();
  assert.equal(await tableArticle.locator(translated).count(), 0);
  const tableRequests = calls.slice(beforeTable);
  assert.ok(tableRequests.every(({ target }) => target === "Simplified Chinese"));
  assert.deepEqual(tableRequests.map(({ source }) => source).sort(),
    ["Installation resources", ...Object.values(tableSources), "Supported configurations", newCellText].sort());

  // Exercise the same markup on GitHub and on a regular website.
  await saveLanguage("zh-CN");
  const directoryFixture = [
    '<!doctype html><meta charset="utf-8"><main lang="en">',
    '<h2 id="folders-and-files" data-testid="screen-reader-heading">Folders and files</h2>',
    '<table id="github-directory-table" aria-labelledby="folders-and-files">',
    '<thead><tr><th id="github-directory-name-header">File name</th>',
    '<th id="github-directory-commit-header">Last commit</th></tr></thead>',
    '<tbody><tr><td id="github-directory-file"><a href="/docs">docs</a></td>',
    '<td id="github-directory-commit">Refresh the setup notes.</td></tr></tbody></table>',
    '<article class="markdown-body"><table aria-labelledby="folders-and-files"><tbody>',
    '<tr><td id="github-readme-cell">Install the project.</td></tr>',
    '</tbody></table></article></main>',
  ].join("");
  const directorySources = {
    "folders-and-files": "Folders and files",
    "github-directory-name-header": "File name",
    "github-directory-commit-header": "Last commit",
    "github-directory-file": "docs",
    "github-directory-commit": "Refresh the setup notes.",
  };
  const readmeCell = "Install the project.";
  for (const [url, translatesDirectory] of [
    ["https://github.com/transformagent-test/fixture", false],
    ["https://example.test/transformagent-fixture", true],
  ]) {
    await context.route(url, (route) => route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: directoryFixture,
    }));
    await page.goto(url);
    const beforeDirectory = calls.length;
    await toggle();
    // The README table uses the same label to exercise the Markdown boundary.
    await waitForText(translationAt("github-readme-cell"), resultFor(readmeCell));
    if (translatesDirectory) {
      for (const [id, source] of Object.entries(directorySources)) {
        await waitForText(translationAt(id), resultFor(source));
      }
    } else {
      assert.equal(await page.locator("#github-directory-table " + translated).count(), 0,
        "GitHub repository file list should stay in its original language");
      assert.equal(await translationAt("folders-and-files").count(), 0);
    }
    await stopPageTranslation();
    const expectedSources = translatesDirectory ? [readmeCell, ...Object.values(directorySources)] : [readmeCell];
    assert.deepEqual(calls.slice(beforeDirectory).map(({ source }) => source).sort(), expectedSources.sort());
  }

  // Hold the first two requests so the ordering assertion is independent of latency.
  await saveLanguage("zh-CN");
  const priorityFixture = {
    "cells": [
      "Queue fixture North",
      "Queue fixture Amber",
      "Queue fixture Delta",
      "Queue fixture Harbor"
    ],
    "visible": "Queue fixture: the quiet harbor train arrives on time."
  };
  await page.setViewportSize({ width: 1100, height: 680 });
  const priorityBounds = await page.evaluate(({ cells, visible }) => {
    document.body.innerHTML = [
      '<main lang="en"><div style="height:460px"></div>',
      '<table id="priority-prefetch" style="width:100%;table-layout:fixed"><tbody><tr>',
      ...cells.map((text, index) => '<td id="priority-cell-' + index + '" style="height:36px">' + text + "</td>"),
      '</tr></tbody></table><div style="height:155px"></div><p id="priority-visible">' + visible + "</p>",
      '<div style="height:1200px"></div></main>',
    ].join("");
    window.scrollTo(0, 600);
    return {
      tableBottom: document.querySelector("#priority-prefetch").getBoundingClientRect().bottom,
      visibleTop: document.querySelector("#priority-visible").getBoundingClientRect().top,
      viewportHeight: window.innerHeight,
    };
  }, priorityFixture);
  assert.ok(priorityBounds.tableBottom < 0 && priorityBounds.tableBottom > -240);
  assert.ok(priorityBounds.visibleTop >= 0 && priorityBounds.visibleTop < priorityBounds.viewportHeight);

  const prioritySources = new Set([priorityFixture.visible, ...priorityFixture.cells]);
  const firstWave = Promise.withResolvers();
  const releaseWave = Promise.withResolvers();
  const received = [];
  const endpoint = "https://api.deepseek.com/**";
  const holdPriorityRequest = async (route) => {
    const source = route.request().postDataJSON().messages.find(({ role }) => role === "user").content;
    if (prioritySources.has(source)) {
      received.push(source);
      if (received.length === 2) firstWave.resolve(received.slice());
      await releaseWave.promise;
    }
    await route.fallback();
  };
  await context.route(endpoint, holdPriorityRequest);
  const beforePriority = calls.length;
  const priorityTimeout = setTimeout(() => firstWave.reject(new Error("Initial viewport requests did not arrive")), 12_000);
  try {
    const [, firstSources] = await Promise.all([toggle(), firstWave.promise]);
    assert.ok(firstSources.includes(priorityFixture.visible), "Visible text should start in the first translation wave");
    releaseWave.resolve();
    await waitForText(translationAt("priority-visible"), resultFor(priorityFixture.visible));
    for (const [index, source] of priorityFixture.cells.entries()) {
      await waitForText(translationAt("priority-cell-" + index), resultFor(source));
    }
    await stopPageTranslation();
    assert.deepEqual(calls.slice(beforePriority).map(({ source }) => source).sort(), [...prioritySources].sort());
  } finally {
    clearTimeout(priorityTimeout);
    releaseWave.resolve();
    await context.unroute(endpoint, holdPriorityRequest);
  }

  // The outer cell result belongs beside its wrapper. Nested blocks keep their own outputs.
  await saveLanguage("zh-CN");
  await page.evaluate((markup) => {
    window.getSelection()?.removeAllRanges();
    document.activeElement?.blur();
    document.body.innerHTML = markup;
    window.scrollTo(0, 0);
  }, "<main lang=\"en\"><table><thead><tr><th id=\"placement-list-cell\">Requirements<ul id=\"placement-list\"><li id=\"placement-list-item\">Install Node 20.</li></ul></th><td id=\"placement-box-cell\">Note<div id=\"placement-box\" class=\"box\"><p id=\"placement-box-paragraph\">Read the setup details.</p></div></td></tr></thead><tbody><tr><td colspan=\"2\" id=\"placement-shared-cell\"><div id=\"placement-shared-box\">Summary<p id=\"placement-shared-paragraph\">Read the appendix.</p></div><p id=\"placement-shared-next\">More instructions.</p></td></tr></tbody></table></main>");
  const placementCases = [
    ["placement-list-cell", "Requirements", "placement-list"],
    ["placement-box-cell", "Note", "placement-box"],
    ["placement-shared-cell", "Summary", "placement-shared-next"],
  ];
  const nestedPlacementSources = {
    "placement-list-item": "Install Node 20.",
    "placement-box-paragraph": "Read the setup details.",
    "placement-shared-paragraph": "Read the appendix.",
    "placement-shared-next": "More instructions.",
  };
  const beforePlacement = calls.length;
  await toggle();
  const placements = [];
  for (const [id, source] of placementCases) {
    const cellOutput = page.locator("#" + id + " " + translated).filter({ hasText: resultFor(source) });
    await waitForText(cellOutput, resultFor(source));
    placements.push(await cellOutput.evaluate((output) => [output.parentElement?.id, output.nextElementSibling?.id]));
  }
  assert.deepEqual(placements, placementCases.map(([id, , anchor]) => [id, anchor]),
    "Cell-owned translations should be siblings of their nested wrappers");
  assert.deepEqual(await page.locator("#placement-list").evaluate((list) =>
    Array.from(list.children, (child) => child.localName)), ["li"]);
  for (const [id, source] of Object.entries(nestedPlacementSources)) {
    await waitForText(translationAt(id), resultFor(source));
  }
  await stopPageTranslation();
  assert.deepEqual(calls.slice(beforePlacement).map(({ source }) => source).sort(),
    [...placementCases.map(([, source]) => source), ...Object.values(nestedPlacementSources)].sort());

  console.log("Chromium extension integration passed");
} finally {
  capacityRequests.resolve();
  sharedResponse.resolve();
  await context?.close();
  if (historyDestination.listening) await new Promise((resolve) => historyDestination.close(resolve));
  await new Promise((resolve) => server.close(resolve));
}
