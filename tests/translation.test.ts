import { afterEach, expect, it } from "vitest";
import {
  DEEPSEEK_ENDPOINT,
  SseReader,
  StreamError,
  TranslationClient,
  requestPayload,
} from "../src/core/translation.js";
import type { TranslationTarget } from "../src/core/translation-targets.js";
import {
  closeHttpEndpoints,
  httpEndpoint,
  runRequest,
  sseDelta,
  sseDone,
  sleep,
} from "./helpers.js";

afterEach(async () => {
  await closeHttpEndpoints();
});

it("sends DeepSeek requests without thinking and preserves known terms", () => {
  const source = "The pull request fixes a race condition.";
  const payload = requestPayload("deepseek-flash", source, { endpoint: DEEPSEEK_ENDPOINT });
  expect(payload["stream"]).toBe(true);
  expect(payload["thinking"]).toEqual({ type: "disabled" });
  const [system, user] = payload["messages"] as { role: string; content: string }[];
  expect(system.role).toBe("system");
  expect(system.content).toContain('"pull request"');
  expect(system.content).toContain('"race condition"');
  expect(user).toEqual({ role: "user", content: source });
  const other = requestPayload("deepseek-flash", source, {
    endpoint: "https://example.com/chat/completions",
  });
  expect(other).not.toHaveProperty("thinking");
});

it("keeps reading order across fragmented UTF-8 and ignorable SSE events", () => {
  const reader = new SseReader();
  const firstEvent = sseDelta("中").map((byte) => byte);
  const crlf = new Uint8Array(firstEvent.length * 2);
  let cursor = 0;
  for (const byte of firstEvent) {
    if (byte === 0x0a) crlf[cursor++] = 0x0d;
    crlf[cursor++] = byte;
  }
  const event = crlf.subarray(0, cursor);
  const split = event.indexOf(0xe4) + 1; // inside the first byte run of "中"
  const keepalive = new TextEncoder().encode(": keepalive\n\n");
  const first = new Uint8Array(keepalive.length + split);
  first.set(keepalive, 0);
  first.set(event.subarray(0, split), keepalive.length);
  expect(reader.feed(first)).toEqual([]);
  expect(reader.feed(event.subarray(split))).toEqual(["中"]);
  expect(reader.feed(new TextEncoder().encode('data: {"choices":[],"usage":{"total_tokens":12}}\n\n'))).toEqual([]);
  expect(reader.feed(sseDelta("文"))).toEqual(["文"]);
  expect(reader.feed(new TextEncoder().encode("data: [DONE]\r\n\r\n"))).toEqual([]);
  expect(reader.complete).toBe(true);
  expect(reader.finish()).toEqual([]);
});

it("allows a request to run longer than the client's default deadline", async () => {
  const { endpoint } = await httpEndpoint(async (response) => {
    await sleep(100);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(sseDelta("合成译文"));
    response.end(sseDone());
  });
  const client = new TranslationClient({ deadlineMs: 40, idleTimeoutMs: 1500 });
  const request = client.start({ endpoint, model: "deepseek-flash", key: "test-key" }, "Synthetic source.", {
    deadlineMs: 1200,
  });
  const fragments: string[] = [];
  const outcome = await new Promise<string>((resolve) => {
    request.onDelta = (fragment) => fragments.push(fragment);
    request.onSucceeded = () => resolve("success");
    request.onFailed = (message) => resolve(message);
  });
  expect(outcome).toBe("success");
  expect(fragments).toEqual(["合成译文"]);
});

it("rejects truncated and invalid streams", () => {
  const reader = new SseReader();
  expect(reader.feed(sseDelta("部分译文"))).toEqual(["部分译文"]);
  expect(() => reader.finish()).toThrowError(/中断/);
  expect(() =>
    new SseReader().feed(new TextEncoder().encode('data: {"error":{"message":"private details"}}\n\n')),
  ).toThrowError(/无法解析/);
  expect(() => new SseReader().feed(new TextEncoder().encode("data: {invalid}\n\n"))).toThrowError(
    /无法解析/,
  );
});

