import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const extension = fileURLToPath(new URL("../../dist/browser-extension", import.meta.url));
const translated = "[data-transformagent-translation]";
const messages = {
  lead: "Read the original release notes.",
  failure: "This paragraph can be retried.",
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
  '<p id="chinese" lang="zh-CN">这段文字已经是简体中文。</p>',
  '<form><p>Account preferences</p><input name="example"></form>',
  '<p id="failure">' + messages.failure + "</p>",
  '<div style="height:1800px"></div>',
  '<p id="below">' + messages.below + "</p>",
  "</main>",
].join("\n");

const server = createServer((request, response) => {
  response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  response.end(html);
});
async function waitForText(locator, text) {
  await locator.filter({ hasText: text }).waitFor({ timeout: 12_000 });
  assert.equal(await locator.textContent(), text);
}

let context;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    headless: true,
    args: [
      "--enable-unsafe-extension-debugging",
      "--disable-extensions-except=" + extension,
      "--load-extension=" + extension,
    ],
  });
  const worker = context.serviceWorkers()[0] ??
    await context.waitForEvent("serviceworker", { timeout: 10_000 });
  const extensionId = new URL(worker.url()).host;

  const calls = [];
  await context.route("https://api.deepseek.com/**", async (route) => {
    const request = route.request();
    const body = request.postDataJSON();
    const source = body.messages.find(({ role }) => role === "user").content;
    calls.push({ source, model: body.model, method: request.method() });
    if (source === messages.failure && calls.filter((item) => item.source === source).length === 1) {
      await route.fulfill({ status: 429 });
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
  await options.waitForURL("chrome-extension://" + extensionId + "/browser/options.html");
  assert.equal(calls.length, 0);
  await options.locator("#api-key").fill("browser-fixture-key");
  await options.locator("#save-btn").click();
  await waitForText(options.locator("#status"), "已保存 API 密钥。");
  assert.equal(await options.locator("#api-key").inputValue(), "");
  await options.close();

  await toggle();
  const translationAt = (id) => page.locator("#" + id + " > " + translated);
  const resultFor = (source) => "译文 <b>" + source + "</b>";
  await waitForText(translationAt("lead"), resultFor(messages.lead));
  assert.equal(await translationAt("lead").locator("b").count(), 0);
  assert.equal(await page.locator("#lead a").getAttribute("href"), "/notes");

  const retry = translationAt("failure").getByRole("button", { name: "翻译失败 · 重试" });
  await retry.waitFor({ timeout: 12_000 });
  assert.deepEqual(calls.map(({ source }) => source).sort(), [messages.failure, messages.lead].sort());
  await retry.click();
  await waitForText(translationAt("failure"), resultFor(messages.failure));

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

  await toggle();
  await page.locator(translated).first().waitFor({ state: "detached", timeout: 12_000 });
  assert.equal(await page.locator("#lead").textContent(), messages.changed);
  assert.equal(await page.locator("#below").textContent(), messages.below);
  assert.ok(calls.every(({ method, model }) => method === "POST" && model === "deepseek-flash"));
  console.log("Chromium extension integration passed");
} finally {
  await context?.close();
  await new Promise((resolve) => server.close(resolve));
}
