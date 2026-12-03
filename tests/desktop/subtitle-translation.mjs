import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, dialog, Menu } from "electron";
import { Workflow } from "../../out/main/workflow.js";

const newline = "\r\n";
const cues = Array.from({ length: 21 }, (_, index) => ({
  number: String(index + 7),
  timing: `00:00:${String(index).padStart(2, "0")},000 --> 00:00:${String(index + 1).padStart(2, "0")},000`,
  text: index === 0 ? "<i>First line.</i>\r\nSecond line." : `Synthetic cue ${index + 1}.`,
  translation: `合成译文 ${index + 1}。`,
}));
const srt = (bilingual) => "\uFEFF" + cues.map((cue) =>
  [cue.number, cue.timing, cue.text, ...(bilingual ? [cue.translation] : [])].join(newline),
).join(newline.repeat(2)) + newline;

async function main() {
  app.setPath("userData", mkdtempSync(join(tmpdir(), "transformagent-subtitles-")));
  await app.whenReady();
  app.on("window-all-closed", () => {});
  const directory = mkdtempSync(join(tmpdir(), "transformagent-srt-fixtures-"));
  const input = join(directory, "input.srt");
  const racedOutput = join(directory, "raced-output.srt");
  await writeFile(input, srt(false), "utf8");
  const calls = [];
  const streaming = Promise.withResolvers();
  const cancelled = Promise.withResolvers();
  let mode = "success";
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const system = body.messages.find(({ role }) => role === "system").content;
    const payload = JSON.parse(body.messages.find(({ role }) => role === "user").content);
    calls.push({ payload, system, authorized: request.headers.authorization === "Bearer synthetic-key" });
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    if (mode === "cancel") {
      response.once("close", () => cancelled.resolve(!response.writableEnded));
      response.write(sseDelta('{"cues":'));
      streaming.resolve();
      return;
    }
    const translated = mode === "invalid" && payload.cues[0].id > 20 ? [] : payload.cues.toReversed().map(({ id }) => ({
      id, text: cues[id - 1].translation,
    }));
    if (mode === "save-race" && payload.cues[0].id > 20) await writeFile(racedOutput, "Retain this existing file.", "utf8");
    response.end(sseDelta(JSON.stringify({ cues: translated })) + "data: [DONE]\n\n");
  });
  const sseDelta = (content) => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n";

  const originalOpen = dialog.showOpenDialog;
  const originalSave = dialog.showSaveDialog;
  const originalMessage = dialog.showMessageBox;
  let workflow;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const endpoint = "http://127.0.0.1:" + server.address().port + "/v1/chat/completions";
    let output = join(directory, "output.srt");
    let cancelProgress;
    const messages = [];
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: output });
    dialog.showMessageBox = (options) => {
      messages.push(options.message);
      if (!options.signal) return Promise.resolve({ response: 0, checkboxChecked: false });
      return new Promise((resolve) => {
        const close = () => {
          options.signal.removeEventListener("abort", close);
          resolve({ response: 0, checkboxChecked: false });
        };
        cancelProgress = close;
        options.signal.addEventListener("abort", close, { once: true });
        if (options.signal.aborted) close();
      });
    };
    let translate;
    const originalBuild = Menu.buildFromTemplate;
    Menu.buildFromTemplate = (template) => {
      translate = template.find(({ label }) => label === "翻译 SRT 字幕")?.click ?? translate;
      return originalBuild.call(Menu, template);
    };
    try {
      workflow = new Workflow({
        settings: {
          hotkey: () => "Ctrl+Alt+Shift+F11",
          config: () => ({ endpoint, model: "deepseek-flash", key: "synthetic-key" }),
        },
        ocrDirectory: join(directory, "unused-ocr-models"),
      });
    } finally {
      Menu.buildFromTemplate = originalBuild;
    }
    const translationWindow = BrowserWindow.getAllWindows().find((window) => window.getTitle() === "TransformAgent 翻译");
    assert.ok(translationWindow);
    if (translationWindow.webContents.isLoading()) await once(translationWindow.webContents, "did-finish-load");
    assert.ok(translate, "subtitle translation is in the tray menu");
    await translate();
    assert.equal(await readFile(output, "utf8"), srt(true));
    assert.equal(await readFile(input, "utf8"), srt(false));
    assert.deepEqual(calls.map(({ payload }) => payload.cues.length), [20, 1]);
    assert.deepEqual(calls.flatMap(({ payload }) => payload.cues), cues.map(({ text }, index) => ({
      id: index + 1, text: text.replaceAll(newline, "\n"),
    })));
    assert.ok(calls.every(({ system, authorized }) => authorized && system.includes("Return only a JSON object")));
    assert.ok(messages.includes("双语字幕已保存。"));

    await translate();
    assert.equal(messages.at(-1), "目标文件已存在，请选择新的文件名。");
    assert.equal(calls.length, 2);
    assert.equal(await readFile(output, "utf8"), srt(true));

    mode = "invalid";
    output = join(directory, "invalid.srt");
    await translate();
    await assert.rejects(readFile(output), { code: "ENOENT" });
    assert.equal(messages.at(-1), "模型返回的字幕编号或译文无效，请重试。");

    mode = "save-race";
    output = racedOutput;
    await translate();
    assert.equal(await readFile(output, "utf8"), "Retain this existing file.");
    assert.equal(messages.at(-1), "目标文件已存在，请选择新的文件名。");
    assert.ok((await readdir(directory)).every((name) => !name.startsWith(".transformagent-srt-")));

    mode = "cancel";
    output = join(directory, "cancelled.srt");
    const pending = translate();
    await streaming.promise;
    cancelProgress();
    await pending;
    assert.equal(await cancelled.promise, true);
    await assert.rejects(readFile(output), { code: "ENOENT" });
    console.log("Bilingual subtitle export and cancellation passed");
  } finally {
    dialog.showOpenDialog = originalOpen;
    dialog.showSaveDialog = originalSave;
    dialog.showMessageBox = originalMessage;
    workflow?.close();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const timer = setTimeout(() => {
  console.error("Subtitle translation integration timed out");
  app.exit(1);
}, 30_000);
void main().then(
  () => { clearTimeout(timer); app.exit(0); },
  (error) => { clearTimeout(timer); console.error(error); app.exit(1); },
);