it("targets the default and explicit zh-CN DeepSeek instructions identically", () => {
  const source = "The pull request fixes a race condition.";
  const defaultPayload = requestPayload("deepseek-flash", source, { endpoint: DEEPSEEK_ENDPOINT });
  const explicitPayload = requestPayload("deepseek-flash", source, {
    endpoint: DEEPSEEK_ENDPOINT,
    targetLanguage: "zh-CN",
  });
  const system = (defaultPayload["messages"] as { content: string }[])[0].content;
  expect(system).toContain("Translate the source into natural Simplified Chinese.");
  expect(system).toBe((explicitPayload["messages"] as { content: string }[])[0].content);
});

it("builds a natural Japanese DeepSeek prompt while preserving known terms", () => {
  const source = "GitHubでpull requestを確認します。";
  const payload = requestPayload("deepseek-flash", source, {
    endpoint: DEEPSEEK_ENDPOINT,
    targetLanguage: "ja",
  });
  const [system, user] = payload["messages"] as { role: string; content: string }[];
  expect(system.content).toContain("Translate the source into natural Japanese.");
  expect(system.content).not.toContain("Chinese translation");
  expect(system.content).toContain("GitHub");
  expect(system.content).toContain("pull request");
  expect(user).toEqual({ role: "user", content: source });
});

it("falls back to the default payload for a runtime-invalid target language", () => {
  const source = "The pull request fixes a race condition.";
  const invalid = "xx-XX" as unknown as TranslationTarget;
  const defaultPayload = requestPayload("deepseek-flash", source, { endpoint: DEEPSEEK_ENDPOINT });
  const fallbackPayload = requestPayload("deepseek-flash", source, {
    endpoint: DEEPSEEK_ENDPOINT,
    targetLanguage: invalid,
  });
  expect(fallbackPayload).toEqual(defaultPayload);
});

it("sends qwen-mt-flash zh-TW controls in Traditional Chinese", () => {
  const payload = requestPayload("qwen-mt-flash", "Pull request 更新。", {
    targetLanguage: "zh-TW",
  });
  expect(payload["messages"]).toEqual([{ role: "user", content: "Pull request 更新。" }]);
  const options = payload["translation_options"] as {
    target_lang: string;
    domains: string;
  };
  expect(options.target_lang).toBe("Traditional Chinese");
  expect(options.domains).toContain("Traditional Chinese");
});

it("retains English glossary terms inside Japanese text", () => {
  const payload = requestPayload("qwen-mt-flash", "このpull requestでReactorのrace conditionを修正。");
  const terms = (payload["translation_options"] as { terms: unknown[] }).terms;
  expect(terms).toContainEqual({ source: "pull request", target: "pull request" });
  expect(terms).toContainEqual({ source: "race condition", target: "race condition" });
  expect(terms).not.toContainEqual({ source: "React", target: "React" });
});

it("covers AI terms, prefers longer matches and dedupes by case", () => {
  const termsOf = (source: string) =>
    (requestPayload("qwen-mt-flash", source)["translation_options"] as { terms: unknown[] }).terms;
  const terms = termsOf("Fine-tuning the LLM with LoRA improved the React Native render pipeline.");
  expect(terms).toContainEqual({ source: "Fine-tuning", target: "Fine-tuning" });
  expect(terms).toContainEqual({ source: "LLM", target: "LLM" });
  expect(terms).toContainEqual({ source: "LoRA", target: "LoRA" });
  expect(terms).toContainEqual({ source: "React Native", target: "React Native" });
  expect(terms).not.toContainEqual({ source: "React", target: "React" });
  expect(termsOf("llm vs LLM.")).toEqual([{ source: "llm", target: "llm" }]);
  const plural = termsOf("Many pull requests hit the stack traces.");
  expect(plural).toContainEqual({ source: "pull requests", target: "pull requests" });
  expect(plural).toContainEqual({ source: "stack traces", target: "stack traces" });
});

it("leaves ambiguous words to the model", () => {
  const source =
    "Rust covered the glass flask. A Flask route calls Rust code. " +
    "GitHub Actions reported a race condition.";
  const options = requestPayload("qwen-mt-flash", source)["translation_options"] as {
    terms: unknown[];
  };
  expect(options.terms).toEqual([
    { source: "GitHub Actions", target: "GitHub Actions" },
    { source: "race condition", target: "race condition" },
  ]);
});

