import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow, ClipboardItem, Menu } from "electron";
import { inspectClipboardImage } from "../../out/core/clipboard-image.js";
import { Workflow } from "../../out/main/workflow.js";

const source = "The release adds a search panel for browsing large collections without leaving the current view.\n\n" +
  "Keyboard shortcuts work across the entire window.";
const translated = "合成图片译文。";
const missing = "剪贴板中没有可识别的图片，请先复制图片。";

async function waitForStatus(contents, expected) {
  const deadline = Date.now() + 12_000;
  do {
    const state = await contents.executeJavaScript(`
      ["status", "original", "translated"].map((id) => document.getElementById(id)?.textContent)
    `);
    if (state[0] === expected) return state;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail(`Timed out waiting for ${expected}`);
}

function imageItem(png) {
  return [new ClipboardItem({ "image/png": new Blob([png], { type: "image/png" }) })];
}

async function main() {
  app.setPath("userData", mkdtempSync(join(tmpdir(), "transformagent-clipboard-image-")));
  await app.whenReady();
  app.on("window-all-closed", () => {});
  const calls = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({
      source: body.messages.find(({ role }) => role === "user").content,
      authorized: request.headers.authorization === "Bearer synthetic-key",
    });
    const delta = JSON.stringify({ choices: [{ delta: { content: translated } }] });
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end("data: " + delta + "\n\ndata: [DONE]\n\n");
  });

  let workflow;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const endpoint = "http://127.0.0.1:" + server.address().port + "/v1/chat/completions";
    const fixture = await readFile(new URL("../fixtures/wrapped_english.png", import.meta.url));
    const blank = await readFile(new URL("../fixtures/blank_white.png", import.meta.url));
    let read = async () => [];
    const reads = [];
    let click;
    const originalBuild = Menu.buildFromTemplate;
    Menu.buildFromTemplate = (template) => {
      const menu = originalBuild.call(Menu, template);
      const action = menu.items.find(({ label }) => label === "翻译剪贴板图片");
      if (action) click = () => action.click();
      return menu;
    };
    try {
      workflow = new Workflow({
        settings: {
          hotkey: () => "Ctrl+Alt+Shift+F11",
          config: () => ({ endpoint, model: "deepseek-flash", key: "synthetic-key" }),
        },
        readClipboardImage: () => {
          const result = read().then(inspectClipboardImage);
          reads.push(result);
          return result;
        },
      });
    } finally {
      Menu.buildFromTemplate = originalBuild;
    }
    const window = BrowserWindow.getAllWindows().find((item) => item.getTitle() === "TransformAgent 翻译");
    assert.ok(window);
    assert.ok(click, "image translation is available in the tray menu");
    const contents = window.webContents;

    click();
    assert.deepEqual(await waitForStatus(contents, missing), [missing, "", ""]);

    read = async () => imageItem(Uint8Array.of(1, 2, 3));
    click();
    await waitForStatus(contents, "剪贴板图片格式无效，请重新复制图片。");

    const oversized = Buffer.from(fixture.subarray(0, 33));
    oversized.writeUInt32BE(5000, 16);
    oversized.writeUInt32BE(5000, 20);
    read = async () => imageItem(oversized);
    click();
    await waitForStatus(contents, "剪贴板图片太大，请复制较小的图片。");

    read = async () => { throw new Error("Synthetic clipboard read error"); };
    click();
    await waitForStatus(contents, "无法读取剪贴板图片，请重新复制。");

    read = async () => imageItem(blank);
    click();
    await waitForStatus(contents, "未在图片中识别到文字，请重新复制清晰的图片。");
    assert.equal(calls.length, 0);

    const delayed = Promise.withResolvers();
    read = () => delayed.promise;
    click();
    await waitForStatus(contents, "正在读取剪贴板图片…");
    const stale = reads.at(-1);
    read = async () => [];
    click();
    await waitForStatus(contents, missing);
    delayed.resolve(imageItem(fixture));
    await stale;
    assert.deepEqual(await waitForStatus(contents, missing), [missing, "", ""]);
    assert.equal(calls.length, 0);

    read = async () => imageItem(fixture);
    click();
    assert.deepEqual(await waitForStatus(contents, "翻译完成"), ["翻译完成", source, translated]);
    assert.deepEqual(calls, [{ source, authorized: true }]);
    console.log("Clipboard image, local OCR and translation integration passed");
  } finally {
    await workflow?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const timer = setTimeout(() => {
  console.error("Clipboard image integration timed out");
  app.exit(1);
}, 35_000);
void main().then(
  () => { clearTimeout(timer); app.exit(0); },
  (error) => { clearTimeout(timer); console.error(error); app.exit(1); },
);
