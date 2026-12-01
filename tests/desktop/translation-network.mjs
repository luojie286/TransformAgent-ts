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
    request.onFailed = (error) => resolve({ ok: false, text, error });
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
  const proxied = [];
  const proxy = createServer((request, response) => {
    proxied.push(request.url);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end(delta(translated) + "data: [DONE]\n\n");
  });
  const proxyChallenges = [];
  proxy.on("connect", (request, socket) => {
    proxyChallenges.push({ authority: request.url, authorization: request.headers.authorization });
    socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="fixture"\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  });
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
    const desktopSession = session.defaultSession;
    await desktopSession.setProxy({ mode: "direct" });
    await desktopSession.cookies.set({ url: origin, name: "fixture", value: "fixture-value", path: "/" });
    assert.ok((await desktopSession.cookies.get({ url: origin })).some(({ name }) => name === "fixture"));

    const client = createDesktopTranslationClient();
    assert.deepEqual(await responseFor(client, origin + "/success"), { ok: true, text: translated });
    assert.deepEqual(await responseFor(client, origin + "/redirect"), {
      ok: false, text: "", error: "翻译服务返回了重定向，请检查接口地址。",
    });
    assert.equal(targetCalls, 0);
    assert.deepEqual(await responseFor(client, "file:///fixture.txt"), {
      ok: false, text: "", error: "请输入 HTTPS 接口地址，或本机测试地址。",
    });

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
    assert.deepEqual(calls, ["/success", "/redirect", "/cancel"].map((path) => ({
      path, cookie: undefined, authorized: true, source,
    })));

    const proxyUrl = await listen(proxy);
    await desktopSession.setProxy({
      mode: "fixed_servers", proxyRules: new URL(proxyUrl).host, proxyBypassRules: "<-loopback>",
    });
    await desktopSession.closeAllConnections();
    const proxiedUrl = origin + "/via-proxy";
    assert.deepEqual(await responseFor(client, proxiedUrl), { ok: true, text: translated });
    assert.deepEqual(proxied, [proxiedUrl]);
    assert.equal(calls.length, 3);
    const authority = new URL(origin).host;
    assert.deepEqual(await responseFor(client, "https://" + authority + "/proxy-auth"), {
      ok: false, text: "", error: "代理需要身份验证，请检查系统代理设置后重试。",
    });
    assert.deepEqual(proxyChallenges, [{ authority, authorization: undefined }]);
    console.log("Desktop Chromium transport integration passed");
  } finally {
    await Promise.all([close(provider), close(target), close(proxy)]);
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