it("streams a Qwen-MT translation over SSE", async () => {
  const source = "This pull request fixes a race condition in React.";
  const { endpoint, calls } = await httpEndpoint(async (response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    for (const fragment of ["这个 pull request ", "修复了 race condition。"]) {
      response.write(sseDelta(fragment));
      await sleep(20);
    }
    response.write(sseDone());
    response.end();
  });
  const { fragments, outcome } = await runRequest(new TranslationClient(), endpoint, source);
  expect(outcome).toBe("success");
  expect(fragments).toEqual(["这个 pull request ", "修复了 race condition。"]);
  expect(calls).toHaveLength(1);
  const [call] = calls;
  expect(call.path).toBe("/v1/chat/completions");
  expect(call.authorization).toBe("Bearer synthetic-key");
  const payload = call.payload as { stream: boolean; messages: unknown[]; translation_options: { terms: unknown[] } };
  expect(payload.stream).toBe(true);
  expect(payload.messages).toEqual([{ role: "user", content: source }]);
  expect(payload.translation_options.terms).toContainEqual({
    source: "race condition",
    target: "race condition",
  });
});

it.each([
  [401, "API Key"],
  [429, "限流"],
  [500, "HTTP 500"],
])("reports HTTP %i as an actionable failure", async (status, message) => {
  const { endpoint } = await httpEndpoint((response) => {
    response.writeHead(status);
    response.end();
  });
  const { fragments, outcome } = await runRequest(new TranslationClient(), endpoint);
  expect(fragments).toHaveLength(0);
  expect(outcome).toContain(message);
});

it("times out slow responses and reports incomplete streams", async () => {
  const slow = await httpEndpoint(async (response) => {
    await sleep(250);
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.end();
  });
  const timedOut = await runRequest(new TranslationClient({ deadlineMs: 80 }), slow.endpoint);
  expect(timedOut.outcome).toContain("超时");

  const incomplete = await httpEndpoint((response) => {
    response.writeHead(200, { "Content-Type": "text/event-stream" });
    response.write(sseDelta("仍保留已接收的译文。"));
    response.end();
  });
  const { fragments, outcome } = await runRequest(new TranslationClient(), incomplete.endpoint);
  expect(fragments).toEqual(["仍保留已接收的译文。"]);
  expect(outcome).toContain("中断");
});

it("never forwards the key or source through a redirect", async () => {
  const target = await httpEndpoint((response) => {
    response.writeHead(404);
    response.end();
  });
  const redirect = await httpEndpoint((response) => {
    response.writeHead(307, { Location: target.endpoint });
    response.end();
  });
  const { outcome } = await runRequest(new TranslationClient(), redirect.endpoint);
  expect(outcome).toContain("HTTP 307");
  expect(redirect.calls).toHaveLength(1);
  expect(target.calls).toHaveLength(0);
});

it("verifies injected fetch request options while streaming SSE", async () => {
  const observed: { init?: RequestInit } = {};
  const endpoint = "https://synthetic.example/v1/chat/completions";
  const injectedFetch = async (_url: string, init: RequestInit): Promise<Response> => {
    observed.init = init;
    const body = new Uint8Array([
      ...sseDelta("注入的译文。"),
      ...sseDone(),
    ]);
    return new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  };
  const client = new TranslationClient({ fetch: injectedFetch });
  const { fragments, outcome } = await runRequest(client, endpoint);
  expect(outcome).toBe("success");
  expect(fragments).toEqual(["注入的译文。"]);
  expect(observed.init?.redirect).toBe("manual");
  expect(observed.init?.credentials).toBe("omit");
  expect(observed.init?.signal).toBeInstanceOf(AbortSignal);
});

it("cancels quietly without emitting signals", async () => {
  const { endpoint } = await httpEndpoint(() => {
    // Hold the request open; the client cancels first.
  });
  const fragments: string[] = [];
  const outcomes: string[] = [];
  const request = new TranslationClient().start(
    { endpoint, model: "qwen-mt-flash", key: "synthetic-key" },
    "This pull request fixes a race condition in React.",
  );
  request.onDelta = (text) => fragments.push(text);
  request.onSucceeded = () => outcomes.push("success");
  request.onFailed = (message) => outcomes.push(message);
  await sleep(20);
  request.cancel();
  await sleep(50);
  expect(outcomes).toEqual([]);
  expect(fragments).toEqual([]);
});
