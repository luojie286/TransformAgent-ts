import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, session } from "electron";
import { createDesktopTranslationClient } from "../../out/platform/translation-client.js";

const key = "synthetic-key";
const source = "The first message has two lines.\n\nThis is the second line.";
const translated = "合成译文。";
const delta = (content) => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n";

async function listen(server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return "http://127.0.0.1:" + server.address().port;
}

async function close(server) {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}

function responseFor(client, endpoint) {
  const request = client.start({ endpoint, model: "deepseek-flash", key }, source);
  return new Promise((resolve) => {
    let text = "";
    request.onDelta = (fragment) => { text += fragment; };
    request.onSucceeded = () => resolve({ ok: true, text });
    request.onFailed = () => resolve({ ok: false, text });
  });
}

async function main() {
  app.setPath("userData", mkdtempSync(join(tmpdir(), "transformagent-network-")));
  await app.whenReady();
  let targetCalls = 0;
  const target = createServer((_request, response) => {
    targetCalls++;
    response.writeHead(200);
    response.end();
  });
  const calls = [];
  const cancelled = Promise.withResolvers();
  let targetUrl;
  const provider = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const payload = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({
      path: request.url,
      cookie: request.headers.cookie,
      authorized: request.headers.authorization === "Bearer " + key,
      source: payload.messages.find(({ role }) => role === "user").content,
    });
    if (request.url === "/redirect") {
      response.writeHead(307, { Location: targetUrl });
      response.end();
      return;
    }
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    if (request.url === "/cancel") {
      response.once("close", () => cancelled.resolve(!response.writableEnded));
      response.write(delta(translated));
      return;
    }
    response.end(delta(translated) + "data: [DONE]\n\n");
  });

  try {
    targetUrl = await listen(target);
    const origin = await listen(provider);
    await session.defaultSession.cookies.set({ url: origin, name: "fixture", value: "fixture-value", path: "/" });
    assert.ok((await session.defaultSession.cookies.get({ url: origin })).some(({ name }) => name === "fixture"));

    const client = createDesktopTranslationClient();
    assert.deepEqual(await responseFor(client, origin + "/success"), { ok: true, text: translated });
    assert.deepEqual(await responseFor(client, origin + "/redirect"), { ok: false, text: "" });
    assert.equal(targetCalls, 0);

    const request = client.start({ endpoint: origin + "/cancel", model: "deepseek-flash", key }, source);
    const firstDelta = await new Promise((resolve, reject) => {
      request.onDelta = (fragment) => {
        request.cancel();
        resolve(fragment);
      };
      request.onFailed = (message) => reject(new Error(message));
    });
    assert.equal(firstDelta, translated);
    assert.equal(await cancelled.promise, true, "cancel closes the unfinished provider response");
    assert.deepEqual(calls.map(({ path }) => path), ["/success", "/redirect", "/cancel"]);
    assert.ok(calls.every((call) => call.authorized && call.cookie === undefined && call.source === source));
    console.log("Desktop Chromium transport integration passed");
  } finally {
    await Promise.all([close(provider), close(target)]);
  }
}

const timer = setTimeout(() => {
  console.error("Desktop Chromium transport integration timed out");
  app.exit(1);
}, 25_000);
void main().then(
  () => { clearTimeout(timer); app.exit(0); },
  (error) => { clearTimeout(timer); console.error(error); app.exit(1); },
);
