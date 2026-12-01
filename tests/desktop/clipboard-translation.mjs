import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app, BrowserWindow, Menu, screen } from "electron";
import { ScreenFrame } from "../../out/core/geometry.js";
import { Workflow } from "../../out/main/workflow.js";

const translated = "第一段译文。\n\n第二段译文。";
const oldSource = "This is an older request with a partial response.";
const oldPartial = "旧请求的部分译文。";
const delta = (content) => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n";

async function waitForState(contents, status, original) {
  const deadline = Date.now() + 6000;
  let state;
  do {
    state = await contents.executeJavaScript(`
      ["status", "original", "translated"].map((id) => document.getElementById(id)?.textContent)
    `);
    if (state[0] === status && (original === undefined || state[1] === original)) return state;
    await delay(25);
  } while (Date.now() < deadline);
  assert.fail(`Expected status ${status}, received ${JSON.stringify(state)}`);
}

async function main() {
  app.setPath("userData", mkdtempSync(join(tmpdir(), "transformagent-clipboard-")));
  await app.whenReady();
  app.on("window-all-closed", () => {});
  const calls = [];
  const heldResponse = Promise.withResolvers();
  const releasedResponse = Promise.withResolvers();
  const cancelledResponse = Promise.withResolvers();
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const source = body.messages.find(({ role }) => role === "user").content;
    calls.push({ source, authorized: request.headers.authorization === "Bearer synthetic-key" });
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    if (source === oldSource) {
      response.once("close", () => cancelledResponse.resolve(!response.writableEnded));
      response.write(delta(oldPartial));
      await heldResponse.promise;
      if (!response.destroyed) response.end(delta("旧请求的结尾。").concat("data: [DONE]\n\n"));
      releasedResponse.resolve();
    } else {
      response.end(delta(translated) + "data: [DONE]\n\n");
    }
  });

  let workflow;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const endpoint = "http://127.0.0.1:" + server.address().port + "/v1/chat/completions";
    let clipboardText = "";
    const writes = [];
    let write = async (text) => { writes.push(text); };
    const capture = Promise.withResolvers();
    const buildMenu = Menu.buildFromTemplate;
    let action;
    Menu.buildFromTemplate = (template) => {
      const menu = buildMenu.call(Menu, template);
      action = menu.items.find(({ label }) => label === "翻译剪贴板文字") ?? action;
      return menu;
    };
    try {
      workflow = new Workflow({
        settings: {
          hotkey: () => "Ctrl+Alt+Shift+F11",
          config: () => ({ endpoint, model: "deepseek-flash", key: "synthetic-key" }),
        },
        ocrDirectory: join(app.getPath("userData"), "unused-ocr-models"),
        readClipboardText: async () => {
          if (clipboardText instanceof Error) throw clipboardText;
          return clipboardText;
        },
        writeClipboardText: (text) => write(text),
        captureScreen: () => capture.promise,
      });
    } finally {
      Menu.buildFromTemplate = buildMenu;
    }
    const window = BrowserWindow.getAllWindows().find((item) => item.getTitle() === "TransformAgent 翻译");
    assert.ok(window, "the workflow creates a translation window");
    const contents = window.webContents;
    const copy = (id) => contents.executeJavaScript(`document.getElementById(${JSON.stringify(id)}).click()`);
    const copyButtons = () => contents.executeJavaScript(`
      ["copy-translation", "copy-bilingual"].map((id) => {
        const button = document.getElementById(id);
        return { hidden: button.hidden, disabled: button.disabled };
      })
    `);
    assert.ok(action, "clipboard action is present in the tray menu");

    const source = "First paragraph.\n\n  An indented second paragraph.";
    clipboardText = source;
    action.click();
    assert.deepEqual(await waitForState(contents, "翻译完成", source), ["翻译完成", source, translated]);
    assert.deepEqual(calls, [{ source, authorized: true }]);

    await copy("copy-translation");
    await waitForState(contents, "译文已复制。", source);
    await copy("copy-bilingual");
    await waitForState(contents, "双语文本已复制。", source);
    assert.deepEqual(writes, [translated, source + "\n\n" + translated]);
    write = async () => { throw new Error("Synthetic clipboard write failure"); };
    await copy("copy-translation");
    await waitForState(contents, "复制失败，请重试。", source);
    assert.equal(writes.length, 2);

    const delayedCopy = Promise.withResolvers();
    write = async (text) => {
      await delayedCopy.promise;
      writes.push(text);
    };
    await copy("copy-translation");
    await waitForState(contents, "正在复制…", source);
    assert.ok((await copyButtons()).every(({ hidden, disabled }) => !hidden && disabled));

    const longSource = "This longer synthetic paragraph keeps its original line endings.\r\n".repeat(26);
    clipboardText = longSource;
    action.click();
    await waitForState(contents, "翻译完成", longSource);
    assert.ok((await copyButtons()).every(({ hidden, disabled }) => !hidden && disabled));
    delayedCopy.resolve();
    const copyDeadline = Date.now() + 6000;
    while ((await copyButtons()).some(({ disabled }) => disabled)) {
      assert.ok(Date.now() < copyDeadline, "new result can be copied when the earlier write settles");
      await delay(25);
    }
    assert.deepEqual(await waitForState(contents, "翻译完成", longSource), ["翻译完成", longSource, translated]);
    assert.deepEqual(writes, [translated, source + "\n\n" + translated, translated]);
    const bounds = window.getBounds();
    const { workArea } = screen.getDisplayMatching(bounds);
    // Windows can round by one DIP when it maps bounds through display scaling.
    assert.ok(Math.abs(bounds.width - Math.min(700, workArea.width)) <= 1);
    assert.ok(Math.abs(bounds.height - Math.min(380, workArea.height)) <= 1);

    for (const [value, status] of [
      [" \n\t", "剪贴板中没有可翻译的文字，请先复制文本。"],
      ["x".repeat(6001), "剪贴板文字超过 6000 字符，请分段翻译。"],
      [new Error("Synthetic clipboard error"), "无法读取剪贴板，请重新复制文字。"],
    ]) {
      clipboardText = value;
      action.click();
      assert.deepEqual(await waitForState(contents, status), [status, "", ""]);
      assert.equal(calls.length, 2);
    }

    const delayedRead = Promise.withResolvers();
    clipboardText = delayedRead.promise;
    action.click();
    await waitForState(contents, "正在读取剪贴板…");
    const afterRead = "This newer clipboard entry is translated first.";
    clipboardText = afterRead;
    action.click();
    await waitForState(contents, "翻译完成", afterRead);
    delayedRead.resolve("The stale read must not be translated.");

    clipboardText = oldSource;
    action.click();
    await waitForState(contents, "正在翻译…", oldSource);
    const partialDeadline = Date.now() + 6000;
    while (await contents.executeJavaScript('document.getElementById("translated").textContent') !== oldPartial) {
      assert.ok(Date.now() < partialDeadline, "the older request started streaming");
      await delay(25);
    }
    assert.ok((await copyButtons()).every(({ hidden }) => hidden));
    const afterStream = "The replacement request wins after a partial translation.";
    clipboardText = afterStream;
    action.click();
    await waitForState(contents, "翻译完成", afterStream);
    assert.equal(await cancelledResponse.promise, true, "replacing the translation aborts the older request");
    heldResponse.resolve();
    await releasedResponse.promise;
    assert.deepEqual(await waitForState(contents, "翻译完成", afterStream), ["翻译完成", afterStream, translated]);

    const pendingCapture = workflow.select();
    const afterCapture = "Clipboard translation started while capture was pending.";
    clipboardText = afterCapture;
    action.click();
    await waitForState(contents, "翻译完成", afterCapture);
    capture.resolve({ display: screen.getPrimaryDisplay(), frame: new ScreenFrame(2, 2, new Uint8Array(16)) });
    await pendingCapture;
    assert.ok(BrowserWindow.getAllWindows().every((window) => window.getTitle() !== "TransformAgent 框选"));

    const openingOverlay = workflow.select();
    const overlayDeadline = Date.now() + 6000;
    while (BrowserWindow.getAllWindows().every((item) => item.getTitle() !== "TransformAgent 框选")) {
      assert.ok(Date.now() < overlayDeadline, "the overlay was created");
      await delay(15);
    }
    const afterOverlay = "Clipboard translation replaces an opening overlay.";
    clipboardText = afterOverlay;
    action.click();
    await openingOverlay;
    await waitForState(contents, "翻译完成", afterOverlay);
    assert.ok(BrowserWindow.getAllWindows().every((window) => window.getTitle() !== "TransformAgent 框选"));
    assert.deepEqual(calls.map(({ source }) => source),
      [source, longSource, afterRead, oldSource, afterStream, afterCapture, afterOverlay]);
    assert.ok(calls.every(({ authorized }) => authorized));
    console.log("Clipboard tray integration passed");
  } finally {
    heldResponse.resolve();
    workflow?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const timeout = setTimeout(() => {
  console.error("Clipboard tray integration timed out");
  app.exit(1);
}, 25_000);
void main().then(
  () => { clearTimeout(timeout); app.exit(0); },
  (error) => { clearTimeout(timeout); console.error(error); app.exit(1); },
);
